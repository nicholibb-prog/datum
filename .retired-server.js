#!/usr/bin/env node
// Custom server for the Datum desk (geo-t2390).
//
// Every request goes to the normal Next request handler. The only addition is
// for the desk page ("/"): its HTML is rendered once per poller revision, kept
// as gzipped bytes in memory, and served with a fixed Content-Length. Without
// that, next-server re-renders ~200 KB of inlined snapshot per page view, which
// measured 2-3 s p95 at 200 concurrent readers. Route handlers, static assets,
// the proxy/middleware, and the headers config are untouched.
//
// Loopback only: resolveBindHost ignores BIND_HOST by design.
import { createServer } from "node:http";
import { gzipSync } from "node:zlib";

import next from "next";

import { resolveBindHost } from "./src/lib/bind-host.ts";
import { renderToBuffer } from "./src/lib/page-render.ts";

const dev = process.env.NODE_ENV !== "production";
const host = resolveBindHost(process.env);
const port = Number(process.env.PORT || 43123);
const GZIP_MIN = 8 * 1024;
const RENDER_TIMEOUT_MS = 15_000;
const MAX_ENTRIES = 8;

const cache = new Map();

function wantsGzip(request) {
  return /\bgzip\b/.test(String(request.headers["accept-encoding"] ?? ""));
}

function cachedAnswer(html, gzip) {
  const key = `${gzip ? "gz" : "id"}:${html.byteLength}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const zipped = gzip && html.byteLength >= GZIP_MIN;
  const answer = {
    body: zipped ? gzipSync(html, { level: 6 }) : html,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      Vary: "Accept-Encoding",
      "Cache-Control": "no-cache",
      ...(zipped ? { "Content-Encoding": "gzip" } : {}),
    },
  };
  cache.set(key, answer);
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
  return answer;
}

async function main() {
  const app = next({ dev, hostname: host, port });
  const handle = app.getRequestHandler();
  await app.prepare();
  const server = createServer(async (request, response) => {
    const isPage = (request.method === "GET" || request.method === "HEAD") && request.url === "/";
    try {
      if (!isPage) {
        await handle(request, response);
        return;
      }
      const rendered = await renderToBuffer({ request, handle, host, port, timeoutMs: RENDER_TIMEOUT_MS });
      const html = rendered.bytes;
      const answer = cachedAnswer(html, wantsGzip(request));
      response.writeHead(200, { ...answer.headers, "Content-Length": String(answer.body.byteLength) });
      response.end(request.method === "HEAD" ? undefined : answer.body);
    } catch (error) {
      process.stderr.write(`datum server: ${isPage ? "page render" : "handler"} failed: ${error?.message ?? error}\n`);
      if (!response.headersSent) response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("datum server error");
    }
  });
  server.listen(port, host, () => {
    process.stdout.write(`datum server ready on http://${host}:${port}\n`);
  });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 3000).unref();
    });
  }
}

main().catch((error) => {
  process.stderr.write(`datum server: failed to start: ${error?.stack ?? error}\n`);
  process.exit(1);
});
