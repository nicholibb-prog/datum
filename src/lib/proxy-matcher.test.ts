import { describe, expect, it } from "vitest";

import { matcherPattern, PROXY_MATCHER } from "@/lib/proxy-matcher";
import { config } from "@/proxy";

describe("proxy matcher (item 84)", () => {
  it("the matcher Next actually ships is the one this suite reasons about", () => {
    // G6: `proxy.ts` exports the literal Next parses. The tests above exercise
    // `PROXY_MATCHER`, so editing the shipped literal used to pass unnoticed.
    expect(config.matcher).toEqual([PROXY_MATCHER]);
  });

  const match = (path: string): boolean => matcherPattern().test(path);

  it("still guards the page, the API and the unlock route", () => {
    for (const path of ["/", "/api/events", "/api/health", "/api/summarize", "/unlock"]) {
      expect(match(path), path).toBe(true);
    }
  });

  it("skips Next internals and real static files", () => {
    for (const path of [
      "/_next/static/chunks/main.js",
      "/_next/image?url=%2Fa.png&w=64",
      "/favicon.ico",
      "/icon-192.png",
      "/fonts/inter.woff2",
      "/data/snapshot.json",
    ]) {
      expect(match(path), path).toBe(false);
    }
  });

  it("does not mistake a dotted API segment for an asset", () => {
    // A dot only counts when it looks like a file name at the end of the path.
    expect(match("/api/v1.2/events")).toBe(true);
    expect(match("/unlock/")).toBe(true);
  });
});
