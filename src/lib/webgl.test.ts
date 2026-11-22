import { describe, expect, it } from "vitest";

// Tests run in node: document is absent, which is exactly the server case.

import { parseWebglProbe, probeWebgl, resetWebglProbe } from "@/lib/webgl";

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
});
