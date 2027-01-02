import { afterEach, describe, expect, it, vi } from "vitest";

import { snapshot, testRefreshFeed } from "@/lib/cache";
import { FEEDS } from "@/lib/feeds";

// health() stamps feed freshness with the wall clock, so this test does too.
const NOW = Date.now();
// health() is built from the registry, so the test drives a real feed id.
const feed = FEEDS.find((entry) => entry.id === "bbc")!;
const PUBLISHED = new Date(NOW - 60 * 60_000).toUTCString();

const BODY = `<?xml version="1.0"?><rss version="2.0"><channel><item><title>Port reopens after storm</title><link>https://revision.test/a</link><pubDate>${PUBLISHED}</pubDate></item></channel></rss>`;

/**
 * W08-4: `/api/events` answers 304 from `snap.revision`, and the client's 304
 * branch never touches `snap.feeds`. If the revision hashes only the event
 * rows, a feed that starts failing with unchanged content keeps its old
 * `feeds` entry in every open tab, so a dead source looks healthy forever.
 */
describe("snapshot revision tracks feed health", () => {
  it("changes when a feed's last attempt fails, so a dead source cannot keep looking healthy", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(BODY, { status: 200 })),
    );
    await testRefreshFeed(feed, NOW);
    const healthy = await snapshot(NOW);
    const before = healthy.feeds.find((entry) => entry.id === feed.id);
    expect(before?.ok).toBe(true);
    expect(before?.error).toBeNull();
    expect(before?.count).toBe(1);

    const timeout = new Error("aborted");
    timeout.name = "TimeoutError";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw timeout;
      }),
    );
    await testRefreshFeed(feed, NOW + 1_000, true);
    const failed = await snapshot(NOW + 1_000);
    const after = failed.feeds.find((entry) => entry.id === feed.id);
    // The row set is untouched: the feed keeps its last item (SPEC:34) and
    // stays "ok" for its freshness window, which is exactly the state the
    // sources panel must name.
    expect(after?.ok).toBe(true);
    expect(after?.error).toBe("timeout");
    expect(after?.count).toBe(before?.count);
    expect(failed.events.map((event) => event.id)).toEqual(healthy.events.map((event) => event.id));

    expect(failed.revision).not.toBe(healthy.revision);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
