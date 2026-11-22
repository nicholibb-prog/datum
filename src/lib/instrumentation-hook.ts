import { shouldCompress, gzipHtml } from "@/lib/html-compress";

/** The small slice of NextRequest this hook reads. Kept structural on purpose. */
export interface HookRequest {
  method?: string;
  nextUrl: { pathname: string; search: string };
  headers: { get(name: string): string | null };
  next(): Promise<Response>;
}

function isPageRequest(request: HookRequest): boolean {
  return (request.method === "GET" || request.method === "HEAD") && request.nextUrl.pathname === "/" && !request.nextUrl.search;
}

function asBytes(value: Uint8Array): BodyInit {
  return new Uint8Array(value) as unknown as BodyInit;
}

/** Body text of the buffered Next response, or null when it streamed. */
function pageText(body: unknown): string | null {
  return typeof body === "string" ? body : null;
}

/** Accept-Encoding as a Headers object, because shouldCompress reads headers. */
function acceptsOf(request: HookRequest): Headers {
  const accepts = new Headers();
  const encoding = request.headers.get("accept-encoding");
  if (encoding) accepts.set("accept-encoding", encoding);
  return accepts;
}

function pageHeaders(source: Headers, length: number, zipped: boolean): Headers {
  const headers = new Headers(source);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("vary", "Accept-Encoding");
  headers.set("content-length", String(length));
  if (zipped) headers.set("content-encoding", "gzip");
  return headers;
}

/**
 * Started by next-server for every request before app code runs. The desk page
 * inlines its first snapshot (~200 KB), and a live desk re-renders it on every
 * poll. One gzip per page and a pre-set Content-Length keeps a "/" storm cheap:
 * the loop only copies bytes it already has. Every other response passes
 * through untouched.
 */
export async function instrumentHook(request: HookRequest): Promise<Response | null> {
  if (!isPageRequest(request)) return null;
  const __next = await request.next();
  const next = __next;
  const text = pageText(next.body as unknown);
  if (!text) return next;
  const zipped = shouldCompress(acceptsOf(request), text) ? await gzipHtml(text) : null;
  const bytes = zipped ? new Uint8Array(zipped) : null;
  const length = bytes ? bytes.byteLength : new TextEncoder().encode(text).byteLength;
  const headers = pageHeaders(next.headers, length, bytes != null);
  return new Response(bytes ? asBytes(bytes) : text, { status: next.status, headers });
}
