import { describe, expect, it } from "vitest";

import { reasonsFromTitle, sealFacts } from "@/lib/must-see";
import { assemble, buildDesk } from "@/lib/assemble";
import { eventId } from "@/lib/drop-log";
import { canonicalUrl } from "@/lib/url";
import type { Classification, RawItem } from "@/lib/types";

const NOW = Date.parse("2026-11-02T22:00:00.000Z");

function item(overrides: Partial<RawItem> & Pick<RawItem, "title" | "url">): RawItem {
  return {
    seenAt: "2026-11-02T21:00:00.000Z",
    outlet: "BBC News",
    outletCountry: "GBR",
    outletClass: "broadcaster",
    language: "en",
    layer: "political",
    locationName: null,
    lat: null,
    lon: null,
    countryIso3: null,
    datasetAlert: false,
    ...overrides,
  };
}

describe("material rules", () => {
  it("flags a fatality title and seals it only when two listed outlets carry it", async () => {
    const title = "Russian bombing kills 26 people at Ukraine aid centre, Kyiv says";
    expect(reasonsFromTitle(title)).toContain("reported_fatalities");
    const alone = await assemble([item({ title, url: "https://www.bbc.co.uk/news/articles/one" })], [], NOW);
    expect(alone[0]?.mustSee).toBe(false);
    const paired = await assemble(
      [
        item({ title, url: "https://www.bbc.co.uk/news/articles/one" }),
        item({
          title,
          url: "https://www.theguardian.com/world/2026/nov/02/aid-centre",
          outlet: "The Guardian",
          outletClass: "local_press",
        }),
      ],
      [],
      NOW,
    );
    expect(paired).toHaveLength(1);
    expect(paired[0]?.mustSee).toBe(true);
    expect(paired[0]?.mustSeeReasons).toContain("reported_fatalities");
    expect(paired[0]?.corroboration).toBe("multi");
  });

  it("seals a mass-casualty hazard the way it seals a mass-casualty quake", async () => {
    const title = "Flood kills 40 people in Sudan as the army rescues residents";
    expect(reasonsFromTitle(title)).toContain("mass_casualty_disaster");
    const alone = await assemble([item({ title, url: "https://www.bbc.co.uk/news/articles/flood-one" })], [], NOW);
    expect(alone[0]?.mustSee).toBe(false);
    const paired = await assemble(
      [
        item({ title, url: "https://www.bbc.co.uk/news/articles/flood-one" }),
        item({
          title,
          url: "https://www.theguardian.com/world/2026/nov/02/flood",
          outlet: "The Guardian",
          outletClass: "local_press",
        }),
      ],
      [],
      NOW,
    );
    expect(paired).toHaveLength(1);
    expect(paired[0]?.mustSeeReasons).toContain("mass_casualty_disaster");
    expect(paired[0]?.mustSee).toBe(true);
  });

  it("keeps an OFAC notice from an official source on the rail, sealed only with a desk or a place", async () => {
    const events = await assemble(
      [
        item({
          title: "Notice of OFAC Sanctions Action",
          url: "https://www.federalregister.gov/documents/2026/11/02/2026-00001/notice",
          outlet: "Federal Register",
          outletClass: "official",
          outletCountry: "USA",
        }),
      ],
      [],
      NOW,
    );
    // Must-see needs a country or a desk, so the official lane
    // keeps the row but does not seal it; the reason is still recorded.
    expect(events[0]?.mustSee).toBe(false);
    expect(events[0]?.mustSeeReasons).toContain("sanctions_package");
    expect(events[0]?.countryIso3).toBeNull();
    expect(events[0]?.officialAnchor).toBe(true);
  });

  it("never lets a triage verdict create a seal on its own", async () => {
    const title = "Russian bombing kills 26 people at Ukraine aid centre, Kyiv says";
    const triage = {
      geo: "yes" as const,
      category: "conflict",
      countries: ["UKR"],
      summary: "Triage says this is geopolitical.",
      classified: true,
    };
    const withVerdict = (raw: RawItem) =>
      buildDesk([raw], [], NOW, undefined, undefined, new Map<string, Classification>([[eventId(canonicalUrl(raw.url) ?? raw.url), "okkin"]]));

    // Material rule + a model "yes", but no official source, no second listed
    // domain and no dataset alert: SPEC.md:26-35 says no seal. The verdict is
    // an overlay (classification/geo), not a gate.
    const verdictOnly = await withVerdict(
      item({ title, url: "https://www.bbc.co.uk/news/articles/triage-seal", triage }),
    );
    expect(verdictOnly.rail).toHaveLength(1);
    expect(verdictOnly.rail[0]?.classification).toBe("okkin");
    expect(verdictOnly.rail[0]?.geo).toBe("yes");
    expect(verdictOnly.rail[0]?.mustSee).toBe(false);

    // The same row carried by an official source does seal, so the gate still
    // works; only the verdict-only bypass is gone.
    const official = await withVerdict(
      item({
        title,
        url: "https://www.federalregister.gov/documents/2026/11/02/triage-seal",
        outlet: "Federal Register",
        outletClass: "official",
        outletCountry: "USA",
        triage,
      }),
    );
    expect(official.rail[0]?.mustSee).toBe(true);
  });

  it("keeps a single-source fatality and drops soft news", async () => {
    const gaza = await assemble(
      [item({ title: "Four killed in Gaza after an embankment collapsed onto tents", url: "https://www.bbc.co.uk/news/articles/gaza-toll" })],
      [],
      NOW,
    );
    expect(gaza).toHaveLength(1);
    expect(gaza[0]?.mustSee).toBe(false);
    expect(gaza[0]?.mentionedIso3).toContain("PSE");
    expect(gaza[0]?.themes).toContain("levant_iran");
    const soft = await assemble(
      [item({ title: "Cruise ship pianist rescued from the Pacific", url: "https://www.bbc.co.uk/news/articles/pianist" })],
      [],
      NOW,
    );
    expect(soft).toHaveLength(0);
  });

  it("seals Turkey, Kushner, and Taiwan only when two listed outlets carry the desk", async () => {
    const titles = [
      ["Turkey and NATO hold Black Sea military talks", "turkey_nato_black_sea"],
      ["Jared Kushner envoy discusses the Abraham Accords", "kushner_public"],
      ["Taiwan Strait PLA drills near Taipei", "taiwan_strait"],
    ] as const;
    for (const [title, desk] of titles) {
      const alone = await assemble([item({ title, url: "https://www.bbc.co.uk/news/articles/desk-one" })], [], NOW);
      expect(alone[0]?.themes).toContain(desk);
      expect(alone[0]?.mustSee).toBe(false);
      const paired = await assemble(
        [
          item({ title, url: "https://www.bbc.co.uk/news/articles/desk-one" }),
          item({
            title,
            url: "https://www.theguardian.com/world/desk-two",
            outlet: "The Guardian",
            outletClass: "local_press",
          }),
        ],
        [],
        NOW,
      );
      expect(paired[0]?.mustSee).toBe(true);
      expect(paired[0]?.mustSeeReasons).toContain("named_desk");
    }
  });

  it("does not treat a nuclear-family phrase as a nuclear event", async () => {
    expect(reasonsFromTitle("The nuclear family remains a polling topic")).not.toContain("nuclear_or_radiological");
    const events = await assemble(
      [
        item({
          title: "Bureau of Industry and Security issues an export control rule for NVIDIA chips",
          url: "https://www.federalregister.gov/documents/2026/11/02/2026-00002/chips",
          outlet: "Federal Register",
          outletClass: "official",
          outletCountry: "USA",
        }),
      ],
      [],
      NOW,
    );
    expect(events[0]?.mustSeeReasons).toContain("export_control_rule");
    expect(events[0]?.themes).toContain("semiconductors");
  });

  it("names each material rule from a title that states it", () => {
    const cases: [string, string][] = [
      ["Airstrike kills 12 people in Kharkiv", "reported_fatalities"],
      ["A cross-border strike hit the town after midnight", "cross_border_strike"],
      ["The president resigns after the vote", "leadership_removed"],
      ["The army declares martial law in the capital", "coup_or_martial_law"],
      ["OFAC sanctions a shipping company", "sanctions_package"],
      ["Forces captured the city after a week of fighting", "territorial_control_claim"],
      ["IAEA reports uranium enrichment beyond the agreed limit", "nuclear_or_radiological"],
      ["An attack halted traffic in the Strait of Hormuz", "shipping_chokepoint"],
      ["The government withdraws from the treaty this week", "treaty_or_recognition_change"],
      ["Bureau of Industry and Security issues an export control rule", "export_control_rule"],
      ["The stock exchange suspends trading in a market-wide halt", "market_wide_halt"],
      ["Earthquake kills 40 people along the coast", "mass_casualty_disaster"],
      ["Flood kills 40 people in Bangladesh", "mass_casualty_disaster"],
      ["Wildfire kills 12 people in Greece", "mass_casualty_disaster"],
      ["Volcano kills 3 and buries a village in Indonesia", "mass_casualty_disaster"],
      ["The embassy ordered departure for non-essential staff", "evacuation_or_embassy_order"],
    ];
    for (const [title, reason] of cases) {
      expect(reasonsFromTitle(title), title).toContain(reason);
    }
    expect(reasonsFromTitle("Cruise ship pianist rescued from the Pacific")).toEqual([]);
  });

  it("states the seal gate without a verdict on the claim", async () => {
    expect(
      sealFacts({ reasons: ["reported_fatalities"], official: false, domainCount: 1, dataset: false, mustSee: false }),
    ).toBe("Fatalities reported. 1 listed domain. A seal needs an official record, two listed domains, or a dataset alert.");
    expect(
      sealFacts({ reasons: ["sanctions_package"], official: true, domainCount: 1, dataset: false, mustSee: true }),
    ).toBe("Sanctions notice. Official record. Marked must see.");
    expect(sealFacts({ reasons: [], official: false, domainCount: 0, dataset: false, mustSee: false })).toBe(
      "No material rule matched this title.",
    );
  });
});
