import { describe, expect, it } from "vitest";

import { MIN_COMPRESS_BYTES, gzipHtml, shouldCompress } from "@/lib/html-compress";

const big = "x".repeat(MIN_COMPRESS_BYTES + 1);

describe("shouldCompress", () => {
  it("compresses a large body when the client accepts gzip", () => {
    expect(shouldCompress(new Headers({ "accept-encoding": "br, gzip, deflate" }), big)).toBe(true);
  });

  it("leaves small bodies and clients without gzip alone", () => {
    expect(shouldCompress(new Headers({ "accept-encoding": "gzip" }), "small")).toBe(false);
    expect(shouldCompress(new Headers({}), big)).toBe(false);
    expect(shouldCompress(new Headers({ "accept-encoding": "br" }), big)).toBe(false);
  });

  it("never double-encodes an already encoded response", () => {
    expect(shouldCompress(new Headers({ "accept-encoding": "gzip", "content-encoding": "br" }), big)).toBe(false);
  });
});

describe("gzipHtml", () => {
  it("round-trips through gunzip", async () => {
    const { gunzipSync } = await import("node:zlib");
    const body = `<html>${"datum ".repeat(4000)}</html>`;
    const out = await gzipHtml(body);
    expect(Buffer.isBuffer(out)).toBe(true);
    expect(out.length).toBeLessThan(body.length / 4);
    expect(gunzipSync(out).toString("utf8")).toBe(body);
  });
});
