import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Tests run in node: document is absent, which is exactly the server case.

import { applyPixelRatio, parseWebglProbe, pixelRatioFor, probeWebgl, resetWebglProbe } from "@/lib/webgl";

/** The smallest canvas the probe touches: two context lookups and a release. */
function fakeCanvas(contexts: Record<string, unknown>): HTMLCanvasElement {
  return {
    getContext: (type: string) => contexts[type] ?? null,
  } as unknown as HTMLCanvasElement;
}

describe("webgl probe", () => {
  it("prefers webgl2, then webgl1, then none", () => {
    expect(parseWebglProbe(true, true)).toBe("webgl2");
    expect(parseWebglProbe(false, true)).toBe("webgl");
    expect(parseWebglProbe(false, false)).toBe("none");
  });

  it("reports unknown off the browser so the server never guesses", () => {
    resetWebglProbe();
    expect(probeWebgl()).toBe("unknown");
  });

  it("keeps 'none' (a machine with no context) apart from 'blocked' (the browser refused one)", () => {
    resetWebglProbe();
    expect(probeWebgl(() => fakeCanvas({}))).toBe("none");
    resetWebglProbe();
    expect(probeWebgl(() => fakeCanvas({ webgl2: {} }))).toBe("webgl2");
    resetWebglProbe();
    expect(
      probeWebgl(() => {
        throw new Error("The GPU process is gone");
      }),
    ).toBe("blocked");
    resetWebglProbe();
  });

  it("does not cache a refused context, so the panel can try again", () => {
    resetWebglProbe();
    expect(
      probeWebgl(() => {
        throw new Error("too many live contexts");
      }),
    ).toBe("blocked");
    // A second probe must reach the browser instead of replaying the failure.
    expect(probeWebgl(() => fakeCanvas({ webgl: {} }))).toBe("webgl");
    resetWebglProbe();
  });
});

describe("device pixel ratio (three-render-objects sets it once)", () => {
  it("clamps to the upstream 1..2 range and refuses nonsense", () => {
    expect(pixelRatioFor(2)).toBe(2);
    expect(pixelRatioFor(3)).toBe(2);
    expect(pixelRatioFor(1.5)).toBe(1.5);
    expect(pixelRatioFor(0.5)).toBe(1);
    expect(pixelRatioFor(0)).toBe(1);
    expect(pixelRatioFor(Number.NaN)).toBe(1);
  });

  it("pushes the ratio into the renderer and reports what it applied", () => {
    const seen: number[] = [];
    const renderer = { setPixelRatio: (ratio: number) => seen.push(ratio) };
    expect(applyPixelRatio(renderer, 3)).toBe(2);
    expect(seen).toEqual([2]);
    // Before the globe chunk has mounted there is no renderer; that is not a throw.
    expect(applyPixelRatio(null, 2)).toBe(2);
    expect(applyPixelRatio(undefined, 2)).toBe(2);
  });
});

describe("globe panel contract (SPEC.md)", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

  it("never puts backdrop-filter on an ancestor of the WebGL canvas", () => {
    const css = read("../app/globals.css");
    // Every rule block that sets backdrop-filter, with the selector list above it.
    const offenders: string[] = [];
    for (const block of css.split("}")) {
      if (!block.includes("backdrop-filter")) continue;
      const selector = block.slice(0, block.indexOf("{")).trim();
      if (/\.(stage|stage-wrap|globe-slot|globe-inner)\b/.test(selector)) offenders.push(selector);
    }
    expect(offenders).toEqual([]);
    // The rule is only worth anything if the glass actually exists somewhere.
    expect(css).toContain("backdrop-filter");
  });

  it("keeps the no-WebGL country buttons reachable: role=group, never role=img", () => {
    const view = read("../components/globe-view.tsx");
    expect(view).toContain('className="globe-slot globe-fallback" role="group"');
    expect(view).not.toMatch(/globe-fallback" role="img"/);
  });
});
