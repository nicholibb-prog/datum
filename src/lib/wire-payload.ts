import { promisify } from "node:util";
import { gzip } from "node:zlib";

import type { Snapshot } from "@/lib/types";

const gzipAsync = promisify(gzip);

/**
 * Items 65/66: the `/api/events` body was 5-7 MB, 53% of it `deskOf` (every
 * run-of-show row before the depth window) which no client reads, plus the full
 * drop-ledger record list that `/api/ledger` already serves. Project it down to
 * the fields the dashboard renders; server code keeps using the real Snapshot.
 */
export function wirePayload(snap: Snapshot): Partial<Snapshot> {
  const payload: Partial<Snapshot> = {
    ...snap,
    ledger: { ...snap.ledger, records: [] },
  };
  delete payload.deskOf;
  return payload;
}

/**
 * Item 65: Next compresses HTML but not route-handler JSON, so a 5 MB desk went
 * over the wire raw. Gzip here when the client asks (5.1 MB -> ~0.9 MB). The
 * async zlib call keeps the compression off the event loop.
 */
export async function jsonResponse(request: Request, value: unknown): Promise<Response> {
  const json = JSON.stringify(value);
  const acceptsGzip = /\bgzip\b/i.test(request.headers.get("accept-encoding") ?? "");
  if (!acceptsGzip) {
    return new Response(json, {
      headers: { "cache-control": "no-store", "content-type": "application/json" },
    });
  }
  const zipped = await gzipAsync(Buffer.from(json, "utf8"));
  return new Response(new Uint8Array(zipped), {
    headers: {
      "cache-control": "no-store",
      "content-type": "application/json",
      "content-encoding": "gzip",
      vary: "accept-encoding",
    },
  });
}
