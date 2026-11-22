import { readSnapshot } from "@/lib/cache";
import { jsonResponse, wirePayload } from "@/lib/wire-payload";

/**
 * The dashboard's poll target. Sends a projected Snapshot (no `deskOf`, no
 * ledger record list) and gzips it when the client accepts gzip. The full
 * ledger record list stays on `/api/ledger?full=1`.
 */
export async function GET(request: Request) {
  const snap = await readSnapshot();
  // Item 69: the revision changes only when the desk content changes, so an
  // unchanged poll answers 304 and the 400 KB body never leaves the process.
  return jsonResponse(request, wirePayload(snap), snap.revision);
}
