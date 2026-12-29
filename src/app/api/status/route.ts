import { triageStatus } from "@/lib/cache";
import { currentDesk, deskState } from "@/lib/desk-store";
import { deskStatus } from "@/lib/desk-status";

/**
 * Green, amber or red, with the reason in one sentence. Read-only: it answers
 * from memory, so it never builds a desk, reads a feed or calls a model.
 */
export async function GET() {
  const snap = currentDesk();
  const now = Date.now();
  const answer = deskStatus({
    warm: deskState().warm && snap != null,
    ageMs: snap ? Math.max(0, now - snap.generatedAt) : null,
    upMs: process.uptime() * 1000,
    headlines: snap ? new Set([...snap.events, ...snap.depth].map((event) => event.id)).size : 0,
    stale: snap?.stale ?? false,
    sources: snap?.feeds.length ?? 0,
    failed: snap ? snap.feeds.filter((feed) => !feed.ok).map((feed) => feed.id) : [],
    synthetic: snap?.synthetic ?? false,
    triage: triageStatus().view,
  });
  return Response.json({ app: "datum", ...answer, checkedAt: new Date(now).toISOString() }, { headers: { "cache-control": "no-store" } });
}
