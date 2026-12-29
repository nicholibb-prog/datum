import { describe, expect, it } from "vitest";

import { mentionCountries } from "@/lib/places";

/**
 * SPEC.md:22 — "Disputed names (Kashmir, South China Sea, Jerusalem) are not
 * assigned to one country's polygon by themselves." A headline that only
 * carries the disputed name must therefore produce no country highlight; a
 * headline that also names a country still highlights that country.
 */
describe("disputed names", () => {
  it("does not assign South China Sea to China", () => {
    expect(mentionCountries("South China Sea")).toEqual([]);
    expect(mentionCountries("Tensions rise in the South China Sea")).toEqual([]);
  });

  it("does not assign Kashmir to India or Pakistan", () => {
    expect(mentionCountries("Kashmir")).toEqual([]);
    expect(mentionCountries("Clashes continue across Kashmir")).toEqual([]);
  });

  it("does not assign Jerusalem to Israel", () => {
    expect(mentionCountries("Jerusalem")).toEqual([]);
    expect(mentionCountries("A quiet morning in Jerusalem")).toEqual([]);
  });

  it("still highlights a country the headline explicitly names", () => {
    expect(mentionCountries("China claims the South China Sea")).toEqual(["CHN"]);
    expect(mentionCountries("Philippines and China trade barbs over the South China Sea")).toEqual(["PHL", "CHN"]);
    expect(mentionCountries("India and Pakistan trade fire across Kashmir").sort()).toEqual(["IND", "PAK"]);
    expect(mentionCountries("Israel opens an embassy office in Jerusalem")).toEqual(["ISR"]);
  });

  it("keeps the disputed span from leaking into a longer country name", () => {
    // The "china" inside "South China Sea" is swallowed, but a real mention
    // outside the span is untouched.
    expect(mentionCountries("Chinese coast guard patrols the South China Sea")).toEqual(["CHN"]);
  });
});

describe("mentionCountries", () => {
  it("returns no country for a headline that names none", () => {
    expect(mentionCountries("Markets close mixed after a quiet session")).toEqual([]);
  });

  it("prefers the longest name so South Sudan is not also Sudan", () => {
    expect(mentionCountries("South Sudan talks resume")).toEqual(["SSD"]);
  });

  it("dedupes repeated names", () => {
    expect(mentionCountries("Russia warns Ukraine, Ukraine answers Russia").sort()).toEqual(["RUS", "UKR"]);
  });
});
