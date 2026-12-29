/**
 * Structural checks: they read the text of a source file because the promise is
 * about the code, not about one result.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { PROXY_MATCHER } from "@/lib/proxy-matcher";

describe("cache side tables are bounded in the source (items 212/156)", () => {
  it("the cache applies the bound to every growing table", () => {
    const source = readFileSync(new URL("./cache.ts", import.meta.url), "utf8");
    expect(source).toContain("boundMap(marks)");
    expect(source.match(/boundRecord\((annotations|summaries)\)/g)?.length).toBe(2);
  });
});

describe("the CSP policy is the one the proxy sends (item 172)", () => {
  it("is the policy the request proxy sends", () => {
    const proxy = readFileSync(new URL("../proxy.ts", import.meta.url), "utf8");
    expect(proxy).toContain("buildCsp");
    expect(proxy).toContain('response.headers.set("content-security-policy", policy)');
  });
});

describe("GDELT tone and Goldstein fields are not inputs (SPEC.md:18,26)", () => {
  it("never reads NumSources, AvgTone, or GoldsteinScale on the rail or seal path", () => {
    const assemble = readFileSync(new URL("./assemble.ts", import.meta.url), "utf8");
    const mustSee = readFileSync(new URL("./must-see.ts", import.meta.url), "utf8");
    for (const source of [assemble, mustSee]) {
      expect(source).not.toMatch(/\bnumSources\b/i);
      expect(source).not.toMatch(/\bavgTone\b/i);
      expect(source).not.toMatch(/\bgoldsteinScale\b/i);
    }
  });
});

describe("the matcher the framework actually parses (item 84)", () => {
  it("is the literal Next reads, so the tested rule cannot drift", () => {
    const source = readFileSync("src/proxy.ts", "utf8");
    const literal = source.match(/matcher:\s*\["([^"]+)"\]/)?.[1];
    expect(literal).toBeDefined();
    // Next requires a static string; this proves the static string and the
    // tested pattern are the same value.
    expect(literal?.replace(/\\\\/g, "\\")).toBe(PROXY_MATCHER);
  });
});
