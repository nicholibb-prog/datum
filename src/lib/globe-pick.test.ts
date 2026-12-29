import { describe, expect, it } from "vitest";

import { TAP_SLOP, isTap, pickPinId } from "@/lib/globe-pick";

describe("pickPinId", () => {
  const mustSee = { a: false, b: true, c: false };

  it("opens the must-see member of a cluster first", () => {
    expect(pickPinId(["a", "b", "c"], mustSee)).toBe("b");
  });

  it("falls back to the first pin when nothing is sealed", () => {
    expect(pickPinId(["a", "c"], mustSee)).toBe("a");
    expect(pickPinId(["a", "c"], {})).toBe("a");
  });

  it("has nothing to open for an empty cluster", () => {
    expect(pickPinId([], mustSee)).toBeUndefined();
  });
});

describe("isTap", () => {
  it("accepts a press that did not move, or moved inside the slop", () => {
    expect(isTap({ x: 10, y: 10 }, { x: 10, y: 10 })).toBe(true);
    expect(isTap({ x: 10, y: 10 }, { x: 12, y: 13 })).toBe(true);
    expect(isTap({ x: 10, y: 10 }, { x: 10 + TAP_SLOP, y: 10 })).toBe(true);
  });

  it("rejects a press that turned the sphere", () => {
    expect(isTap({ x: 10, y: 10 }, { x: 40, y: 10 })).toBe(false);
    expect(isTap({ x: 0, y: 0 }, { x: 0, y: -20 })).toBe(false);
  });

  it("treats a missing pointer record as a tap, never a swallowed click", () => {
    expect(isTap(null, { x: 1, y: 1 })).toBe(true);
    expect(isTap({ x: 1, y: 1 }, undefined)).toBe(true);
  });
});
