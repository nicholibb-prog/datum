import { ledgerNow } from "@/lib/cache";

/**
 * Drop ledger (geo-t2397u): every parsed item as shown, a duplicate (with the
 * id it duplicates) or rejected with a reason. `?full=1` returns the record
 * list; the default is totals plus the first 200 records.
 *
 * B5/71: this read the snapshot through `readSnapshot()`, which rebuilt the
 * whole desk (2.2 s, and it could double a boot build) to serve 67 KB of
 * records. The ledger the last publish produced is already in memory; serve it.
 */
export async function GET(request: Request) {
  const ledger = ledgerNow();
  const full = new URL(request.url).searchParams.get("full") === "1";
  const records = full ? ledger.records : ledger.records.slice(0, 200);
  return Response.json(
    { ...ledger, records },
    { headers: { "cache-control": "no-store" } },
  );
}
