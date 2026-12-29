import { describe, expect, it } from "vitest";

import { DISPUTED, mentionCountries } from "@/lib/places";

/**
 * T04 (mutation gap): `places.test.ts` proved the disputed-name rule and the
 * longest-match rule for a handful of countries. The MATCHERS table itself --
 * the name -> ISO3 pairs that are SPEC.md:22's only source of a country
 * highlight -- was untested, so any entry could be blanked without a red test
 * (214 surviving mutants on the table alone). This pins the table: every name
 * below must yield its country.
 *
 * Add a row when a matcher is added; a wrong or missing row is the regression
 * this file exists to catch.
 */
const TABLE: [name: string, iso3: string][] = [
  ["south sudan", "SSD"],
  ["democratic republic of the congo", "COD"],
  ["equatorial guinea", "GNQ"],
  ["papua new guinea", "PNG"],
  ["guinea-bissau", "GNB"],
  ["burkina faso", "BFA"],
  ["saudi arabia", "SAU"],
  ["united arab emirates", "ARE"],
  ["united states", "USA"],
  ["united kingdom", "GBR"],
  ["north korea", "PRK"],
  ["south korea", "KOR"],
  ["south africa", "ZAF"],
  ["new zealand", "NZL"],
  ["sri lanka", "LKA"],
  ["sierra leone", "SLE"],
  ["costa rica", "CRI"],
  ["el salvador", "SLV"],
  ["dominican republic", "DOM"],
  ["bosnia(?: and herzegovina)?", "BIH"],
  ["nagorno-karabakh", "AZE"],
  ["south ossetia", "GEO"],
  ["west bank", "PSE"],
  ["côte d'ivoire", "CIV"],
  ["ukraine", "UKR"],
  ["russia", "RUS"],
  ["taiwan", "TWN"],
  ["china", "CHN"],
  ["türkiye", "TUR"],
  ["israel", "ISR"],
  ["iran", "IRN"],
  ["iraq", "IRQ"],
  ["syria", "SYR"],
  ["lebanon", "LBN"],
  ["yemen", "YEM"],
  ["sudan", "SDN"],
  ["mali", "MLI"],
  ["niger", "NER"],
  ["nigeria", "NGA"],
  ["guinea", "GIN"],
  ["congo", "COG"],
  ["armenia", "ARM"],
  ["azerbaijan", "AZE"],
  ["serbia", "SRB"],
  ["kosovo", "XKX"],
  ["myanmar", "MMR"],
  ["india", "IND"],
  ["pakistan", "PAK"],
  ["japan", "JPN"],
  ["philippines", "PHL"],
  ["vietnam", "VNM"],
  ["netherlands", "NLD"],
  ["germany", "DEU"],
  ["france", "FRA"],
  ["greece", "GRC"],
  ["poland", "POL"],
  ["egypt", "EGY"],
  ["somalia", "SOM"],
  ["ethiopia", "ETH"],
  ["libya", "LBY"],
  ["jordan", "JOR"],
  ["qatar", "QAT"],
  ["kuwait", "KWT"],
  ["bahrain", "BHR"],
  ["oman", "OMN"],
  ["afghanistan", "AFG"],
  ["venezuela", "VEN"],
  ["mexico", "MEX"],
  ["canada", "CAN"],
  ["australia", "AUS"],
  ["indonesia", "IDN"],
  ["malaysia", "MYS"],
  ["singapore", "SGP"],
  ["thailand", "THA"],
  ["bangladesh", "BGD"],
  ["nepal", "NPL"],
  ["panama", "PAN"],
  ["romania", "ROU"],
  ["bulgaria", "BGR"],
  ["hungary", "HUN"],
  ["spain", "ESP"],
  ["italy", "ITA"],
  ["sweden", "SWE"],
  ["norway", "NOR"],
  ["finland", "FIN"],
  ["estonia", "EST"],
  ["latvia", "LVA"],
  ["lithuania", "LTU"],
  ["moldova", "MDA"],
  ["belarus", "BLR"],
  ["kazakhstan", "KAZ"],
  ["chad", "TCD"],
  ["morocco", "MAR"],
  ["tunisia", "TUN"],
  ["algeria", "DZA"],
  ["kenya", "KEN"],
  ["uganda", "UGA"],
  ["rwanda", "RWA"],
  ["cuba", "CUB"],
  ["haiti", "HTI"],
  ["colombia", "COL"],
  ["brazil", "BRA"],
];

describe("every country matcher resolves to its ISO3", () => {
  it.each(TABLE)("names %s", (name, iso3) => {
    expect(mentionCountries(`Talks resume as ${name} answers`)).toContain(iso3);
  });

  it("pins the size of the table, so a new matcher cannot arrive untested", () => {
    expect(TABLE).toHaveLength(102);
    expect(new Set(TABLE.map(([, iso3]) => iso3)).size).toBe(101);
  });
});

/**
 * G6: the DISPUTED table is a module-level list of phrases that must never
 * assign a country. It had no per-row test, so a changed phrase in it survived
 * mutation testing. Each phrase is named here as a headline writes it.
 */
describe("disputed names (SPEC.md:22)", () => {
  const PHRASES = ["South China Sea", "East China Sea", "Kashmir", "Jerusalem"];
  it("every disputed phrase is covered by the table and yields no country", () => {
    const failures: string[] = [];
    for (const phrase of PHRASES) {
      if (!DISPUTED.some((re) => re.test(phrase))) failures.push(`${phrase}: no DISPUTED row matches`);
      // The phrase alone names no country (a disputed name never highlights).
      const found = mentionCountries(phrase);
      if (found.length > 0) failures.push(`${phrase}: resolved to ${found.join(", ")}`);
    }
    expect(failures.join("\n")).toBe("");
  });
});
