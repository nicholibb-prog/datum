import { afterEach, describe, expect, it, vi } from "vitest";

import { testRefreshFeed } from "@/lib/cache";
import { FEED_BASE_BACKOFF_MS } from "@/lib/feed-backoff";
import type { Feed } from "@/lib/feeds";

const NOW = Date.parse("2026-11-15T12:00:00.000Z");
const PUBLISHED = "Sun, 15 Nov 2026 11:00:00 GMT";

function feedFor(id: string): Feed {
  return {
    id,
    label: id,
    url: `https://empty-${id}.test/rss`,
    outlet: id,
    outletCountry: null,
    outletClass: "wire",
    language: "en",
    layer: "political",
    intervalMs: 60_000,
    kind: "rss",
  };
}

const GOOD = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title><item><title>Port reopens after storm</title><link>https://empty.test/a</link><pubDate>${PUBLISHED}</pubDate></item></channel></rss>`;
/** Well-formed, but the channel really is empty: zero rows is real news. */
const EMPTY_CHANNEL = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title></channel></rss>`;
/** A body cut mid-tag: the parser is lenient, but the document is not a feed. */
const TRUNCATED = `<?xml version="1.0"?><rss version="2.0"><channel><item><title>Broken`;

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * X02-2 (SPEC:34): a 200 with an empty or cut body is a failed poll. It used
 * to parse as zero rows and wipe the items the feed had already kept.
 */
describe("a 200 body that is not a feed is a failed poll (X02-2)", () => {
  it("keeps the kept rows on an empty body and names the error", async () => {
    const feed = feedFor(`empty-${NOW}`);
    const fetchMock = vi.fn(async () => new Response(GOOD, { status: 200, headers: { etag: '"v1"' } }));
    vi.stubGlobal("fetch", fetchMock);
    const first = await testRefreshFeed(feed, NOW);
    expect(first.items).toHaveLength(1);

    fetchMock.mockImplementationOnce(async () => new Response("", { status: 200 }));
    const second = await testRefreshFeed(feed, NOW + 60_000, true);
    expect(second.items.map((row) => row.url)).toEqual(first.items.map((row) => row.url));
    expect(second.error).toBe("empty body");
    // A failed poll is not a success: no fresh stamp, no dropped validator, and
    // the feed's own backoff clock now holds it.
    expect(second.fetchedAt).toBe(first.fetchedAt);
    expect(second.etag).toBe('"v1"');
    expect(second.nextAt).toBe(NOW + 60_000 + FEED_BASE_BACKOFF_MS);
  });

  it("keeps the kept rows when a body is cut off mid-document", async () => {
    const feed = feedFor(`cut-${NOW}`);
    const fetchMock = vi.fn(async () => new Response(GOOD, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await testRefreshFeed(feed, NOW);

    fetchMock.mockImplementationOnce(async () => new Response(TRUNCATED, { status: 200 }));
    const second = await testRefreshFeed(feed, NOW + 60_000, true);
    expect(second.items).toHaveLength(1);
    expect(second.error).toBe("unreadable body");
    expect(second.fetchedAt).toBe(NOW);
  });

  it("keeps the held rows when a well-formed channel arrives empty (T01r2-1)", async () => {
    // Round 1 decided an empty channel was a quiet feed and let it clear the
    // rail. T01r2-1 showed the user-visible cost: a source disappears with no
    // failure line anywhere, which is indistinguishable from a CDN stub or a
    // truncated upstream. The desk already treats a zero-byte 200 as a failed
    // poll; an empty channel now follows the same rule. The rows stay and the
    // failure is named, so the copy says what happened (SPEC: empty states).
    const feed = feedFor(`quiet-${NOW}`);
    const fetchMock = vi.fn(async () => new Response(GOOD, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await testRefreshFeed(feed, NOW);

    fetchMock.mockImplementationOnce(async () => new Response(EMPTY_CHANNEL, { status: 200 }));
    const second = await testRefreshFeed(feed, NOW + 60_000, true);
    expect(second.items.length).toBeGreaterThan(0);
    expect(second.error).toBe("empty channel");
  });

  it("counts the empty body as another failure instead of clearing the backoff", async () => {
    const feed = feedFor(`backoff-${NOW}`);
    const timeout = new Error("aborted");
    timeout.name = "TimeoutError";
    const fetchMock = vi.fn(async (): Promise<Response> => {
      throw timeout;
    });
    vi.stubGlobal("fetch", fetchMock);
    const failed = await testRefreshFeed(feed, NOW);
    expect(failed.nextAt).toBe(NOW + FEED_BASE_BACKOFF_MS);

    fetchMock.mockImplementationOnce(async () => new Response("  \n ", { status: 200 }));
    const retryAt = NOW + FEED_BASE_BACKOFF_MS;
    const second = await testRefreshFeed(feed, retryAt, true);
    expect(second.error).toBe("empty body");
    // Two failures in a row: 60 s, not the 30 s a cleared backoff would give.
    expect(second.nextAt).toBe(retryAt + FEED_BASE_BACKOFF_MS * 2);
  });
});
