import { readSnapshot } from "@/lib/cache";

/**
 * Drop ledger (geo-t2397u): every parsed item as shown, a duplicate (with the
 * id it duplicates) or rejected with a reason. `?full=1` returns the record
 * list; the default is totals plus the first 200 records.
 */
export async function GET(request: Request) {
  const snap = await readSnapshot();
  const full = new URL(request.url).searchParams.get("full") === "1";
  const records = full ? snap.ledger.records : snap.ledger.records.slice(0, 200);
  return Response.json(
    { ...snap.ledger, records, okkin: snap.okkin },
    { headers: { "cache-control": "no-store" } },
  );
}
