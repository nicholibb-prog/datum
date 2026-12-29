import { triageStatus } from "@/lib/cache";
import { spendReport } from "@/lib/spend-report";
import { currentDesk } from "@/lib/desk-store";

/**
 * Why headlines are or are not being sorted. Answers from memory, like
 * /api/health, so it never builds a desk and never calls a model. `error` is a
 * plain sentence, set only while the lane in use is down; `lanes` says the same
 * for each model on its own.
 */
export async function GET() {
  const snap = currentDesk();
  const scheduler = triageStatus();
  const spend = spendReport(Date.now());
  // The live last-pass record first; the published snapshot is the fallback for
  // a process that has just booted and has not run a pass yet.
  const okkin = scheduler.lastPass ?? snap?.okkin ?? null;
  return Response.json(
    {
      ok: true,
      warm: snap != null,
      paused: scheduler.view.state === "paused",
      model: okkin?.model ?? null,
      state: scheduler.view.state,
      message: scheduler.view.message,
      error: scheduler.view.state === "down" ? scheduler.view.message : null,
      lanes: scheduler.view.lanes,
      waiting: scheduler.waiting,
      classified: okkin?.classified ?? 0,
      unclassified: okkin?.unclassified ?? 0,
      itemsPerMinute: okkin?.itemsPerMinute ?? 0,
      tookMs: okkin?.tookMs ?? 0,
      updatedAt: okkin?.updatedAt ?? null,
      rows: snap ? snap.events.length + snap.depth.length : 0,
      // Why the last pass did or did not start.
      scheduler,
      // geo-t2560: DeepSeek spend for the MT day, from the guard's own ledger.
      spend,
    },
    { headers: { "cache-control": "no-store", "x-datum-triage": "1" } },
  );
}
