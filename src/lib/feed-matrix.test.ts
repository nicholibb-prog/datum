import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readSnapshot, snapshot, testFeedRev, testForceDue, testRefreshDue, testRefreshFeed } from "@/lib/cache";
import { deskState, resetDesk } from "@/lib/desk-store";
import { FEED_BASE_BACKOFF_MS } from "@/lib/feed-backoff";
import { sourceLine, sourceLists } from "@/lib/feed-health";
import { FEEDS } from "@/lib/feeds";
import { healthStatus } from "@/lib/mast-status";
import { deskStateLine } from "@/lib/offline";

/**
 * R08 / G9: the feed failure matrix, end to end. Every scenario feeds a real
 * HTTP-shaped response through the production poll path (`refreshFeed` ->
 * `feedBodyProblem` -> `parseFeedDocument`) and then reads the real assembler
 * (`snapshot`/`readSnapshot` -> `buildDesk`). Nothing here hand-builds a
 * RawItem or a GeoEvent.
 *
 * Two invariants are asserted on every failure:
 *   - the feed keeps the rows it already held (SPEC:34);
 *   - the per-feed content revision does not bump (desk version only moves for
 *     the health transition, never as if new content arrived).
 */
const BBC = FEEDS.find((feed) => feed.id === "bbc")!;
const ETAG = '"v1"';

function page(titles: string[], published: string): string {
  const items = titles
    .map(
      (title, index) =>
        `<item><title>${title}</title><link>https://matrix.test/${index}-${encodeURIComponent(title)}</link><pubDate>${published}</pubDate></item>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>Matrix</title>${items}</channel></rss>`;
}

function stamp(now: number): string {
  return new Date(now - 60 * 60_000).toUTCString();
}

function timeoutError(): Error {
  const error = new Error("aborted");
  error.name = "TimeoutError";
  return error;
}

function headersOf(call: unknown[]): Record<string, string> {
  const init = call[1] as { headers?: Record<string, string> } | undefined;
  return init?.headers ?? {};
}

function reset(): void {
  const bag = (globalThis as { __datum?: { timer?: ReturnType<typeof setInterval> } }).__datum;
  if (bag?.timer) clearInterval(bag.timer);
  delete (globalThis as { __datum?: unknown }).__datum;
  resetDesk();
}

beforeEach(reset);
afterEach(() => {
  reset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function progressLine(snap: Awaited<ReturnType<typeof snapshot>>): string {
  const failed = snap.feeds.filter((feed) => !feed.ok || feed.error);
  return healthStatus({
    offline: false,
    phase: snap.phase,
    pending: snap.pending,
    failed: failed.map((feed) => ({ label: feed.label, error: feed.error })),
  }).text;
}

function feedOf(snap: Awaited<ReturnType<typeof snapshot>>) {
  return snap.feeds.find((entry) => entry.id === BBC.id)!;
}

/** Every failure keeps the old rows and a future retry time (no clear). */
function expectKeptWithBackoff(slot: Awaited<ReturnType<typeof testRefreshFeed>>, fetchedAt: number, retryAt: number): void {
  expect(slot.fetchedAt).toBe(fetchedAt);
  expect(slot.nextAt).toBe(retryAt);
  expect(slot.nextAt).toBeGreaterThan(fetchedAt);
}

describe("feed failure matrix (G9)", () => {
  it("1. empty 200 body keeps rows, names 'empty body', keeps the validator", async () => {
    const now = Date.now();
    const fetchMock = vi.fn(async () => new Response(page(["Kyiv port reopens after storm"], stamp(now)), { status: 200, headers: { etag: ETAG } }));
    vi.stubGlobal("fetch", fetchMock);
    const first = await testRefreshFeed(BBC, now);
    expect(first.items).toHaveLength(1);
    const rev = testFeedRev(BBC.id);

    fetchMock.mockImplementationOnce(async () => new Response("", { status: 200 }));
    const failed = await testRefreshFeed(BBC, now + 60_000, true);
    expect(failed.items.map((row) => row.url)).toEqual(first.items.map((row) => row.url));
    expect(failed.error).toBe("empty body");
    expect(failed.etag).toBe(ETAG);
    expectKeptWithBackoff(failed, now, now + 60_000 + FEED_BASE_BACKOFF_MS);
    // A failed poll is not a content revision.
    expect(testFeedRev(BBC.id)).toBe(rev);

    const snap = await snapshot(now + 60_000);
    expect(snap.events.length).toBeGreaterThan(0);
    const health = feedOf(snap);
    expect(health.count).toBe(1);
    expect(health.error).toBe("empty body");
    const { failed: failedFeeds } = sourceLists(snap.feeds);
    expect(failedFeeds.some((feed) => feed.id === BBC.id)).toBe(true);
    expect(sourceLine(health)).toContain("empty body");
    expect(sourceLine(health)).toContain("1 item kept");
    expect(progressLine(snap)).toContain("BBC News (empty body)");
  });

  it("2. truncated XML (half an <item>) is a named failure and keeps rows", async () => {
    const now = Date.now();
    const fetchMock = vi.fn(async () => new Response(page(["Kyiv port reopens after storm"], stamp(now)), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const first = await testRefreshFeed(BBC, now);
    const rev = testFeedRev(BBC.id);

    fetchMock.mockImplementationOnce(async () => new Response('<?xml version="1.0"?><rss version="2.0"><channel><item><title>Broken', { status: 200 }));
    const failed = await testRefreshFeed(BBC, now + 60_000, true);
    expect(failed.items.map((row) => row.url)).toEqual(first.items.map((row) => row.url));
    expect(failed.error).toBe("unreadable body");
    expectKeptWithBackoff(failed, now, now + 60_000 + FEED_BASE_BACKOFF_MS);
    expect(testFeedRev(BBC.id)).toBe(rev);

    const snap = await snapshot(now + 60_000);
    expect(snap.events.length).toBeGreaterThan(0);
    expect(feedOf(snap).count).toBe(1);
    expect(progressLine(snap)).toContain("BBC News (unreadable body)");
  });

  it("3. 304 with the same ETag is no rebuild and keeps the validator", async () => {
    const now = Date.now();
    const modified = new Date(now - 3_600_000).toUTCString();
    const fetchMock = vi.fn(async () => new Response(page(["Kyiv port reopens after storm"], stamp(now)), { status: 200, headers: { etag: ETAG, "last-modified": modified } }));
    vi.stubGlobal("fetch", fetchMock);
    const first = await testRefreshFeed(BBC, now);
    const version = deskState().version;
    const rev = testFeedRev(BBC.id);
    const before = await snapshot(now);

    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 304, headers: { etag: ETAG, "last-modified": modified } }));
    const again = await testRefreshFeed(BBC, now + 60_000, true);
    const sent = headersOf(fetchMock.mock.calls[1]!);
    expect(sent["if-none-match"]).toBe(ETAG);
    expect(sent["if-modified-since"]).toBe(modified);
    expect(again.items.map((row) => row.url)).toEqual(first.items.map((row) => row.url));
    expect(again.etag).toBe(ETAG);
    expect(again.modified).toBe(modified);
    expect(again.error).toBeNull();
    expect(again.fetchedAt).toBe(now + 60_000);
    // 304 is no work: the desk is not rebuilt and the revision does not move.
    expect(deskState().version).toBe(version);
    expect(testFeedRev(BBC.id)).toBe(rev);
    const after = await snapshot(now + 60_000);
    expect(after.revision).toBe(before.revision);
  });

  it("4. 304 with a changed ETag keeps the validator it sent, then a 200 recovers", async () => {
    const now = Date.now();
    const modified = new Date(now - 3_600_000).toUTCString();
    const fetchMock = vi.fn(async () => new Response(page(["Kyiv port reopens after storm"], stamp(now)), { status: 200, headers: { etag: ETAG, "last-modified": modified } }));
    vi.stubGlobal("fetch", fetchMock);
    await testRefreshFeed(BBC, now);

    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 304, headers: { etag: '"v2"', "last-modified": new Date(now).toUTCString() } }));
    const again = await testRefreshFeed(BBC, now + 60_000, true);
    expect(again.etag).toBe(ETAG);
    expect(again.modified).toBe(modified);
    expect(again.items).toHaveLength(1);
    // A 304 schedules the normal cadence, not a backoff: the feed is not wedged.
    expect(again.nextAt).toBeGreaterThanOrEqual(now + 60_000 + 60_000);
    expect(again.nextAt).toBeLessThanOrEqual(now + 60_000 + 120_000);

    fetchMock.mockImplementationOnce(async () => new Response(page(["Kyiv port reopens after storm", "Kyiv rail link reopens"], stamp(now)), { status: 200, headers: { etag: '"v3"' } }));
    const recovered = await testRefreshFeed(BBC, now + 120_000, true);
    const third = headersOf(fetchMock.mock.calls[2]!);
    // It re-sent the validator for the body it actually holds, not the 304's.
    expect(third["if-none-match"]).toBe(ETAG);
    expect(recovered.items).toHaveLength(2);
    expect(recovered.etag).toBe('"v3"');
    expect(recovered.error).toBeNull();
  });

  it("5. 429 with Retry-After is honoured, keeps rows, and health says rate-limited", async () => {
    const now = Date.now();
    const fetchMock = vi.fn(async () => new Response(page(["Kyiv port reopens after storm"], stamp(now)), { status: 200, headers: { etag: ETAG } }));
    vi.stubGlobal("fetch", fetchMock);
    const first = await testRefreshFeed(BBC, now);
    const rev = testFeedRev(BBC.id);

    fetchMock.mockImplementationOnce(async () => new Response("", { status: 429, headers: { "retry-after": "120" } }));
    const limited = await testRefreshFeed(BBC, now + 60_000, true);
    expect(limited.items.map((row) => row.url)).toEqual(first.items.map((row) => row.url));
    expect(limited.error).toBe("429");
    // Retry-After wins over the 30 s host floor.
    expect(limited.nextAt).toBe(now + 60_000 + 120_000);
    expect(limited.etag).toBe(ETAG);
    expect(testFeedRev(BBC.id)).toBe(rev);

    const snap = await snapshot(now + 60_000);
    expect(snap.events.length).toBeGreaterThan(0);
    const health = feedOf(snap);
    expect(health.error).toBe("429");
    expect(health.count).toBe(1);
    expect(sourceLine(health)).toContain("rate limited (429); backing off");
    expect(sourceLists(snap.feeds).failed.some((feed) => feed.id === BBC.id)).toBe(true);
    expect(progressLine(snap)).toContain("BBC News (429)");
  });

  it("5b. a 429 does not clear the feed's own failure clock", async () => {
    const now = Date.now();
    const fetchMock = vi.fn(async (): Promise<Response> => {
      throw timeoutError();
    });
    vi.stubGlobal("fetch", fetchMock);
    const first = await testRefreshFeed(BBC, now);
    expect(first.nextAt).toBe(now + FEED_BASE_BACKOFF_MS);

    fetchMock.mockImplementationOnce(async () => new Response("", { status: 429, headers: { "retry-after": "90" } }));
    const limited = await testRefreshFeed(BBC, now + FEED_BASE_BACKOFF_MS, true);
    expect(limited.error).toBe("429");

    fetchMock.mockImplementationOnce(async (): Promise<Response> => {
      throw timeoutError();
    });
    const third = await testRefreshFeed(BBC, now + FEED_BASE_BACKOFF_MS + 1, true);
    // Two failures in a row: 60 s, not the 30 s a cleared clock would give.
    expect(third.nextAt).toBe(now + FEED_BASE_BACKOFF_MS + 1 + FEED_BASE_BACKOFF_MS * 2);
  });

  it("6. 403 is a named failure and keeps the rows", async () => {
    const now = Date.now();
    const fetchMock = vi.fn(async () => new Response(page(["Kyiv port reopens after storm"], stamp(now)), { status: 200, headers: { etag: ETAG } }));
    vi.stubGlobal("fetch", fetchMock);
    const first = await testRefreshFeed(BBC, now);
    const rev = testFeedRev(BBC.id);

    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 403 }));
    const blocked = await testRefreshFeed(BBC, now + 60_000, true);
    expect(blocked.items.map((row) => row.url)).toEqual(first.items.map((row) => row.url));
    expect(blocked.error).toBe("403");
    expect(blocked.etag).toBe(ETAG);
    expect(blocked.nextAt).toBe(now + 60_000 + 30_000);
    expect(testFeedRev(BBC.id)).toBe(rev);

    const snap = await snapshot(now + 60_000);
    expect(snap.events.length).toBeGreaterThan(0);
    expect(feedOf(snap).count).toBe(1);
    expect(sourceLine(feedOf(snap))).toContain("blocked (403); backing off");
    expect(progressLine(snap)).toContain("BBC News (403)");
  });

  it("7. malformed XML (valid encoding, broken structure) is a named failure", async () => {
    const now = Date.now();
    const fetchMock = vi.fn(async () => new Response(page(["Kyiv port reopens after storm"], stamp(now)), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const first = await testRefreshFeed(BBC, now);
    const rev = testFeedRev(BBC.id);

    // Well-formed text, but the tags do not nest: not a feed document.
    const malformed = `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><item><title>Kyiv</title></channel></item></rss>`;
    fetchMock.mockImplementationOnce(async () => new Response(malformed, { status: 200 }));
    const failed = await testRefreshFeed(BBC, now + 60_000, true);
    expect(failed.items.map((row) => row.url)).toEqual(first.items.map((row) => row.url));
    expect(failed.error).toBe("unreadable body");
    expectKeptWithBackoff(failed, now, now + 60_000 + FEED_BASE_BACKOFF_MS);
    expect(testFeedRev(BBC.id)).toBe(rev);

    const snap = await snapshot(now + 60_000);
    expect(snap.events.length).toBeGreaterThan(0);
    expect(feedOf(snap).count).toBe(1);
    expect(sourceLine(feedOf(snap))).toContain("unreadable body");
  });

  it("8. all feeds down still serves the last desk with stale:true and rows on the rail", async () => {
    // health() stamps freshness from the wall clock, so the matrix runs on a
    // fake Date only (real timers: the poll pool and the build ticker use them).
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.parse("2026-11-15T12:00:00.000Z");
    vi.setSystemTime(t0);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(page(["Kyiv port reopens after storm"], stamp(t0)), { status: 200 })));
    await testRefreshFeed(BBC, t0);

    const bag = (globalThis as { __datum?: { slots: Map<string, { nextAt: number }>; gdeltNextAt: number; triagePassAt?: number } }).__datum!;
    // Hold the scheduler quiet so the first read only publishes.
    for (const slot of bag.slots.values()) slot.nextAt = t0 + 3_600_000;
    bag.gdeltNextAt = t0 + 3_600_000;
    const healthy = await readSnapshot(t0);
    expect(healthy.stale).toBe(false);
    expect(healthy.events.length).toBeGreaterThan(0);

    // 25 minutes later every feed and GDELT is down, through the real poll path.
    const now = t0 + 25 * 60_000;
    vi.setSystemTime(now);
    vi.stubGlobal("fetch", vi.fn(async (): Promise<Response> => {
      throw timeoutError();
    }));
    testForceDue(now);
    bag.gdeltNextAt = now;
    bag.triagePassAt = now; // the triage pass is not what this scenario measures
    await testRefreshDue(now);

    const down = await readSnapshot(now);
    // The read path must rebuild the last desk and mark it stale, not serve the
    // pre-outage healthy copy forever.
    expect(down.stale).toBe(true);
    expect(down.events.length).toBeGreaterThan(0);
    expect(down.events.some((event) => event.title.includes("Kyiv port reopens"))).toBe(true);
    expect(down.deskOf.length).toBeGreaterThan(0);
    const health = feedOf(down);
    expect(health.count).toBe(1);
    expect(health.error).toBe("timeout");
    expect(health.ok).toBe(false);

    const line = deskStateLine({
      stale: down.stale,
      partial: down.partial,
      failed: down.feeds.filter((feed) => !feed.ok).length,
      listed: down.feeds.length,
    });
    expect(line).toContain("No listed source answered");
    expect(line).toContain("last items kept");
    expect(progressLine(down)).toContain("sources failed");
    expect(progressLine(down)).toContain("BBC News (timeout)");
  });

  it("9. recovery: a 200 with new items replaces rows, clears health, bumps the revision", async () => {
    const now = Date.now();
    const fetchMock = vi.fn(async () => new Response(page(["Kyiv port reopens after storm"], stamp(now)), { status: 200, headers: { etag: ETAG } }));
    vi.stubGlobal("fetch", fetchMock);
    await testRefreshFeed(BBC, now);
    const rev = testFeedRev(BBC.id);

    fetchMock.mockImplementationOnce(async () => new Response("", { status: 200 }));
    await testRefreshFeed(BBC, now + 60_000, true);
    const failedSnap = await snapshot(now + 60_000);
    const failedVersion = deskState().version;
    expect(feedOf(failedSnap).error).toBe("empty body");
    expect(testFeedRev(BBC.id)).toBe(rev);

    fetchMock.mockImplementationOnce(async () => new Response(page(["Kyiv port reopens after storm", "Kyiv rail link reopens"], stamp(now)), { status: 200, headers: { etag: '"v2"' } }));
    const recovered = await testRefreshFeed(BBC, now + 120_000, true);
    // Rows are replaced by the new page, not appended to the kept set.
    expect(recovered.items).toHaveLength(2);
    expect(recovered.items.some((row) => row.url.includes("rail%20link"))).toBe(true);
    expect(recovered.error).toBeNull();
    expect(recovered.etag).toBe('"v2"');
    expect(recovered.fetchedAt).toBe(now + 120_000);
    expect(deskState().version).toBeGreaterThan(failedVersion);
    expect(testFeedRev(BBC.id)).toBeGreaterThan(rev);

    const healthySnap = await snapshot(now + 120_000);
    expect(healthySnap.revision).not.toBe(failedSnap.revision);
    const health = feedOf(healthySnap);
    expect(health.error).toBeNull();
    expect(health.ok).toBe(true);
    expect(health.count).toBe(2);
    expect(sourceLists(healthySnap.feeds).ok.some((feed) => feed.id === BBC.id)).toBe(true);
  });

  it("10. identical 200 twice does not bump the revision or duplicate rows", async () => {
    const now = Date.now();
    const body = page(["Kyiv port reopens after storm"], stamp(now));
    const fetchMock = vi.fn(async () => new Response(body, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const first = await testRefreshFeed(BBC, now);
    const version = deskState().version;
    const rev = testFeedRev(BBC.id);
    const before = await snapshot(now);

    fetchMock.mockImplementationOnce(async () => new Response(body, { status: 200 }));
    const again = await testRefreshFeed(BBC, now + 60_000, true);
    expect(again.items).toHaveLength(first.items.length);
    expect(again.items.map((row) => row.url)).toEqual(first.items.map((row) => row.url));
    expect(new Set(again.items.map((row) => row.url)).size).toBe(again.items.length);
    expect(deskState().version).toBe(version);
    expect(testFeedRev(BBC.id)).toBe(rev);

    const after = await snapshot(now + 60_000);
    expect(after.revision).toBe(before.revision);
    expect(feedOf(after).count).toBe(1);
  });
});
