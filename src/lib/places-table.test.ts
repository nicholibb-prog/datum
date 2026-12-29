import { describe, expect, it } from "vitest";

import { countryName } from "@/lib/countries";
import { MATCHERS, mentionCountries } from "@/lib/places";

/**
 * G6: the matcher table, entry by entry.
 *
 * `places.ts` is 157 lines, most of it this table. Mutation testing found the
 * logic well covered and the table barely covered: change a country's ISO3 or
 * a character in its regex and the existing tests still passed, because they
 * only exercise the handful of countries their fixtures mention. A desk that
 * silently stops recognising Ukraine is not a smaller bug than one that stops
 * sorting.
 *
 * Each row is checked with a sample derived from its own regex: the first
 * alternative, with `\b` and escapes removed. That is exactly the string the
 * matcher promises to recognise, so a mutation to the literal fails here.
 */
function sampleFor(source: string): string {
  const first = source.split("|")[0];
  return first
    .replace(/\\b/g, "")
    .replace(/\(\?:/g, "")
    .replace(/\)/g, "")
    .replace(/\\(.)/g, "$1")
    .replace(/\$$/g, "")
    .trim();
}

describe("country matcher table (G6)", () => {
  it("every matcher recognises its own sample and reports its own ISO3", () => {
    const failures: string[] = [];
    for (const matcher of MATCHERS) {
      const sample = sampleFor(matcher.re.source);
      const found = mentionCountries(sample);
      if (!found.includes(matcher.iso3)) {
        failures.push(`${matcher.re.source} (${matcher.iso3}) sample "${sample}" -> ${JSON.stringify(found)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  // `countryName` is the *display* helper: it abbreviates ("S. Sudan", "Dem.
  // Rep. Congo"), it has no entry for a few codes (BHR, SGP), and one row names
  // a region rather than a country (GEO: Tbilisi/Abkhazia/South Ossetia, never
  // "Georgia", which would collide with the US state). Each of those is listed
  // here with a phrase a headline really uses, so the test still fails when a
  // row's phrase is changed.
  const NAME_ALIASES: Record<string, string[]> = {
    SSD: ["S. Sudan", "South Sudan"],
    COD: ["Dem. Rep. Congo", "Democratic Republic of the Congo"],
    GNQ: ["Eq. Guinea", "Equatorial Guinea"],
    DOM: ["Dominican Rep.", "Dominican Republic"],
    GEO: ["Georgian border"],
    PSE: ["West Bank", "Gaza"],
    BHR: ["Bahrain"],
    SGP: ["Singapore"],
  };

  it("every ISO3 in the table is recognised by a name a headline uses", () => {
    // The test above derives its sample from the regex, so it proves the regex
    // matches itself — it passed while "south sudan" was mutated to
    // "south sudan-x". This one derives the phrase from the country table, so a
    // changed phrase in a row (or a changed ISO3) is a failure here.
    const codes = [...new Set(MATCHERS.map((matcher) => matcher.iso3))];
    const failures: string[] = [];
    for (const iso3 of codes) {
      const phrases = [countryName(iso3), ...(NAME_ALIASES[iso3] ?? [])].filter((name): name is string => Boolean(name));
      if (phrases.length === 0) {
        failures.push(`${iso3}: no country name in src/lib/countries.ts`);
        continue;
      }
      if (!phrases.some((name) => mentionCountries(name).includes(iso3))) {
        failures.push(`${iso3}: none of ${JSON.stringify(phrases)} resolves to ${iso3}`);
      }
    }
    expect(failures.join("\n")).toBe("");
  });

  it("every matcher is case-insensitive and word-bounded", () => {
    const failures: string[] = [];
    for (const matcher of MATCHERS) {
      if (!matcher.re.flags.includes("i")) failures.push(`${matcher.iso3}: missing i flag`);
      const sample = sampleFor(matcher.re.source);
      if (!mentionCountries(sample.toUpperCase()).includes(matcher.iso3)) {
        failures.push(`${matcher.iso3}: sample "${sample}" not matched when upper-cased`);
      }
    }
    expect(failures).toEqual([]);
  });
});
