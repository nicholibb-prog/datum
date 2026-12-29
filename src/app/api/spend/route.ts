import { spendReport } from "@/lib/spend-report";

/**
 * What Claude cost today against the hard cap (CLAUDE_DAILY_BUDGET_USD). Reads
 * the budget guard's own ledger, so it agrees with what the lane enforces.
 */
export async function GET() {
  const report = spendReport(Date.now());
  return Response.json({ ok: true, claude: report }, { headers: { "cache-control": "no-store" } });
}
