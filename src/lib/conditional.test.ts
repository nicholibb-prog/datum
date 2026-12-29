import { afterEach, describe, expect, it, vi } from "vitest";

import { testRefreshFeed } from "@/lib/cache";
import type { Feed } from "@/lib/feeds";
import { freshStore, freshnessNow, freshnessRows, markShown, resetFreshness } from "@/lib/freshness-store";

const now = Date.parse("2026-11-15T12:00:00Z");

function feedFor(id: string, intervalMs: number): Feed {
  return {
    id,
    label: id,
    url: `https://example-${id}.test/rss`,
    outlet: id,
    outletCountry: null,
    outletClass: "wire",
    language: "en",
    layer: "political",
    intervalMs,
    kind: "rss",
  };
}

const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
<item><title>Fresh item</title><link>https://example.test/a</link><pubDate>Mon, 15 Nov 2026 11:58:00 GMT</pubDate></item>
</channel></rss>`;

function headersOf(call: unknown[]): Record<string, string> {
  const init = call[1] as { headers?: Record<string, string> } | undefined;
  return init?.headers ?? {};
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("conditional requests", () => {
  it("sends If-None-Match and If-Modified-Since from the stored validators", async () => {
    const feed = feedFor(`c${Date.now()}`, 60_000);
    const fetchMock = vi.fn(async () => new Response(rss, {
      status: 200,
      headers: { etag: 'W/"v1"', "last-modified": "Sat, 15 Nov 2026 11:00:00 GMT" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    const slot = await testRefreshFeed(feed, now);
    expect(slot.etag).toBe('W/"v1"');
    expect(slot.modified).toBe("Sat, 15 Nov 2026 11:00:00 GMT");
    expect(slot.items.length).toBe(1);
    expect(headersOf(fetchMock.mock.calls[0]!).etag).toBeUndefined();

    fetchMock.mockImplementationOnce(async () => new Response(null, {
      status: 304,
      headers: { etag: 'W/"v1"' },
    }));
    const again = await testRefreshFeed(feed, now + 60_000, true);
    const sent = headersOf(fetchMock.mock.calls[1]!);
    expect(sent["if-none-match"]).toBe('W/"v1"');
    expect(sent["if-modified-since"]).toBe("Sat, 15 Nov 2026 11:00:00 GMT");
    // 304 is no work: the previous items and validators stay.
    expect(again.items.length).toBe(1);
    expect(again.error).toBeNull();
    expect(again.etag).toBe('W/"v1"');
  });

  it("keeps the validator it sent when a 304 carries a different ETag", async () => {
    // X02-3: adopting a 304's ETag without its body sends a validator for a
    // body we never received, so the next poll 304s forever and the feed wedges.
    const feed = feedFor(`etag304-${Date.now()}`, 60_000);
    const fetchMock = vi.fn(async () => new Response(rss, {
      status: 200,
      headers: { etag: 'W/"v1"', "last-modified": "Sat, 15 Nov 2026 11:00:00 GMT" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    await testRefreshFeed(feed, now);

    fetchMock.mockImplementationOnce(async () => new Response(null, {
      status: 304,
      headers: { etag: 'W/"v2"', "last-modified": "Sun, 16 Nov 2026 09:00:00 GMT" },
    }));
    const again = await testRefreshFeed(feed, now + 60_000, true);
    expect(again.etag).toBe('W/"v1"');
    expect(again.modified).toBe("Sat, 15 Nov 2026 11:00:00 GMT");
    expect(again.items.length).toBe(1);

    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 304 }));
    await testRefreshFeed(feed, now + 120_000, true);
    const sent = headersOf(fetchMock.mock.calls[2]!);
    expect(sent["if-none-match"]).toBe('W/"v1"');
    expect(sent["if-modified-since"]).toBe("Sat, 15 Nov 2026 11:00:00 GMT");
  });

  it("schedules a wire 60-120 s later and a slow feed at 300 s", async () => {
    const wire = feedFor(`w${Date.now()}`, 60_000);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(rss, { status: 200 })));
    const fast = await testRefreshFeed(wire, now);
    expect(fast.nextAt).toBeGreaterThanOrEqual(now + 60_000);
    expect(fast.nextAt).toBeLessThanOrEqual(now + 120_000);

    const slow = { ...feedFor(`s${Date.now()}`, 30 * 60_000), outletClass: "local_press" as const };
    const later = await testRefreshFeed(slow, now);
    expect(later.nextAt).toBeLessThanOrEqual(now + 300_000 + 54_000);
  });

  it("times a newly listed story from the previous poll, not from an hours-old stamp", async () => {
    resetFreshness();
    const feed = feedFor(`avail-${Date.now()}`, 60_000);
    const oldStamp = "Sun, 15 Nov 2026 09:00:00 GMT";
    const page = (titles: string[]) => `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${titles
      .map((title) => `<item><title>${title}</title><link>https://example.test/${title}</link><pubDate>${oldStamp}</pubDate></item>`)
      .join("")}</channel></rss>`;
    const fetchMock = vi.fn(async () => new Response(page(["Already"]), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await testRefreshFeed(feed, now);
    const census = freshnessRows().find((row) => row.id === "https://example.test/Already");
    expect(census?.availableAt).toBeNull();

    fetchMock.mockImplementation(async () => new Response(page(["Already", "Late"]), { status: 200 }));
    const second = now + 90_000;
    await testRefreshFeed(feed, second, true);
    const late = freshnessRows().find((row) => row.id === "https://example.test/Late");
    expect(late?.availableAt).toBe(now);
    expect(late?.publishedAt).toBe(Date.parse(oldStamp));
    markShown(freshStore(), [late!.id], second, { firstFetched: new Set([late!.id]) });
    const report = freshnessNow(second);
    expect(report.last30m.n).toBeGreaterThan(0);
    expect(report.last30m.p95Ms).toBe(90_000);
    expect(report.last30m.p95Ms).toBeLessThan(5 * 60_000);
    resetFreshness();
  });
});
