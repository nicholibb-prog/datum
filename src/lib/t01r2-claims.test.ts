/**
 * T01 round 2 — adversarial contract tests.
 *
 * Each case attacks one claim made about an earlier fix.
 * The name carries the claim it attacks, so a failure says which lane was
 * overstated. These are boundary cases (the 100th/101st row, the 24 h/36 h
 * edge, an empty-but-valid channel, an absurd Retry-After, two unlisted
 * domains, a trailing newline on a token), not more happy paths.
 *
 * A case marked `it.fails` pins a defect found by this lane: it passes while
 * the product still has the bug and turns red the moment the owner fixes it
 * (delete `.fails` then). The finding JSON carries the repro and the raw red
 * output.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readSnapshot, testFeedRev, testForceDue, testRefreshDue, testRefreshFeed } from "@/lib/cache";
import { resetDesk, trackFlight } from "@/lib/desk-store";
import { FEEDS } from "@/lib/feeds";
import { MAX_BACKOFF_MS, noteHostBlock, parseRetryAfter } from "@/lib/host-backoff";
import { RAIL_CAP, assemble, buildDesk, resetPermanent } from "@/lib/assemble";
import { reportedByLabel } from "@/lib/corroboration";
import { DEPTH_WINDOW_MS, depthCount, depthPeers, inDepthWindow } from "@/lib/depth";
import type { RawItem } from "@/lib/types";

const NOW = Date.parse("2026-11-26T22:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const BBC = FEEDS.find((feed) => feed.id === "bbc")!;
const ETAG = '"t01r2-v1"';

function row(overrides: Partial<RawItem> & Pick<RawItem, "title" | "url">): RawItem {
  return {
    seenAt: new Date(NOW - 30 * MINUTE).toISOString(),
    outlet: "BBC News",
    outletCountry: "GBR",
    outletClass: "broadcaster",
    language: "en",
    layer: "political",
    locationName: null,
    lat: null,
    lon: null,
    countryIso3: null,
    datasetAlert: false,
    ...overrides,
  };
}

function political<T extends { layer: string }>(events: T[]): T[] {
  return events.filter((event) => event.layer === "political");
}

/** Distinct, anchorable, ordinary rows; newest first. */
function ordinary(count: number, tag: string, outlet = "BBC News", domain = "bbc.co.uk"): RawItem[] {
  return Array.from({ length: count }, (_, index) =>
    row({
      outlet,
      title: `Kyiv reports Russian shelling at ${tag} site ${index + 1}`,
      url: `https://www.${domain}/news/${tag}-${index + 1}`,
      seenAt: new Date(NOW - (index + 1) * MINUTE).toISOString(),
    }),
  );
}

/** A sealed must-see pair: a fatality rule carried by two listed domains. */
function mustSeePair(seenAt: string, tag = "seal"): RawItem[] {
  const title = "Russian bombing kills 26 people at Ukraine aid centre, Kyiv says";
  return [
    row({ title, url: `https://www.bbc.co.uk/news/${tag}-a`, seenAt }),
    row({
      title,
      url: `https://www.theguardian.com/world/${tag}-b`,
      outlet: "The Guardian",
      outletClass: "local_press",
      seenAt,
    }),
  ];
}

function resetBag(): void {
  const bag = (globalThis as { __datum?: { timer?: ReturnType<typeof setInterval> } }).__datum;
  if (bag?.timer) clearInterval(bag.timer);
  delete (globalThis as { __datum?: unknown }).__datum;
  resetDesk();
}

function page(titles: string[], published: string): string {
  const items = titles
    .map(
      (title, index) =>
        `<item><title>${title}</title><link>https://t01r2.test/${index}-${encodeURIComponent(title)}</link><pubDate>${published}</pubDate></item>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>T01r2</title>${items}</channel></rss>`;
}

function stamp(at: number): string {
  return new Date(at).toUTCString();
}

beforeEach(() => {
  resetPermanent();
  resetBag();
  delete process.env.DATUM_SEED;
});

afterEach(() => {
  resetPermanent();
  resetBag();
  vi.unstubAllGlobals();
});

describe("claim: the 100 cap is applied AFTER the window filter", () => {
  it("T01r2-cap: a row exactly 24 h old survives, one a millisecond older does not", async () => {
    const edge = row({
      title: "Kyiv reports Russian shelling at the exact 24 hour edge",
      url: "https://www.bbc.co.uk/news/t01r2-edge-24h",
      seenAt: new Date(NOW - DAY).toISOString(),
    });
    const over = row({
      title: "Kyiv reports Russian shelling just past the 24 hour edge",
      url: "https://www.bbc.co.uk/news/t01r2-edge-24h-plus",
      seenAt: new Date(NOW - DAY - 1).toISOString(),
    });
    // 99 fresh + the exact edge = 100 eligible. The +1 ms row must not consume
    // a slot (if it did, the rail would have to hold 101 and drop a fresh row).
    const events = political(await assemble([...ordinary(99, "t01r2-edge"), edge, over], [], NOW));
    expect(events).toHaveLength(RAIL_CAP);
    expect(events.some((event) => event.title.includes("exact 24 hour edge"))).toBe(true);
    expect(events.some((event) => event.title.includes("just past the 24 hour edge"))).toBe(false);
  });

  it("T01r2-cap: a 30 h must-see is kept ahead of 100 fresh ordinary rows", async () => {
    // 30 h is outside the 24 h day window but inside the 36 h must-keep. If
    // the cap ran before the window/must-see tier, 100 fresh rows would fill
    // it and the seal would be cut. It must survive as the 100th slot.
    const seal = mustSeePair(new Date(NOW - 30 * HOUR).toISOString(), "t01r2-keep-30h");
    const desk = await buildDesk([...seal, ...ordinary(100, "t01r2-fill")], [], NOW);
    const onRail = political(desk.rail);
    expect(onRail).toHaveLength(RAIL_CAP);
    expect(onRail.filter((event) => event.mustSee)).toHaveLength(1);
    expect(onRail.some((event) => event.url.includes("t01r2-keep-30h-a"))).toBe(true);
    expect(onRail.filter((event) => !event.mustSee)).toHaveLength(99);
    expect(desk.ledger.rail).toEqual({ cap: RAIL_CAP, kept: RAIL_CAP, held: 1 });
  });

  it("T01r2-cap: must-see is kept at 35 h 59 m and dropped at 36 h + 1 ms", async () => {
    const inside = mustSeePair(new Date(NOW - (36 * HOUR - MINUTE)).toISOString(), "keep-inside");
    // A different material title, so dedupe cannot fold the two pairs into one
    // event and hide which side of the 36 h edge was actually railed.
    const outsideTitle = "Flood kills 40 people in Sudan as the army rescues residents";
    const outsideAt = new Date(NOW - (36 * HOUR + 1)).toISOString();
    const outside = [
      row({ title: outsideTitle, url: "https://www.bbc.co.uk/news/keep-outside-a", seenAt: outsideAt }),
      row({
        title: outsideTitle,
        url: "https://www.theguardian.com/world/keep-outside-b",
        outlet: "The Guardian",
        outletClass: "local_press",
        seenAt: outsideAt,
      }),
    ];
    const events = political(await assemble([...inside, ...outside], [], NOW));
    expect(events.some((event) => event.mustSee && event.url.includes("keep-inside-a"))).toBe(true);
    expect(events.some((event) => event.url.includes("keep-outside-a"))).toBe(false);
  });
});

describe("claim: there is no per-outlet cap any more", () => {
  it("T01r2-outlet: 99 rows from one outlet keep their slots; the old 8-row ceiling is gone", async () => {
    // 150 BBC rows inside the window + one newer Reuters row. If any per-outlet
    // selection still ran, BBC would be cut near 8 and the rail would backfill
    // with other outlets; there are none, so the rail would be short.
    const bbc = ordinary(150, "t01r2-bbc");
    const reuters = row({
      title: "Taiwan Strait drills near Taipei close a sea lane",
      url: "https://www.reuters.com/world/t01r2-reuters",
      outlet: "Reuters",
      outletClass: "wire",
      seenAt: new Date(NOW).toISOString(),
    });
    const desk = await buildDesk([...bbc, reuters], [], NOW);
    const onRail = political(desk.rail);
    expect(onRail).toHaveLength(RAIL_CAP);
    expect(onRail.filter((event) => event.outlet === "BBC News")).toHaveLength(99);
    expect(onRail.some((event) => event.outlet === "Reuters")).toBe(true);
    // The ledger split is volume only: no outlet field exists to report.
    expect(Object.keys(desk.ledger.rail).sort()).toEqual(["cap", "held", "kept"]);
  });

  it("T01r2-outlet: an identical title from a different outlet is merged, not hidden", async () => {
    const title = "Russian bombing kills 26 people at Ukraine aid centre, Kyiv says";
    const events = await assemble(
      [
        row({ title, url: "https://www.bbc.co.uk/news/t01r2-dup-a" }),
        row({ title, url: "https://www.theguardian.com/world/t01r2-dup-b", outlet: "The Guardian", outletClass: "local_press" }),
      ],
      [],
      NOW,
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.sources.map((source) => source.outlet).sort()).toEqual(["BBC News", "The Guardian"]);
    expect(events[0]?.corroboration).toBe("multi");
  });
});

describe("claim: a seal needs official / two listed domains / a dataset alert", () => {
  it("T01r2-seal: two unlisted blogs and one listed + one blog cannot seal a fatality", async () => {
    const title = "Russian bombing kills 26 people at Ukraine aid centre, Kyiv says";
    const blogs = await assemble(
      [
        row({ title, url: "https://blog-one.example.org/t01r2-a", outlet: "Blog One", outletClass: "local_press" }),
        row({ title, url: "https://blog-two.example.net/t01r2-b", outlet: "Blog Two", outletClass: "local_press" }),
      ],
      [],
      NOW,
    );
    expect(blogs).toHaveLength(1);
    expect(blogs[0]?.mustSeeReasons).toContain("reported_fatalities");
    expect(blogs[0]?.mustSee).toBe(false);
    expect(blogs[0]?.corroboration).toBe("single");

    const mixed = await assemble(
      [
        row({ title, url: "https://www.bbc.co.uk/news/t01r2-mixed-a" }),
        row({ title, url: "https://blog-three.example.org/t01r2-b", outlet: "Blog Three", outletClass: "local_press" }),
      ],
      [],
      NOW,
    );
    expect(mixed[0]?.mustSee).toBe(false);
  });

  it("T01r2-seal: the gate counts listed domains, so one outlet on two listed domains seals", async () => {
    // SPEC says "two listed domains", not "two outlets". This pins the exact
    // reading: BBC News on bbc.co.uk + bbci.co.uk is two domains and seals,
    // while the corroboration copy (which counts outlets) still says single.
    const title = "Russian bombing kills 26 people at Ukraine aid centre, Kyiv says";
    const events = await assemble(
      [
        row({ title, url: "https://www.bbc.co.uk/news/t01r2-two-domain-a" }),
        row({ title, url: "https://www.bbci.co.uk/news/t01r2-two-domain-b" }),
      ],
      [],
      NOW,
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.mustSee).toBe(true);
    expect(events[0]?.corroboration).toBe("multi");
    // The card copy counts outlets, so the same row reads "Single listed
    // source" while its corroboration is "multi". Pinned as a consistency
    // gap, not a seal failure: SPEC:26 says "two listed domains", and this is
    // two domains owned by one outlet.
    expect(reportedByLabel(events[0]!.sources)).toBe("Single listed source");
  });

  it("T01r2-seal: a dataset alert seals a material title with no second domain", async () => {
    const events = await assemble(
      [
        row({
          title: "M 6.9 earthquake, 40 km SE of Fiji",
          url: "https://earthquake.usgs.gov/earthquakes/eventpage/t01r2-quake",
          outlet: "USGS",
          outletClass: "dataset",
          layer: "physical",
          datasetAlert: true,
          lat: -18.1,
          lon: 178.2,
        }),
      ],
      [],
      NOW,
    );
    expect(events[0]?.mustSee).toBe(true);
    expect(events[0]?.mustSeeReasons).toContain("mass_casualty_disaster");
  });
});

describe("claim: the refresh path never calls a model", () => {
  it("T01r2-model: a full due pass fetches feed URLs only, never a model endpoint", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return new Response(null, { status: 304 });
      }),
    );
    testForceDue(NOW);
    await testRefreshDue(NOW);

    expect(calls.length).toBeGreaterThan(0);
    const feedUrls = new Set(FEEDS.map((feed) => feed.url));
    for (const url of calls) {
      expect(feedUrls.has(url), `refresh fetched a non-feed URL: ${url}`).toBe(true);
    }
    for (const url of calls) {
      expect(url).not.toMatch(/11434|ollama|deepseek|openai|anthropic|generativelanguage/i);
    }
  });
});

describe("claim: a failed feed keeps its last rows", () => {
  it("T01r2-keep: a 304 with no ETag keeps the validator and the rows", async () => {
    const now = NOW;
    const fetchMock = vi.fn(async () => new Response(page(["Kyiv port reopens after storm"], stamp(now - HOUR)), { status: 200, headers: { etag: ETAG } }));
    vi.stubGlobal("fetch", fetchMock);
    const first = await testRefreshFeed(BBC, now);
    expect(first.items).toHaveLength(1);
    const rev = testFeedRev(BBC.id);

    // A broken 304: the validator we sent is still the one that matters.
    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 304 }));
    const unchanged = await testRefreshFeed(BBC, now + MINUTE, true);
    expect(unchanged.items.map((row) => row.url)).toEqual(first.items.map((row) => row.url));
    expect(unchanged.etag).toBe(ETAG);
    expect(unchanged.error).toBeNull();
    expect(testFeedRev(BBC.id)).toBe(rev);
  });

  it("T01r2-keep: a well-formed but empty channel must not wipe the kept rows", async () => {
    // Found in round 2 (T01r2-1), fixed in cache.ts: publish one row, then
    // answer 200 with a valid, empty RSS channel. That used to replace the
    // slot with [] and report the feed healthy, so rows vanished with no
    // failure line. It is now a named failure and the rows stay.
    const now = NOW;
    const fetchMock = vi.fn(async () => new Response(page(["Kyiv port reopens after storm"], stamp(now - HOUR)), { status: 200, headers: { etag: ETAG } }));
    vi.stubGlobal("fetch", fetchMock);
    const first = await testRefreshFeed(BBC, now);
    expect(first.items).toHaveLength(1);

    fetchMock.mockImplementationOnce(
      async () => new Response('<?xml version="1.0"?><rss version="2.0"><channel><title>T01r2</title></channel></rss>', { status: 200 }),
    );
    const after = await testRefreshFeed(BBC, now + MINUTE, true);
    expect(after.items).toHaveLength(1);
    expect(after.error).toBe("empty channel");
  });
});

describe("claim: a 429 with Retry-After is honoured safely", () => {
  it("T01r2-429: a huge Retry-After is bounded, not a multi-decade wedge", () => {
    // Found in round 2 (T01r2-2), fixed in host-backoff.ts: a CDN can send any
    // number of seconds. 999999999 s is ~31.7 years and used to override the
    // one-hour ceiling, so the feed never polled again. The header is now a
    // hint inside the ceiling, never an override of it.
    const retryAfter = parseRetryAfter("999999999", NOW);
    expect(retryAfter).toBe(MAX_BACKOFF_MS);
    const blocked = noteHostBlock(undefined, NOW, retryAfter);
    expect(blocked.until - NOW).toBeLessThanOrEqual(24 * HOUR);
    expect(MAX_BACKOFF_MS).toBe(HOUR);
  });
});

describe("claim: the depth shell covers a seven-day window", () => {
  it("T01r2-depth: exactly 7 days is inside, 7 days + 1 ms and a future stamp are outside", () => {
    const at = (offset: number) => new Date(NOW + offset).toISOString();
    expect(inDepthWindow(at(-DEPTH_WINDOW_MS), NOW)).toBe(true);
    expect(inDepthWindow(at(-DEPTH_WINDOW_MS - 1), NOW)).toBe(false);
    expect(inDepthWindow(at(MINUTE), NOW)).toBe(false);
    expect(inDepthWindow("not-a-date", NOW)).toBe(false);
  });

  it("T01r2-depth: an out-of-window peer adds no count and is not a shell peer", () => {
    const subject = {
      id: "subject",
      seenAt: new Date(NOW - HOUR).toISOString(),
      mentionedIso3: ["UKR"],
      countryIso3: "UKR",
      themes: ["ukraine"],
      layer: "political",
    };
    const inside = { ...subject, id: "inside", seenAt: new Date(NOW - 6 * DAY).toISOString() };
    const outside = { ...subject, id: "outside", seenAt: new Date(NOW - 7 * DAY - 1).toISOString() };
    expect(depthCount(subject, [subject, inside, outside], NOW)).toBe(2);
    expect(depthPeers(subject, [inside, outside], NOW).map((peer) => peer.id)).toEqual(["inside"]);
  });
});

describe("claim: cold start is complete", () => {
  it("T01r2-cold: two concurrent cold readers both get a complete fetching snapshot", async () => {
    // The poller's publish flight resolves void, exactly like
    // publish() -> trackFlight(buildAndPublish). The manual flight holds the
    // slot, so no live fetch is started by the readers.
    const flight = trackFlight(async () => undefined);
    const [left, right] = await Promise.all([readSnapshot(), readSnapshot()]);
    for (const snap of [left, right]) {
      expect(Array.isArray(snap.events)).toBe(true);
      expect(snap.events).toEqual([]);
      expect(Array.isArray(snap.feeds)).toBe(true);
      expect(typeof snap.revision).toBe("string");
      expect(snap.revision.length).toBeGreaterThan(0);
      expect(typeof snap.generatedAt).toBe("number");
      expect(snap.phase).toBe("fetching");
      expect(snap.stale).toBe(true);
    }
    await flight;
  });
});
