import { ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";

import { renderToBuffer, sinkSocket } from "@/lib/page-render";

/** A handler that behaves like next-server: headers, then chunks, then end. */
async function fakeHandle(_request: unknown, response: ServerResponse): Promise<void> {
  response.statusCode = 200;
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.write("<html>");
  response.write(Buffer.from("datum"));
  response.end("</html>");
}

describe("sinkSocket", () => {
  it("accepts writes and ends like a socket without a peer", () => {
    const socket = sinkSocket("127.0.0.1", 43123);
    expect(socket.address()).toEqual({ address: "127.0.0.1", family: "IPv4", port: 43123 });
    expect(socket.write("x")).toBe(true);
    expect(() => socket.end()).not.toThrow();
  });
});

describe("renderToBuffer", () => {
  it("captures the rendered bytes and status", async () => {
    const page = await renderToBuffer({ request: { method: "GET", url: "/" }, handle: fakeHandle, host: "127.0.0.1", port: 43123 });
    expect(page.status).toBe(200);
    expect(page.bytes.toString("utf8")).toBe("<html>datum</html>");
  });

  it("rejects when the handler throws", async () => {
    await expect(
      renderToBuffer({
        request: {},
        handle: async () => Promise.reject(new Error("boom")),
        host: "127.0.0.1",
        port: 43123,
      }),
    ).rejects.toThrow("boom");
  });

  it("rejects when the render never finishes", async () => {
    await expect(
      renderToBuffer({ request: {}, handle: async () => undefined, host: "127.0.0.1", port: 43123, timeoutMs: 20 }),
    ).rejects.toThrow("render timeout");
  });
});
