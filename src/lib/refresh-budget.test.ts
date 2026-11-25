import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";

import { POLL_LANES, snapshot, testForceDue, testRefreshDue } from "@/lib/cache";
import { FEEDS, type Feed } from "@/lib/feeds";
import { pagePayload } from "@/lib/wire-payload";

/**
 * End-to-end refresh budget on fixtures: poll, parse, dedupe, seal, render.
 * Five minutes is the p95 ceiling. The fixture is every wired feed, 40 rows
 * each, about the size of a live desk.
 */
const BUDGET_MS = 5 * 60 * 1000;
const NOW = Date.parse("2026-11-24T18:00:00.000Z");
const RUNS = 7;
const FETCH_DELAY_MS = 15;

function titleAt(feed: Feed, index: number): string {
  if (index % 17 === 0) return `Airstrike kills ${10 + (index % 40)} people near the border in Ukraine district ${index}`;
  if (index % 23 === 0) return `Taiwan Strait drills near Taipei draw a statement ${index}`;
  return `Cabinet meets on a grain corridor and a sanctions notice ${feed.id} ${index}`;
}

function bodyFor(feed: Feed, items: number): string {
  if (feed.kind === "usgs") {
    const features = Array.from({ length: items }, (_, index) => ({
      geometry: { coordinates: [30 + (index % 10), 40 + (index % 8), 10] },
      properties: {
        mag: 5,
        place: `Region ${index}, Ukraine`,
        time: NOW - index * 60_000,
        url: `https://earthquake.usgs.gov/earthquakes/${feed.id}/${index}`,
        title: `M 5.0 - Ukraine region ${index}`,
        alert: null,
        tsunami: 0,
      },
    }));
    return JSON.stringify({ features });
  }
  if (feed.kind === "gdacs") {
    const features = Array.from({ length: items }, (_, index) => ({
      geometry: { coordinates: [30, 50] },
      properties: {
        name: `Event ${index}`,
        country: "Ukraine",
        eventtype: "EQ",
        url: { report: `https://www.gdacs.org/report.aspx?eventid=${feed.id}${index}` },
        datemodified: new Date(NOW - index * 60_000).toISOString(),
        alertlevel: "Green",
        iscurrent: "true",
        iso3: "UKR",
      },
    }));
    return JSON.stringify({ features });
  }
  if (feed.kind === "federal") {
    const results = Array.from({ length: items }, (_, index) => ({
      title: titleAt(feed, index),
      publication_date: new Date(NOW - index * 60_000).toISOString().slice(0, 10),
      html_url: `https://www.federalregister.gov/documents/${feed.id}/${index}`,
    }));
    return JSON.stringify({ results });
  }
  const rows: string[] = [];
  for (let index = 0; index < items; index += 1) {
    const title = titleAt(feed, index);
    const when = new Date(NOW - index * 60_000);
    if (feed.kind === "atom") {
      rows.push(
        `<entry><title>${title}</title><link rel="alternate" href="https://example.test/${feed.id}/${index}?utm_source=rss"/><updated>${when.toISOString()}</updated></entry>`,
      );
    } else {
      rows.push(
        `<item><title>${title}</title><link>https://example.test/${feed.id}/${index}?utm_source=rss</link><pubDate>${when.toUTCString()}</pubDate></item>`,
      );
    }
  }
  if (feed.kind === "atom") return `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>${feed.label}</title>${rows.join("")}</feed>`;
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>${feed.label}</title>${rows.join("")}</channel></rss>`;
}

function percentile(samples: number[], q: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[index] ?? 0;
}

describe("refresh p95 on fixtures", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stays under 5 minutes for poll, parse, dedupe, seal, and render", async () => {
    const bodies = new Map(FEEDS.map((feed) => [feed.url, { body: bodyFor(feed, 40), etag: `"fix-${feed.id}"` }]));
    let inFlight = 0;
    let maxInFlight = 0;
    let conditional = 0;
    let timed = 0;
    const fetchMock = vi.fn(async (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, FETCH_DELAY_MS));
        if (init?.signal instanceof AbortSignal) timed += 1;
        const hit = bodies.get(String(url));
        if (!hit) return new Response("missing", { status: 404 });
        const validators = init?.headers ?? {};
        if (validators["if-none-match"] === hit.etag) {
          conditional += 1;
          return new Response(null, { status: 304, headers: { etag: hit.etag } });
        }
        return new Response(hit.body, {
          status: 200,
          headers: { etag: hit.etag, "last-modified": "Mon, 24 Nov 2026 12:00:00 GMT" },
        });
      } finally {
        inFlight -= 1;
      }
    });
    vi.stubGlobal("fetch", fetchMock);

    const samples: number[] = [];
    let rendered = 0;
    let events = 0;
    for (let run = 0; run < RUNS; run += 1) {
      testForceDue(NOW + run * 60_000);
      const started = performance.now();
      await testRefreshDue(NOW + run * 60_000);
      const snap = await snapshot(NOW + run * 60_000);
      rendered = JSON.stringify(pagePayload(snap)).length;
      events = snap.events.length;
      samples.push(performance.now() - started);
    }

    const p95 = percentile(samples, 0.95);
    console.error(
      `datum refresh fixture p95 ${Math.round(p95)} ms max ${Math.round(Math.max(...samples))} ms runs ${samples.map((ms) => Math.round(ms)).join(",")}`,
    );
    expect(events, "fixture pass produced no rail rows").toBeGreaterThan(0);
    expect(rendered, "render produced an empty payload").toBeGreaterThan(1_000);
    expect(maxInFlight, "poll fan-out").toBeGreaterThan(1);
    expect(maxInFlight, "concurrency limit").toBeLessThanOrEqual(POLL_LANES);
    expect(timed, "fetch timeouts").toBeGreaterThan(0);
    expect(conditional, "conditional GET on the second pass").toBeGreaterThan(0);
    expect(p95, `p95 ${Math.round(p95)} ms over ${BUDGET_MS} ms; samples ${samples.map((ms) => Math.round(ms)).join(",")}`).toBeLessThan(BUDGET_MS);
  }, 120_000);
});
