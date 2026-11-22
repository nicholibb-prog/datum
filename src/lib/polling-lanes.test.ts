import { afterEach, describe, expect, it, vi } from "vitest";

import { testRefreshFeed } from "@/lib/cache";
import type { Feed } from "@/lib/feeds";

const now = Date.parse("2026-11-15T12:00:00Z");

function feedFor(id: string): Feed {
  return {
    id,
    label: id,
    url: `https://example-${id}.test/rss`,
    outlet: id,
    outletCountry: null,
    outletClass: "wire",
    language: "en",
    layer: "political",
    intervalMs: 60_000,
    kind: "rss",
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
 * t2469: one slow or hanging source must not hold the cycle. With 4 lanes and
 * 4 requests per cycle a 12 s timeout on one host stalled the other ~120 feeds
 * well inside the 20 min goal.
 */
describe("parallel feed lanes (t2469)", () => {
  it("fetches many feeds in several lanes instead of one line", async () => {
    // Every feed takes 80 ms, so a single lane needs ~1.9 s for 24 feeds.
    const fetchMock = vi.fn(async (_input: string | URL) => {
      await new Promise((resolve) => setTimeout(resolve, 80));
      return new Response(rss("A", "Mon, 15 Nov 2026 11:58:00 GMT"), { status: 200, headers: { etag: '"v1"' } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const started = Date.now();
    const slots = await Promise.all(
      Array.from({ length: 24 }, (_, i) => testRefreshFeed(feedFor(`lane-${i}`), now)),
    );
    const elapsed = Date.now() - started;
    expect(slots.every((slot) => slot.items.length === 1)).toBe(true);
    expect(elapsed).toBeLessThan(900);
  });

  it("gives every feed its own slot even when others share a host", async () => {
    const fetchMock = vi.fn(async () => new Response(rss("B", "Mon, 15 Nov 2026 11:58:00 GMT"), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const [a, b] = await Promise.all([
      testRefreshFeed(feedFor("shared-a"), now),
      testRefreshFeed(feedFor("shared-b"), now),
    ]);
    expect(a.items.length).toBe(1);
    expect(b.items.length).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
