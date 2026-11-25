import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

import type { Snapshot } from "@/lib/types";

const gzipAsync = promisify(gzip);
/** B5/80: a response header the desk log and its callers can follow. */
export const REQUEST_ID_HEADER = "x-request-id";

/**
 * Items 65/66: the `/api/events` body was 5-7 MB, 53% of it `deskOf` (every
 * run-of-show row before the depth window) which no client reads, plus the full
 * drop-ledger record list that `/api/ledger` already serves. Project it down to
 * the fields the dashboard renders; server code keeps using the real Snapshot.
 */
/** If-None-Match is a comma list and may carry a weak `W/` prefix. */
function matchesEtag(header: string | null, tag: string): boolean {
  if (!header) return false;
  return header
    .split(",")
    .map((part) => part.trim().replace(/^W\//, ""))
    .includes(tag);
}

export function wirePayload(snap: Snapshot): Partial<Snapshot> {
  const payload: Partial<Snapshot> = {
    ...snap,
    ledger: { ...snap.ledger, records: [] },
  };
  delete payload.deskOf;
  // B5/83: `summaries` is keyed by event id and no component reads it (each
  // event carries its own). It is one string per row on every poll; drop it
  // from the wire, keep it on the server snapshot.
  delete payload.summaries;
  return payload;
}

/**
 * The server-rendered page carries the same snapshot into the RSC payload.
 * Items 65/68: `deskOf` (53% of the body) and the drop-ledger record list are
 * never read by a component, so the first paint shipped 7.4 MB. Same
 * projection as the poll route, with an empty `deskOf` so the type is intact.
 */
export function pagePayload(snap: Snapshot): Snapshot {
  const payload = wirePayload(snap) as Snapshot;
  payload.deskOf = [];
  payload.ledger = { ...snap.ledger, records: [] };
  return payload;
}

/**
 * Item 65: Next compresses HTML but not route-handler JSON, so a 5 MB desk went
 * over the wire raw. Gzip here when the client asks (5.1 MB -> ~0.9 MB). The
 * async zlib call keeps the compression off the event loop.
 */
export async function jsonResponse(request: Request, value: unknown, etag?: string | null): Promise<Response> {
  // Item 69: a poll cycle where nothing changed should cost no body at all.
  // The desk publishes a content revision, so an ETag built from it is stable.
  const tag = etag ? `"${etag}"` : null;
  if (tag && matchesEtag(request.headers.get("if-none-match"), tag)) {
    return new Response(null, { status: 304, headers: { etag: tag, "cache-control": "no-store" } });
  }
  // B5/80: one id per response, echoed from the caller when it sent one, so a
  // log line and the response it describes can be tied together.
  const requestId = (request.headers.get(REQUEST_ID_HEADER) ?? "").trim().slice(0, 64) || randomUUID();
  const json = JSON.stringify(value);
  const acceptsGzip = /\bgzip\b/i.test(request.headers.get("accept-encoding") ?? "");
  if (!acceptsGzip) {
    return new Response(json, {
      headers: { "cache-control": "no-store", "content-type": "application/json", [REQUEST_ID_HEADER]: requestId, ...(tag ? { etag: tag } : {}) },
    });
  }
  const zipped = await gzipAsync(Buffer.from(json, "utf8"));
  return new Response(new Uint8Array(zipped), {
    headers: {
      "cache-control": "no-store",
      "content-type": "application/json",
      "content-encoding": "gzip",
      vary: "accept-encoding",
      [REQUEST_ID_HEADER]: requestId,
      ...(tag ? { etag: tag } : {}),
    },
  });
}
