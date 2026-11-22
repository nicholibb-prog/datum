import { describe, expect, it } from "vitest";

import { assemble } from "@/lib/assemble";
import { expandPins, pinMatchesTitle, pinsFromExport, mentionUrls, type PlacePin } from "@/lib/pins";
import { sanitizeTitle } from "@/lib/sanitize";
import type { RawItem } from "@/lib/types";

const NOW = Date.parse("2026-11-02T22:00:00.000Z");

function item(title: string, url: string): RawItem {
  return {
    title,
    url,
    seenAt: "2026-11-02T21:10:00.000Z",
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
  };
}

function row(partial: { type: string; name: string; fips: string; lat: string; lon: string; url: string; id?: string }): string {
  const cols = Array.from({ length: 61 }, () => "");
  cols[0] = partial.id ?? "100";
  cols[51] = partial.type;
  cols[52] = partial.name;
  cols[53] = partial.fips;
  cols[54] = "ADM";
  cols[56] = partial.lat;
  cols[57] = partial.lon;
  cols[60] = partial.url;
  return cols.join("\t");
}

describe("places", () => {
  it("pins a city when the place name is in the title and rejects a country centroid", async () => {
    const url = "https://www.bbc.co.uk/news/articles/kyiv-shelling";
    const pins: PlacePin[] = [
      {
        url,
        lat: 50.45,
        lon: 30.52,
        name: "Kyiv, Kyiv, Ukraine",
        fips: "UP",
        adm1: "Kyiv",
        geoType: 4,
        eventId: "1",
        addedAt: null,
      },
      {
        url: "https://www.bbc.co.uk/news/articles/iran-talks",
        lat: 32,
        lon: 53,
        name: "Iran",
        fips: "IR",
        adm1: "",
        geoType: 1,
        eventId: "2",
        addedAt: null,
      },
    ];
    const events = await assemble(
      [
        item("Kyiv reports Russian shelling overnight", url),
        item("Iran missile strike toward Israel draws a new statement", pins[1]!.url),
      ],
      pins,
      NOW,
    );
    const kyiv = events.find((event) => event.title.startsWith("Kyiv"));
    const iran = events.find((event) => event.title.startsWith("Iran"));
    expect(kyiv?.lat).toBeCloseTo(50.45);
    expect(kyiv?.lon).toBeCloseTo(30.52);
    expect(kyiv?.countryIso3).toBe("UKR");
    expect(iran?.lat).toBeNull();
    expect(iran?.mentionedIso3).toEqual(expect.arrayContaining(["IRN", "ISR"]));
  });

  it("rejects an ambiguous city until the title also names the country", async () => {
    const ambiguous: PlacePin = {
      url: "https://www.bbc.co.uk/news/articles/tampa",
      lat: 59.93,
      lon: 30.31,
      name: "St. Petersburg, Sankt-Peterburg, Russia",
      fips: "RS",
      adm1: "Russia",
      geoType: 4,
      eventId: "9",
      addedAt: null,
    };
    const clear: PlacePin = { ...ambiguous, url: "https://www.bbc.co.uk/news/articles/peter" };
    expect(pinMatchesTitle(ambiguous, "Air taxi crash in Tampa kills two", [])).toBe(false);
    expect(pinMatchesTitle(clear, "Explosion reported in St. Petersburg, Russia", ["RUS"])).toBe(true);
    const oblast: PlacePin = {
      ...ambiguous,
      name: "Komyshuvakha, Zaporiz'ka Oblast', Ukraine",
      fips: "UP",
    };
    expect(pinMatchesTitle(oblast, "Russian bombing kills 26 people at Ukraine aid centre, Kyiv says", ["UKR", "RUS"])).toBe(false);
  });

  it("reads the 61-field export from the anchored tail and strips markup from titles", async () => {
    const url = "https://www.bbc.co.uk/news/articles/export-row";
    const parsed = pinsFromExport(row({ type: "4", name: "Kyiv, Kyiv, Ukraine", fips: "UP", lat: "50.45", lon: "30.52", url }));
    const expanded = expandPins(parsed, mentionUrls(["100\t\t\t\tbbc.co.uk\thttps://www.bbc.co.uk/news/articles/mention"].join("")));
    expect(parsed[0]?.geoType).toBe(4);
    expect(parsed[0]?.lat).toBeCloseTo(50.45);
    expect(expanded.some((pin) => pin.url.endsWith("/mention"))).toBe(true);
    expect(sanitizeTitle("<script>alert(1)</script> Kyiv   reports\nshelling")).toBe("alert(1) Kyiv reports shelling");
    const events = await assemble([item("<b>Kyiv</b> reports Russian shelling", url)], parsed, NOW);
    expect(events[0]?.title).toBe("Kyiv reports Russian shelling");
    expect(events[0]?.lat).toBeCloseTo(50.45);
  });
});
