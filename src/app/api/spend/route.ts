import { spendReport } from "@/lib/spend-report";

/**
 * geo-t2560: DeepSeek spend for the MT day against the hard cap
 * (DEEPSEEK_DAILY_BUDGET_USD, default $0.10). Reads the guard's own ledger, so
 * it never builds a desk and agrees with what the triage lane enforces.
 */
export async function GET() {
  const report = spendReport(Date.now());
  return Response.json({ ok: true, deepseek: report }, { headers: { "cache-control": "no-store" } });
}
