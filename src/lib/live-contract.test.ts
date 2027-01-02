import { describe, expect, it } from "vitest";

import { RAIL_TARGET_PER_DAY, lastDayRows, looksLikeSnapshot, railProgress, railProgressLine } from "@/lib/live-contract";
import type { GeoEvent, Snapshot } from "@/lib/types";

const NOW = Date.UTC(2026, 10, 14, 22, 0, 0);

function event(overrides: Partial<GeoEvent>): GeoEvent {
  return {
    id: "x",
    title: "t",
    url: "https://example.com/a",
    seenAt: new Date(NOW - 60_000).toISOString(),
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
    layer: "political",
    firstSeen: NOW,
    ...overrides,
  };
}

describe("railProgress", () => {
  it("counts only political rows inside the 24h window toward the target", () => {
    const old = new Date(NOW - 30 * 60 * 60 * 1000).toISOString();
    const items = [
      event({ id: "a" }),
      event({ id: "b" }),
      event({ id: "c", seenAt: old }),
      event({ id: "q", layer: "physical" }),
    ];
    const progress = railProgress(items, NOW);
    // t2397: `political` is bounded to the depth week but still counts the
    // 30 h row, which the 24 h machinery used to drop from the tally.
    expect(progress.political).toBe(3);
    expect(progress.physical).toBe(1);
    expect(progress.perDay).toBe(2);
    expect(progress.overWeek).toBe(3);
    expect(progress.target).toBe(RAIL_TARGET_PER_DAY);
    expect(progress.met).toBe(false);
  });

  it("meets the target at 100 rows and ignores future timestamps", () => {
    const items = Array.from({ length: 100 }, (_, index) => event({ id: `i${index}` }));
    items.push(event({ id: "future", seenAt: new Date(NOW + 3_600_000).toISOString() }));
    const progress = railProgress(items, NOW);
    expect(progress.perDay).toBe(100);
    expect(progress.met).toBe(true);
    expect(railProgressLine(progress)).toBe("100 last 24h · target met");
  });

  it("reports the shortfall and survives bad dates", () => {
    const progress = railProgress([event({ id: "bad", seenAt: "not a date" })], NOW);
    expect(progress.perDay).toBe(0);
    // t2397: a row with no readable date is not "inside the last 24h".
    expect(progress.political).toBe(0);
    expect(railProgressLine(progress)).toBe("0 last 24h · 100 short of 100/day");
  });
});

describe("rows past the list's limit", () => {
  const listed = [event({ id: "a" }), event({ id: "b" })];
  const old = event({ id: "old", seenAt: new Date(NOW - 25 * 3_600_000).toISOString() });
  const day = lastDayRows(listed, [event({ id: "b" }), event({ id: "c" }), old, event({ id: "quake", layer: "physical" })], NOW);

  it("a desk or a title filter can find them, once each and only from the last day", () => {
    expect(day.map((row) => row.id)).toEqual(["a", "b", "c"]);
  });

  it("the list says how many there are", () => {
    expect(railProgressLine(railProgress(listed, NOW), railProgress(day, NOW).perDay)).toBe("2 of 3 last 24h · 98 short of 100/day");
  });
});

describe("looksLikeSnapshot", () => {
  const base: Snapshot = {
    events: [],
    depth: [],
    fetchedAt: null,
    stale: true,
    partial: false,
    revision: "cold",
    feeds: [],
    generatedAt: NOW,
    phase: "fetching",
    parsed: 0,
    pending: [],
    synthetic: false,
    deskOf: [],
    ledger: { ingested: 0, shown: 0, duplicates: 0, rejected: 0, reconciled: true, byReason: {}, byReasonRowsUnlisted: 0, records: [] },
    okkin: null,
  };

  it("accepts a shaped snapshot", () => {
    expect(looksLikeSnapshot(base)).toBe(true);
  });

  it("rejects null, strings, an error body, and a wrong phase", () => {
    expect(looksLikeSnapshot(null)).toBe(false);
    expect(looksLikeSnapshot("{}")).toBe(false);
    expect(looksLikeSnapshot({ error: "boom" })).toBe(false);
    expect(looksLikeSnapshot({ ...base, phase: "broken" })).toBe(false);
  });

  it("rejects stale/partial flags that are not booleans", () => {
    // The rail prints these as stale/partial copy, so a truthy string must not
    // pass as a shaped snapshot and paint an outage that is not there.
    expect(looksLikeSnapshot({ ...base, stale: "no" })).toBe(false);
    expect(looksLikeSnapshot({ ...base, partial: 1 })).toBe(false);
    expect(looksLikeSnapshot({ ...base, stale: undefined })).toBe(false);
  });
});
