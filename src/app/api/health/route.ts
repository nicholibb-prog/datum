import { currentDesk, deskState } from "@/lib/desk-store";
import { freshnessShape } from "@/lib/freshness-store";
import { feedPollChanges } from "@/lib/cache";

/**
 * Cheap liveness probe (item 181). The supervisor used to probe `/`, which
 * renders the whole page; under a build stall the page took >2 s and the
 * watchdog killed a healthy process 556 times. This route only reads the
 * published in-memory snapshot and never builds, so it answers even while the
 * desk is mid-refresh. It returns 200 whenever the process can answer at all;
 * `warm:false` means the poller has not published yet, which is a startup
 * condition, not a hang.
 */
export async function GET() {
  const snap = currentDesk();
  const state = deskState();
  const body = {
    ok: true,
    warm: state.warm && snap != null,
    feedsOk: snap ? snap.feeds.filter((feed) => feed.ok).length : 0,
    feedsFailed: snap ? snap.feeds.filter((feed) => !feed.ok).map((feed) => feed.id) : [],
    rows: snap ? snap.events.length + snap.depth.length : 0,
    deskRows: snap ? snap.deskOf.length : 0,
    warmedAt: snap ? snap.generatedAt : null,
    ageMs: snap ? Math.max(0, Date.now() - snap.generatedAt) : null,
    phase: snap ? snap.phase : null,
    stale: snap ? snap.stale : true,
    // geo-p95: the freshness buffer's shape (counts only), so a stalled p95 can
    // be read from the wire: samples held, of those past the 24 h window.
    freshness: freshnessShape(),
    // B12/7: the last poll's added/removed rows per feed (only feeds that moved).
    feedChanges: feedPollChanges(),
  };
  return Response.json(body, {
    headers: { "cache-control": "no-store", "x-datum-health": "1" },
  });
}
