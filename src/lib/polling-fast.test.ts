import { afterEach, describe, expect, it, vi } from "vitest";

import { testRefreshFeed } from "@/lib/cache";
import type { Feed } from "@/lib/feeds";
import { isFastFeed, jitterCeiling, maxPollIntervalMs, nextPollAt, pollIntervalMs } from "@/lib/freshness";

const now = Date.parse("2026-11-15T12:00:00Z");

function feedFor(id: string, extra: Partial<Feed> = {}): Feed {
  return {
    id,
    label: id,
    url: `https://example-${id}.test/rss`,
    outlet: id,
    outletCountry: null,
    outletClass: "wire",
    language: "en",
    layer: "political",
    intervalMs: 10 * 60_000,
    kind: "rss",
    ...extra,
  };
}

function rss(title: string, when: string): string {
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
<item><title>${title}</title><link>https://example.test/${title}</link><pubDate>${when}</pubDate></item>
</channel></rss>`;
}

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * t2469: a 304 must cost one cheap request and no desk rebuild, and a feed
 * without validators must still send a last-modified it was given once.
 */
describe("conditional polling keeps the validators (t2469)", () => {
  it("keeps last-modified across 304s that omit it", async () => {
    const feed = feedFor(`lm${Date.now()}`);
    const fetchMock = vi.fn(async () => new Response(rss("A", "Mon, 15 Nov 2026 11:58:00 GMT"), {
      status: 200,
      headers: { "last-modified": "Sat, 15 Nov 2026 11:00:00 GMT" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const first = await testRefreshFeed(feed, now);
    expect(first.modified).toBe("Sat, 15 Nov 2026 11:00:00 GMT");
    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 304 }));
    const second = await testRefreshFeed(feed, now + 60_000, true);
    expect(second.modified).toBe("Sat, 15 Nov 2026 11:00:00 GMT");
    const third = await testRefreshFeed(feed, now + 120_000, true);
    const call = fetchMock.mock.calls[2] as unknown[] | undefined;
    const sent = ((call?.[1] as { headers?: Record<string, string> } | undefined)?.headers) ?? {};
    expect(sent["if-modified-since"]).toBe("Sat, 15 Nov 2026 11:00:00 GMT");
    expect(third.items.length).toBe(1);
  });

  it("keeps the previous items when a 200 repeats them unchanged", async () => {
    const feed = feedFor(`same${Date.now()}`);
    const body = rss("B", "Mon, 15 Nov 2026 11:50:00 GMT");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200 })));
    const first = await testRefreshFeed(feed, now);
    const again = await testRefreshFeed(feed, now + 1_000, true);
    expect(again.items.map((item) => item.url)).toEqual(first.items.map((item) => item.url));
    expect(again.fetchedAt).toBe(now + 1_000);
  });
});

describe("poll cadence stays inside 30 s at the fastest (t2469)", () => {
  it("never polls a hot feed faster than 30 s", () => {
    for (const id of ["a", "bbc", "usgs45"]) {
      const feed = feedFor(id, { outletClass: "wire" });
      expect(pollIntervalMs(feed)).toBeGreaterThanOrEqual(30_000);
      expect(isFastFeed(feed)).toBe(true);
      expect(nextPollAt(feed, now, 1, true)).toBeGreaterThanOrEqual(now + 30_000);
      expect(maxPollIntervalMs(feed)).toBeLessThanOrEqual(180_000);
      expect(jitterCeiling(pollIntervalMs(feed))).toBeLessThanOrEqual(120_000);
    }
  });

  it("keeps the slow lane at or under 120 s", () => {
    expect(pollIntervalMs(feedFor("slow", { outletClass: "local_press", intervalMs: 60 * 60_000 }))).toBeLessThanOrEqual(120_000);
  });
});
