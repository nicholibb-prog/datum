import { describe, expect, it } from "vitest";

import { boundMap } from "@/lib/cache";

describe("per-url side tables are bounded (items 212/156)", () => {
  it("boundMap evicts the oldest keys and stops at the cap", () => {
    const map = new Map<string, number>();
    for (let index = 0; index < 50; index += 1) map.set(`u${index}`, index);
    boundMap(map, 10);
    expect(map.size).toBe(10);
    expect(map.has("u49")).toBe(true);
    expect(map.has("u40")).toBe(true);
    expect(map.has("u39")).toBe(false);
    expect(map.has("u0")).toBe(false);
  });

  it("never evicts below the live window size", () => {
    const map = new Map<string, number>();
    for (let index = 0; index < 4_500; index += 1) map.set(`r${index}`, index);
    boundMap(map);
    expect(map.size).toBe(4_500);
  });
  // T04: the source-text check "the cache applies the bound to every growing
  // table" now lives in source-invariants.test.ts (it greps cache.ts, which
  // mutation testing instruments).
});
