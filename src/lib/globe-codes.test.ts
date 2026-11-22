import { describe, expect, it } from "vitest";

import { countryShapes } from "@/lib/countries";
import { iso3FromNumeric } from "@/lib/iso-numeric";
import { usablePoint } from "@/lib/globe-points";

/**
 * t2469: the atlas keys countries by FIPS, so every iso3 lookup missed and the
 * globe drew no highlights (the reported broken globe). These pins keep it.
 */
describe("globe country codes (t2469)", () => {
  it("maps FIPS atlas ids to iso3", () => {
    expect(iso3FromNumeric("UK")).toBe("GBR");
    expect(iso3FromNumeric("JA")).toBe("JPN");
    expect(iso3FromNumeric("SF")).toBe("ZAF");
    expect(iso3FromNumeric("US")).toBe("USA");
    // The ISO numeric list still answers when given a numeric id.
    expect(iso3FromNumeric("804")).toBe("UKR");
    expect(iso3FromNumeric("-99")).toBeNull();
  });

  it("gives every atlas shape a country code", () => {
    const shapes = countryShapes();
    expect(shapes.length).toBeGreaterThan(150);
    const missing = shapes.filter((shape) => !shape.iso3).map((shape) => shape.name);
    expect(missing).toEqual([]);
  });

  it("keeps a null fix off the globe", () => {
    expect(usablePoint(0, 0)).toBe(false);
    expect(usablePoint(0, -80)).toBe(true);
    expect(usablePoint(null, null)).toBe(false);
    expect(usablePoint(95, 10)).toBe(false);
  });
});
