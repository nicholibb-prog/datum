import { describe, expect, it } from "vitest";

import { PALETTE, rgba } from "@/lib/palette";

describe("palette (item 117)", () => {
  it("converts the seal to the rgba material string the globe takes", () => {
    expect(rgba(PALETTE.seal, 0.72)).toBe("rgba(143, 45, 50, 0.72)");
    expect(rgba(PALETTE.brass, 0.62)).toBe("rgba(198, 161, 91, 0.62)");
  });

  it("accepts short hex and clamps alpha, refuses anything else", () => {
    expect(rgba("#fff", 1)).toBe("rgba(255, 255, 255, 1)");
    expect(rgba("#000000", 4)).toBe("rgba(0, 0, 0, 1)");
    expect(rgba("#000000", -1)).toBe("rgba(0, 0, 0, 0)");
    expect(() => rgba("paper", 0.5)).toThrow(/not a hex colour/);
  });

  it("keeps the four desk colours distinct", () => {
    expect(new Set([PALETTE.ocean, PALETTE.brass, PALETTE.seal, PALETTE.paper, PALETTE.ink]).size).toBe(5);
  });
});
