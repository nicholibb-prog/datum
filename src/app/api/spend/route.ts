import { spendReport } from "@/lib/spend-report";

/**
 * What DeepSeek cost today against the hard cap (DEEPSEEK_DAILY_BUDGET_USD). Reads
 * the budget guard's own ledger, so it agrees with what the lane enforces.
 */
export async function GET() {
  const report = spendReport(Date.now());
  return Response.json({ ok: true, deepseek: report }, { headers: { "cache-control": "no-store" } });
}
