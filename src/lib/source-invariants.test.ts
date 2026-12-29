/**
 * T04: structural (source-text) invariants, extracted verbatim from the test
 * files they used to live in so mutation testing can run the behavioural tests
 * against instrumented sources.
 *
 * Stryker rewrites the source under test (adds coverage counters and mutant
 * switches), so any assertion that greps the *text* of a mutated module fails
 * on every mutant regardless of behaviour. Those assertions were moved here,
 * unchanged, and `stryker.conf.json` lists `testFiles` without this file. No
 * assertion was deleted or loosened; `npx vitest run` still runs every one.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { PROXY_MATCHER } from "@/lib/proxy-matcher";

describe("cache side tables are bounded in the source (items 212/156)", () => {
  it("the cache applies the bound to every growing table", () => {
    const source = readFileSync(new URL("./cache.ts", import.meta.url), "utf8");
    expect(source).toContain("boundMap(marks)");
    expect(source.match(/boundRecord\((annotations|summaries|calls)\)/g)?.length).toBe(5);
  });
});

describe("the desk wiring is reachable only through the ensemble path (t2560)", () => {
  it("the desk reaches the cheap pass only with ENSEMBLE_TRIAGE=on", () => {
    const cache = readFileSync(new URL("./cache.ts", import.meta.url), "utf8");
    // Production wiring: cheapPass only behind the flag, and a single
    // `return startOkkinPass(` call site -- inside that Okkin-only branch.
    expect(cache).toMatch(/if \(ensembleTriageOn\(\)\) return cheapPass\(state, items\);/);
    const wiring = cache.split("\n").filter((line) => /(^|[^\w.])startOkkinPass\((?!\s*"datum)/.test(line) && !/\bfunction startOkkinPass/.test(line));
    expect(wiring).toHaveLength(1);
    expect(wiring[0]).toMatch(/return startOkkinPass\(items, undefined, undefined, false\)/);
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
