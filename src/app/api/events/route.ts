import { readSnapshot } from "@/lib/cache";
import { jsonResponse, wirePayload } from "@/lib/wire-payload";

/**
 * The dashboard's poll target. Sends a projected Snapshot (no `deskOf`, no
 * ledger record list) and gzips it when the client accepts gzip. The full
 * ledger record list stays on `/api/ledger?full=1`.
 */
export async function GET(request: Request) {
  return jsonResponse(request, wirePayload(await readSnapshot()));
}
