import { promisify } from "node:util";
import { gzip } from "node:zlib";

const gzipAsync = promisify(gzip);

/**
 * The desk page inlines its whole first snapshot (about 200 KB of JSON for a
 * live desk). next-server caps a response at ~1 MB of buffered text and, under
 * 200 concurrent readers, spends the load re-serialising and copying it. A
 * static page handed out as one pre-gzipped Buffer removes both costs.
 */
export const MIN_COMPRESS_BYTES = 8 * 1024;

export function shouldCompress(headers: Headers, body: string): boolean {
  if (body.length < MIN_COMPRESS_BYTES) return false;
  if (headers.has("content-encoding")) return false;
  return /\bgzip\b/.test(headers.get("accept-encoding") ?? "");
}

export async function gzipHtml(body: string): Promise<Buffer> {
  return gzipAsync(Buffer.from(body, "utf8"), { level: 6 });
}
