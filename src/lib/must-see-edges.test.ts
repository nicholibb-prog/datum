import { describe, expect, it } from "vitest";

import { reasonsFromTitle, sealFacts, titleMatchesMaterial } from "@/lib/must-see";

/**
 * T04 (mutation gap): three expressions survived `must-see-rules.test.ts` and
 * `must-see.test.ts` together — the nuclear-option escape hatch when a real
 * nuclear noun is also present, the desk-only half of `titleMatchesMaterial`,
 * and the separator `sealFacts` joins two glosses with.
 */
describe("the escape hatch does not swallow a real nuclear noun", () => {
  it("still fires when 'nuclear option' sits next to 'warhead'", () => {
    const title = "Lawmakers weigh the nuclear option as warhead funding stalls";
    expect(reasonsFromTitle(title)).toContain("nuclear_or_radiological");
  });

  it("does not fire on the political phrase alone", () => {
    expect(reasonsFromTitle("Senators weigh the nuclear option")).not.toContain("nuclear_or_radiological");
  });
});

describe("a desk match is material even with no rule", () => {
  it("matches on the desk alone", () => {
    const title = "Jared Kushner, envoy, discusses the Abraham Accords";
    expect(reasonsFromTitle(title)).toEqual([]);
    expect(titleMatchesMaterial(title)).toBe(true);
  });
});

describe("sealFacts joins every gloss", () => {
  it("glosses two reasons in order with a period between them", () => {
    const sealed = sealFacts({
      reasons: ["reported_fatalities", "coup_or_martial_law"],
      official: true,
      domainCount: 0,
      dataset: false,
      mustSee: true,
    });
    expect(sealed).toBe("Fatalities reported. Coup or martial law. Official record. Marked must see.");
  });
});
