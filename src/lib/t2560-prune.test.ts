import { afterEach, describe, expect, it } from "vitest";

import { pruneRecord, pruneSet } from "@/lib/cache";
import { freshStore } from "@/lib/freshness-store";

/**
 * B8/156/157/161: the per-url tables kept every row the process had ever
 * seen (the 25k cap is far above the ~4-5k live desk). The prune keeps the
 * rows the desk still holds and drops the rest; a kept row's answer survives.
 */
describe("B8 side-table prune", () => {
  afterEach(() => freshStore().aliases?.clear());

  it("drops only ids the desk no longer holds", () => {
    const annotations = { a: 1, b: 2, c: 3 };
    const keep = new Set(["a", "https://e.org/c"]);
    // b is keyed by its id and is gone; a and the url of c stay.
    expect(pruneRecord(annotations, keep)).toBe(2);
    expect(annotations).toEqual({ a: 1 });
    expect(pruneRecord(annotations, keep)).toBe(0);
  });

  it("prunes a Set in place", () => {
    const seen = new Set(["x", "y", "z"]);
    expect(pruneSet(seen, new Set(["y"]))).toBe(2);
    expect([...seen]).toEqual(["y"]);
  });

  it("does not touch a row that is still on the desk even if it has no answer yet", () => {
    const summaries: Record<string, string> = { waitingRow: "" };
    expect(pruneRecord(summaries, new Set(["waitingRow"]))).toBe(0);
    expect("waitingRow" in summaries).toBe(true);
  });
});
