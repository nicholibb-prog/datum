import { freshnessNow } from "@/lib/freshness-store";

/**
 * t2417: how long an item took from source publish to map. Returns median and
 * p95 lag over the last 30 min and the last 24 h, plus the count of items the
 * source gave no publish time for (counted, never dropped).
 */
export async function GET() {
  const report = freshnessNow(Date.now());
  return Response.json(report, { headers: { "cache-control": "no-store" } });
}
