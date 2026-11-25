import { existsSync } from "node:fs";
import { join } from "node:path";

import { triageStatus } from "@/lib/cache";
import { spendReport } from "@/lib/spend-report";
import { currentDesk } from "@/lib/desk-store";

/**
 * Triage observability. The cheap lane can fail silently for hours (it did for
 * 27 h: every pass returned "unparsable lane reply" and the ledger stayed put).
 * This route answers from the published snapshot, like /api/health, so it never
 * builds: model, last error, rows sorted, rows waiting, and the pause marker.
 */
export async function GET() {
  const snap = currentDesk();
  const dir = (process.env.DATUM_DIR ?? process.cwd()).trim() || process.cwd();
  const paused = ["OKKIN_PAUSE", "OKKIN_PAUSE.txt", "OKKIN_PAUSE.json"].some((name) =>
    existsSync(join(dir, "data", name)),
  );
  const scheduler = triageStatus();
  const spend = spendReport(Date.now());
  // The live last-pass record first; the published snapshot is the fallback for
  // a process that has just booted and has not run a pass yet.
  const okkin = scheduler.lastPass ?? snap?.okkin ?? null;
  return Response.json(
    {
      ok: true,
      warm: snap != null,
      paused,
      model: okkin?.model ?? null,
      error: okkin?.error ?? null,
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
