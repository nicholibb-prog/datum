import { describe, expect, it } from "vitest";

import { railPool, toRailEntry } from "@/lib/rail-entry";
import type { GeoEvent } from "@/lib/types";

function row(id: string, layer: "political" | "physical" = "political"): GeoEvent {
  return {
    id,
    title: id,
    url: `https://example.com/${id}`,
    seenAt: "2026-11-14T22:00:00Z",
    outlet: "Wire",
    outletCountry: null,
    outletClass: "wire",
    language: "en",
    locationName: null,
    lat: null,
    lon: null,
    countryIso3: null,
    mentionedIso3: [],
    themes: [],
    officialAnchor: false,
    corroboration: "single",
    mustSee: false,
    mustSeeReasons: [],
    sources: [],
    layer,
    firstSeen: 0,
  };
}

const fmt = (iso: string, zone: string) => ({ utc: `${zone}:${iso.slice(11, 16)}`, local: `local:${iso.slice(11, 16)}` });

describe("toRailEntry", () => {
  it("keeps the event fields and adds the formatted stamp", () => {
    const entry = toRailEntry(row("a"), "UTC", fmt);
    expect(entry.when).toBe("UTC:22:00");
    expect(entry.whenLocal).toBe("local:22:00");
    expect(entry.by).toBe("Wire");
    expect(entry.layer).toBe("political");
    expect(entry.id).toBe("a");
  });
});

describe("railPool", () => {
  it("de-duplicates rail and depth rows and preserves physical layering", () => {
    const entries = [toRailEntry(row("a"), "UTC", fmt), toRailEntry(row("q", "physical"), "UTC", fmt)];
    const pool = railPool(entries, [row("a"), row("old")]);
    expect(pool.map((event) => event.id)).toEqual(["a", "q", "old"]);
    expect(pool[1].layer).toBe("physical");
  });
});
