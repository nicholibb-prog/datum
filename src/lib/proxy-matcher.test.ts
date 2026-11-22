import { describe, expect, it } from "vitest";

import { matcherPattern, PROXY_MATCHER } from "@/lib/proxy-matcher";

describe("proxy matcher (item 84)", () => {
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

describe("the matcher the framework actually parses (item 84)", () => {
  it("is the literal Next reads, so the tested rule cannot drift", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("src/proxy.ts", "utf8");
    const literal = source.match(/matcher:\s*\["([^"]+)"\]/)?.[1];
    expect(literal).toBeDefined();
    // Next requires a static string; this proves the static string and the
    // tested pattern are the same value.
    expect(literal?.replace(/\\\\/g, "\\")).toBe(PROXY_MATCHER);
  });
});
