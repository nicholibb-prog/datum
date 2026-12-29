import { describe, expect, it } from "vitest";

import { reasonsFromTitle, sealFacts, titleMatchesMaterial } from "@/lib/must-see";

/**
 * T04 (mutation gap): `must-see.test.ts` proved two rules end to end (fatalities
 * and mass-casualty disaster). The other eleven rules, the `.{0,40}` windows
 * between a subject and its verb, the two-sided `&&` guards, and every branch
 * of `sealFacts` were unasserted, so 39 mutants survived. One title per rule,
 * plus the negative half of each guard, is what a rule change has to break.
 */
describe("each material rule fires on its own vocabulary", () => {
  it("reported_fatalities: count before the verb", () => {
    expect(reasonsFromTitle("Russian bombing kills 26 people in Kyiv")).toContain("reported_fatalities");
    // "dozens"/"hundreds" are counts too.
    expect(reasonsFromTitle("Dozens dead after a landslide in Nepal")).toContain("reported_fatalities");
  });

  it("reported_fatalities: the verb before the count", () => {
    expect(reasonsFromTitle("26 killed in a market bombing")).toContain("reported_fatalities");
    // Adjacent subject and verb: the `.{0,40}` window must not require a gap.
    expect(reasonsFromTitle("Airstrike kills 9")).toContain("reported_fatalities");
  });

  it("direct_strike: each strike word is material on its own", () => {
    // G6: the rule is a module-level regex; the runner scores a change to it
    // Survived without running a test. One title per alternative, so dropping
    // "shelling" from the alternation fails here.
    // STRIKE only makes an item material when two countries are named
    // (`mentionCountries(title).length >= 2`), so each title carries two.
    for (const title of [
      "Airstrike reported on the barracks in Ukraine and Russia",
      "Air strike hits the depot near Poland and Belarus",
      "Missile strike on the port in Yemen and Oman",
      "Drone strike in the north of Sudan and Chad",
      "Shelling resumed across the line in Armenia and Azerbaijan",
    ]) {
      expect(reasonsFromTitle(title), title).toContain("cross_border_strike");
    }
  });

  it("reported_fatalities: a single-digit toll still counts", () => {
    // The rule's quantifier is `\d{1,6}`; widening it to `\d{2,6}` is a
    // module-level edit that used to pass unnoticed.
    expect(reasonsFromTitle("Airstrike kills 3 in the village")).toContain("reported_fatalities");
    expect(reasonsFromTitle("3 killed in a market bombing")).toContain("reported_fatalities");
  });

  it("cross_border_strike: the cross-border phrase alone, with no strike noun", () => {
    expect(reasonsFromTitle("Cross-border raid reported near the frontier")).toContain("cross_border_strike");
  });

  it("cross_border_strike: a strike names two countries, not one", () => {
    // One country is not a cross-border strike; two is. This pins the `>= 2`.
    expect(reasonsFromTitle("Airstrike reported in Ukraine")).not.toContain("cross_border_strike");
    expect(reasonsFromTitle("Airstrike reported in Ukraine and Russia")).toContain("cross_border_strike");
  });

  it("leadership_removed: office before the verb and verb before the office", () => {
    expect(reasonsFromTitle("Prime minister resigns after the vote")).toContain("leadership_removed");
    expect(reasonsFromTitle("Ousted president leaves the capital")).toContain("leadership_removed");
    expect(reasonsFromTitle("A president opens a hospital")).not.toContain("leadership_removed");
  });

  it("coup_or_martial_law", () => {
    expect(reasonsFromTitle("Martial law declared across the region")).toContain("coup_or_martial_law");
    expect(reasonsFromTitle("Military junta seizes power")).toContain("coup_or_martial_law");
    expect(reasonsFromTitle("A coup attempt is reported")).toContain("coup_or_martial_law");
  });

  it("sanctions_package: package nouns and the verb forms", () => {
    expect(reasonsFromTitle("New sanctions package targets banks")).toContain("sanctions_package");
    expect(reasonsFromTitle("Sanctions imposed on two firms by Treasury")).toContain("sanctions_package");
    expect(reasonsFromTitle("OFAC designates a bank under its sanctions programme")).toContain("sanctions_package");
    expect(reasonsFromTitle("An asset freeze is ordered")).toContain("sanctions_package");
  });

  it("territorial_control_claim: adjacent and windowed", () => {
    expect(reasonsFromTitle("Army captures city in the east")).toContain("territorial_control_claim");
    expect(reasonsFromTitle("Forces captured the provincial capital and a district")).toContain(
      "territorial_control_claim",
    );
    expect(reasonsFromTitle("Army captures a shipment of aid")).not.toContain("territorial_control_claim");
  });

  it("nuclear_or_radiological, with the nuclear-option escape hatch", () => {
    expect(reasonsFromTitle("Iran test-fires a nuclear weapon")).toContain("nuclear_or_radiological");
    expect(reasonsFromTitle("Inspectors find highly enriched uranium")).toContain("nuclear_or_radiological");
    // "nuclear option" alone is politics, not a radiological event.
    expect(reasonsFromTitle("Senators weigh the nuclear option")).not.toContain("nuclear_or_radiological");
  });

  it("shipping_chokepoint needs a place and an event", () => {
    expect(reasonsFromTitle("Attack on a tanker in the Strait of Hormuz")).toContain("shipping_chokepoint");
    // A chokepoint named without a disruption is not a chokepoint event.
    expect(reasonsFromTitle("Shipping through the Strait of Hormuz rises")).not.toContain("shipping_chokepoint");
  });

  it("treaty_or_recognition_change: adjacent and windowed", () => {
    expect(reasonsFromTitle("Parliament ratifies treaty")).toContain("treaty_or_recognition_change");
    expect(reasonsFromTitle("The senate ratifies the arms treaty")).toContain("treaty_or_recognition_change");
    expect(reasonsFromTitle("Two states establishes diplomatic relations")).toContain("treaty_or_recognition_change");
    expect(reasonsFromTitle("The minister recognizes the new republic")).toContain("treaty_or_recognition_change");
  });

  it("export_control_rule: the named regime and the chip-and-verb pair", () => {
    expect(reasonsFromTitle("Bureau of Industry and Security adds a rule")).toContain("export_control_rule");
    expect(reasonsFromTitle("New export control rules on chip tools")).toContain("export_control_rule");
    expect(reasonsFromTitle("Nvidia restricts shipments")).toContain("export_control_rule");
    // A chip maker named without a restricting verb is not an export rule.
    expect(reasonsFromTitle("Nvidia reports quarterly earnings")).not.toContain("export_control_rule");
  });

  it("market_wide_halt needs a halt and a market-wide scope", () => {
    expect(reasonsFromTitle("Trading halt ordered on the stock exchange")).toContain("market_wide_halt");
    // A single name halted is not a market-wide halt.
    expect(reasonsFromTitle("Trading halt ordered for one small company")).not.toContain("market_wide_halt");
  });

  it("mass_casualty_disaster needs a hazard and a fatality", () => {
    expect(reasonsFromTitle("Wildfire kills 12 in Greece")).toContain("mass_casualty_disaster");
    // A hazard with no fatality is not a mass-casualty disaster.
    expect(reasonsFromTitle("Wildfire burns scrubland near Athens")).not.toContain("mass_casualty_disaster");
  });

  it("evacuation_or_embassy_order", () => {
    expect(reasonsFromTitle("State Department authorized departure from Sudan")).toContain(
      "evacuation_or_embassy_order",
    );
    expect(reasonsFromTitle("Embassy closed as fighting nears the capital")).toContain(
      "evacuation_or_embassy_order",
    );
  });

  it("a plain title matches no rule and no desk", () => {
    expect(reasonsFromTitle("Markets close mixed after a quiet session")).toEqual([]);
    expect(titleMatchesMaterial("Markets close mixed after a quiet session")).toBe(false);
    expect(titleMatchesMaterial("Flood kills 40 people in Sudan")).toBe(true);
  });
});

describe("sealFacts explains why a row is sealed", () => {
  it("says so when no rule matched", () => {
    expect(sealFacts({ reasons: [], official: true, domainCount: 3, dataset: true, mustSee: true })).toBe(
      "No material rule matched this title.",
    );
  });

  it("names the shortfall when the row is not sealed", () => {
    expect(sealFacts({ reasons: ["reported_fatalities"], official: false, domainCount: 1, dataset: false, mustSee: false })).toBe(
      "Fatalities reported. 1 listed domain. A seal needs an official record, two listed domains, or a dataset alert.",
    );
    expect(sealFacts({ reasons: ["reported_fatalities"], official: false, domainCount: 2, dataset: false, mustSee: false })).toBe(
      "Fatalities reported. 2 listed domains. A seal needs an official record, two listed domains, or a dataset alert.",
    );
  });

  it("names the route that sealed it", () => {
    expect(sealFacts({ reasons: ["reported_fatalities"], official: false, domainCount: 0, dataset: true, mustSee: true })).toBe(
      "Fatalities reported. Dataset alert. Marked must see.",
    );
    expect(sealFacts({ reasons: ["reported_fatalities"], official: true, domainCount: 0, dataset: false, mustSee: true })).toBe(
      "Fatalities reported. Official record. Marked must see.",
    );
    expect(sealFacts({ reasons: ["reported_fatalities"], official: false, domainCount: 2, dataset: false, mustSee: true })).toBe(
      "Fatalities reported. 2 listed domains. Marked must see.",
    );
  });

  it("glosses every reason it is handed, and falls back to the raw key", () => {
    const sealed = sealFacts({ reasons: ["coup_or_martial_law", "made_up_reason"], official: true, domainCount: 0, dataset: false, mustSee: true });
    expect(sealed).toContain("made_up_reason");
    expect(sealed).not.toBe("");
  });
});
