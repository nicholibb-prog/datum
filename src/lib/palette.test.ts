import { readFileSync } from "node:fs";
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

/**
 * W13: the primitive surfaces are painted from globals.css, so the contrast
 * checks run against the real token values, not a copy of them.
 */
type Rgb = [number, number, number];
type Rgba = [number, number, number, number];

const CSS = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

/** The `.dark` block comes last, and the app hard-codes `class="dark"`. */
function token(name: string): Rgba {
  const matches = [...CSS.matchAll(new RegExp(`--${name}:\\s*([^;]+);`, "g"))];
  const value = matches.at(-1)?.[1]?.trim();
  if (!value) throw new Error(`no --${name} in globals.css`);
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d).join("") : hex[1];
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16));
    return [r, g, b, 1];
  }
  const rgb = value.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
  if (!rgb) throw new Error(`cannot read --${name}: ${value}`);
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])];
}

function over(fg: Rgba, bg: Rgb): Rgb {
  return [0, 1, 2].map((i) => Math.round(fg[i] * fg[3] + bg[i] * (1 - fg[3]))) as Rgb;
}

function luminance([r, g, b]: Rgb): number {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * G14: `.glass` is translucent, so its text contrast depends on the pixels
 * behind it, not on `--foreground` alone. Read the real rule and composite it
 * the way the browser does: paper tint first, then the ink base over the blur.
 */
const GLASS_RULE = CSS.match(/^\.glass \{([\s\S]*?)^\}/m)?.[1] ?? "";

function rgbaIn(rule: string, [r, g, b]: [number, number, number]): Rgba {
  const match = rule.match(new RegExp(`rgba\\(\\s*${r}\\s*,\\s*${g}\\s*,\\s*${b}\\s*,\\s*([\\d.]+)\\s*\\)`));
  if (!match) throw new Error(`no rgba(${r}, ${g}, ${b}, …) in the .glass rule`);
  return [r, g, b, Number(match[1])];
}

const glassInk = rgbaIn(GLASS_RULE, [20, 17, 14]);
const glassTint = rgbaIn(GLASS_RULE, [244, 239, 230]);

function glassOver(backdrop: Rgb): Rgb {
  return over(glassInk, over(glassTint, backdrop));
}

describe("ui token contrast (W13)", () => {
  const page: Rgb = over(token("background"), [255, 255, 255]);
  // The rail glass is the surface the primitives sit on: 8% paper tint with
  // the 72% ink base over the page ground.
  const glass: Rgb = glassOver(page);

  it("keeps the input edge and the separator at 3:1 or better", () => {
    // These were 28% and 22% white: 2.32:1 and 1.57:1 on the page, worse on glass.
    for (const name of ["input", "border"]) {
      expect(contrast(over(token(name), page), page), name).toBeGreaterThanOrEqual(3);
      expect(contrast(over(token(name), glass), glass), name).toBeGreaterThanOrEqual(3);
    }
  });

  it("keeps the focus ring at 4.5:1 on the page and on the glass rail", () => {
    // The primitives used ring/50, which measured 2.80:1 and 2.33:1.
    const ring = over(token("ring"), page);
    expect(contrast(ring, page)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(ring, glass)).toBeGreaterThanOrEqual(4.5);
    const half = over([...token("ring").slice(0, 3), 0.5] as Rgba, glass);
    expect(contrast(half, glass)).toBeLessThan(3);
  });

  it("keeps the seal readable: paper on the destructive fill is AA body text", () => {
    expect(contrast(over(token("foreground"), page), over(token("destructive"), page))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("glass ink base (G14)", () => {
  // #caa766 is the brightest brass-lit globe pixel measured in R02 §14.1; the
  // headless harness pins the canvas to it so the translucent composite can be
  // measured. Paper text on the old 8%-only glass was 1.99:1 (computed) there.
  const brass: Rgb = [202, 167, 102];

  it("keeps the paper tint and adds an ink base of at least 72%", () => {
    expect(glassInk.slice(0, 3)).toEqual([20, 17, 14]);
    expect(glassInk[3]).toBeGreaterThanOrEqual(0.72);
    expect(glassTint.slice(0, 3)).toEqual([244, 239, 230]);
    expect(glassTint[3]).toBeCloseTo(0.08, 5);
    // The blur and the tint are what keep it glass rather than a flat panel.
    expect(GLASS_RULE).toContain("backdrop-filter: blur(16px) saturate(1.4)");
  });

  it("puts paper, muted meta and the focus ring at AA on the brass-lit canvas", () => {
    const onBrass = glassOver(brass);
    expect(contrast(over(token("foreground"), onBrass), onBrass)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(over(token("muted-foreground"), onBrass), onBrass)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(over(token("ring"), onBrass), onBrass)).toBeGreaterThanOrEqual(3);
  });

  it("would catch a revert: the old 8%-only composite fails AA", () => {
    const old = over(glassTint, brass);
    expect(contrast(over(token("foreground"), old), old)).toBeLessThan(4.5);
  });
});

describe("globe Reset view hit area (W13b)", () => {
  const source = readFileSync(new URL("../components/globe-view.tsx", import.meta.url), "utf8");
  const rule = CSS.match(/\.globe-reset::after\s*\{([^}]*)\}/)?.[1] ?? "";

  it("marks the Reset view button so the hit-area rule can reach it", () => {
    // It is a bare <button> inside .globe-actions, not the Button primitive, so
    // the W13 pointer-coarse floor on [data-slot="button"] never applied to it.
    expect(source).toMatch(/className="globe-reset"[\s\S]{0,200}?Reset view/);
  });

  it("gives it a 44x44 hit area at every width without growing the pill", () => {
    // The pill painted 80x36 at 360/768/1440. The overlay is centred on it and
    // takes the larger of the pill's box and 2.75rem (44px) on each axis.
    expect(rule).toContain("position: absolute");
    expect(rule).toContain("width: max(100%, 2.75rem)");
    expect(rule).toContain("height: max(100%, 2.75rem)");
    expect(rule).toContain("translate(-50%, -50%)");
    // Visual weight is unchanged: the painted pill keeps its 2.25rem height.
    expect(CSS).toMatch(/\.globe-actions button \{[^}]*min-height: 2\.25rem/);
  });
});

describe("reduced motion covers the primitives (W13)", () => {
  const block = CSS.slice(CSS.indexOf("@media (prefers-reduced-motion: reduce)"));

  it("stops the primitive transitions, the press nudge and the tooltip animation", () => {
    for (const slot of ["button", "input", "badge", "scroll-area-viewport", "tooltip-content"]) {
      expect(block).toContain(`[data-slot="${slot}"]`);
    }
    expect(block).toContain("transition: none");
    expect(block).toContain("animation: none");
    expect(block).toContain('[data-slot="button"]:active { transform: none; }');
  });

  it("turns off the smooth desk-chip scroll after the rule that turns it on", () => {
    const smooth = CSS.indexOf("scroll-behavior: smooth");
    const calm = CSS.lastIndexOf("scroll-behavior: auto");
    expect(smooth).toBeGreaterThan(-1);
    expect(calm).toBeGreaterThan(smooth);
  });
});
