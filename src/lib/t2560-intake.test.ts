import { describe, expect, it, vi } from "vitest";

import { MAX_ROWS, parseFeedDocument } from "@/lib/parse-feed";
import { feedPollChanges, testRefreshFeed } from "@/lib/cache";
import { FEEDS } from "@/lib/feeds";

/**
 * B12: intake and parsing. 24 - one poll may not hand the desk 20k rows;
 * 7 - a poll says what it added and removed; 4 - a failed fetch keeps the
 * cause instead of the single word "failed".
 */
const feed = FEEDS[0]!;

function rss(count: number): string {
  const items = Array.from(
    { length: count },
    (_, i) => `<item><title>Story ${i} on a border crossing</title><link>https://x.test/${i}</link><pubDate>Mon, 24 Nov 2026 10:00:00 GMT</pubDate></item>`,
  ).join("");
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${items}</channel></rss>`;
}

describe("B12/24 a feed page is capped", () => {
  it("keeps the newest MAX_ROWS rows and logs the drop", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const rows = parseFeedDocument(feed, rss(MAX_ROWS + 500), Date.UTC(2026, 10, 24, 12));
    expect(rows).toHaveLength(MAX_ROWS);
    expect(rows[0]!.url).toBe("https://x.test/0");
    expect(rows[rows.length - 1]!.url).toBe(`https://x.test/${MAX_ROWS - 1}`);
    expect(logged.mock.calls.join(" ")).toMatch(/carried 1001 rows; kept the newest 1000/);
    logged.mockRestore();
  });

  it("leaves an ordinary feed page untouched", () => {
    expect(parseFeedDocument(feed, rss(50), Date.UTC(2026, 10, 24, 12))).toHaveLength(50);
  });
});

describe("B12/7 and B12/4 the poll reports what happened", () => {
  it("records added/removed rows for a poll and keeps the cause of a failure", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    fetchSpy.mockResolvedValue(new Response(rss(3), { status: 200 }));
    await testRefreshFeed(feed, Date.now(), true);
    const first = feedPollChanges()[feed.id];
    expect(first).toEqual({ added: 3, removed: 0 });

    // The page scrolls: one row arrives and the two oldest leave (+1 -2).
    fetchSpy.mockResolvedValue(new Response(rss(2).replace("https://x.test/0", "https://x.test/new"), { status: 200 }));
    await testRefreshFeed(feed, Date.now() + 1_000, true);
    expect(feedPollChanges()[feed.id]).toEqual({ added: 1, removed: 2 });

    // A network failure stores its cause, not "failed".
    fetchSpy.mockRejectedValue(new TypeError("getaddrinfo ENOTFOUND example.test"));
    const slot = await testRefreshFeed(feed, Date.now() + 2_000, true);
    expect(slot.error).toMatch(/ENOTFOUND/);
    expect(logged.mock.calls.join(" ")).toMatch(/ENOTFOUND/);
    fetchSpy.mockRestore();
    logged.mockRestore();
  });
});
