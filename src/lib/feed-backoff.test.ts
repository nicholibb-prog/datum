import { afterEach, describe, expect, it, vi } from "vitest";

import { testRefreshFeed } from "@/lib/cache";
import { FEED_BASE_BACKOFF_MS, feedDelayMs, noteFeedFailure } from "@/lib/feed-backoff";
import type { Feed } from "@/lib/feeds";

const NOW = Date.parse("2026-11-15T12:00:00.000Z");

function feedFor(id: string): Feed {
  return {
    id,
    label: id,
    url: `https://backoff-${id}.test/rss`,
    outlet: id,
    outletCountry: null,
    outletClass: "wire",
    language: "en",
    layer: "political",
    intervalMs: 60_000,
    kind: "rss",
  };
}

describe("per-feed backoff", () => {
  it("doubles the wait per failure and caps at an hour", () => {
    const first = noteFeedFailure(undefined, NOW);
    expect(first.failures).toBe(1);
    expect(first.until - NOW).toBe(FEED_BASE_BACKOFF_MS);
    const second = noteFeedFailure(first, NOW);
    expect(second.until - NOW).toBe(FEED_BASE_BACKOFF_MS * 2);
    expect(feedDelayMs(second, NOW + 1_000)).toBe(second.until - (NOW + 1_000));
    expect(feedDelayMs(undefined, NOW)).toBe(0);
    let prev = undefined as ReturnType<typeof noteFeedFailure> | undefined;
    for (let i = 0; i < 20; i += 1) prev = noteFeedFailure(prev, NOW);
    expect(prev!.until - NOW).toBe(60 * 60_000);
  });

  it("skips the next poll while a feed is backing off, then clears on success", async () => {
    const feed = feedFor(`hold-${NOW}`);
    const timeout = new Error("aborted");
    timeout.name = "TimeoutError";
    const fetchMock = vi.fn(async (): Promise<Response> => {
      throw timeout;
    });
    vi.stubGlobal("fetch", fetchMock);

    const failed = await testRefreshFeed(feed, NOW);
    expect(failed.error).toBe("timeout");
    expect(failed.nextAt - NOW).toBe(FEED_BASE_BACKOFF_MS);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const held = await testRefreshFeed(feed, NOW + 1_000, true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(held.nextAt).toBe(failed.nextAt);

    const again = await testRefreshFeed(feed, NOW + FEED_BASE_BACKOFF_MS, true);
    expect(again.error).toBe("timeout");
    expect(again.nextAt - (NOW + FEED_BASE_BACKOFF_MS)).toBe(FEED_BASE_BACKOFF_MS * 2);

    fetchMock.mockImplementation(async () =>
      new Response(
        `<?xml version="1.0"?><rss version="2.0"><channel><item><title>Back</title><link>https://backoff.test/a</link><pubDate>Mon, 15 Nov 2026 11:00:00 GMT</pubDate></item></channel></rss>`,
        { status: 200, headers: { etag: '"ok"' } },
      ),
    );
    const recovered = await testRefreshFeed(feed, again.nextAt, true);
    expect(recovered.error).toBeNull();
    expect(recovered.items).toHaveLength(1);

    fetchMock.mockImplementation(async () => {
      throw timeout;
    });
    const reset = await testRefreshFeed(feed, recovered.nextAt, true);
    expect(reset.nextAt - recovered.nextAt).toBe(FEED_BASE_BACKOFF_MS);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
