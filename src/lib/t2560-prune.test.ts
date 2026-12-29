import { afterEach, describe, expect, it } from "vitest";

import { pruneSet } from "@/lib/cache";
import { freshStore } from "@/lib/freshness-store";

/**
 * B8/156/157/161: the per-url tables kept every row the process had ever
 * seen (the 25k cap is far above the ~4-5k live desk). The prune keeps the
 * rows the desk still holds and drops the rest; a kept row's answer survives.
 */
describe("B8 side-table prune", () => {
  afterEach(() => freshStore().aliases?.clear());

  it("prunes a Set in place", () => {
    const seen = new Set(["x", "y", "z"]);
    expect(pruneSet(seen, new Set(["y"]))).toBe(2);
    expect([...seen]).toEqual(["y"]);
  });
});
