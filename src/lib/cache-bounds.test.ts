import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { boundMap, boundRecord } from "@/lib/cache";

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

  it("boundRecord keeps the newest keys and preserves the record shape", () => {
    const record: Record<string, number> = {};
    for (let index = 0; index < 40; index += 1) record[`id${index}`] = index;
    const bounded = boundRecord(record, 12);
    expect(Object.keys(bounded)).toHaveLength(12);
    expect(bounded.id39).toBe(39);
    expect(bounded.id0).toBeUndefined();
  });

  it("never evicts below the live window size", () => {
    const map = new Map<string, number>();
    for (let index = 0; index < 4_500; index += 1) map.set(`r${index}`, index);
    boundMap(map);
    expect(map.size).toBe(4_500);
  });

  it("the cache applies the bound to every growing table", () => {
    const source = readFileSync(new URL("./cache.ts", import.meta.url), "utf8");
    expect(source).toContain("boundMap(marks)");
    expect(source.match(/boundRecord\((annotations|summaries|calls)\)/g)?.length).toBe(5);
  });
});
