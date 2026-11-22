import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { instrumentHook, type HookRequest } from "@/lib/instrumentation-hook";

// jsdom is not installed and node's global Response holds a stream in `.body`,
// so the fake mirrors Next's buffered Response: `body` is the text itself.
function fakeResponse(text: string, status = 200): Response {
  const headers = new Headers({ "x-powered-by": "Next.js" });
  return { status, body: text, headers } as unknown as Response;
}

function request(path: string, accept = "gzip", body = "") {
  const seen: string[] = [];
  const req: HookRequest = {
    method: "GET",
    nextUrl: { pathname: path, search: "" },
    headers: { get: (name) => (name.toLowerCase() === "accept-encoding" ? accept : null) },
    next: async () => {
      seen.push(path);
      return fakeResponse(body);
    },
  };
  return { req, seen };
}

const big = `<!doctype html><html><body>${"datum ".repeat(3000)}</html>`;

describe("instrumentHook", () => {
  it("passes non-page requests straight through without rendering", async () => {
    const { req, seen } = request("/api/events");
    expect(await instrumentHook(req)).toBeNull();
    expect(seen).toHaveLength(0);
  });

  it("gzips a large page for a gzip client and keeps Next's headers", async () => {
    const { req } = request("/", "gzip, deflate", big);
    const response = (await instrumentHook(req)) as Response;
    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(response.headers.get("vary")).toBe("Accept-Encoding");
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("x-powered-by")).toBe("Next.js");
    const bytes = new Uint8Array(await new Response(response.body).arrayBuffer());
    expect(Number(response.headers.get("content-length"))).toBe(bytes.byteLength);
    expect(gunzipSync(bytes).toString("utf8")).toBe(big);
  });

  it("serves plain bytes to a client without gzip", async () => {
    const { req } = request("/", "identity", big);
    const response = (await instrumentHook(req)) as Response;
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(await response.text()).toBe(big);
  });

  it("leaves a small page unencoded", async () => {
    const { req } = request("/", "gzip", "<html>tiny</html>");
    const response = (await instrumentHook(req)) as Response;
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(await response.text()).toBe("<html>tiny</html>");
  });
});
