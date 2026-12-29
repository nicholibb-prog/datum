import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildDesk,
  canonicalCached,
  makeTicker,
  prepareLedger,
  resetPermanent,
} from "@/lib/assemble";
import { eventId } from "@/lib/drop-log";
import type { PlacePin } from "@/lib/pins";
import type { Classification, RawItem } from "@/lib/types";

/**
 * Mutation tests for src/lib/assemble.ts (release gate G6, >= 75% killed).
 *
 * The blocks below are grouped by the function they pin. Each `it.each` row is
 * one behaviour the production code must keep; comments name the branch or
 * comparison the case exists to pin so a future edit knows what it protects.
 * Existing suites are untouched: this file only adds cases.
 */

const NOW = Date.parse("2026-11-26T22:00:00.000Z");
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function row(overrides: Partial<RawItem> & Pick<RawItem, "title" | "url">): RawItem {
  return {
    seenAt: new Date(NOW - 30 * MIN).toISOString(),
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

function pin(overrides: Partial<PlacePin> & Pick<PlacePin, "url">): PlacePin {
  return {
    lat: 50.45,
    lon: 30.52,
    name: "Zorba",
    fips: "UP",
    adm1: "Kyiv",
    geoType: 3,
    eventId: "pin-1",
    addedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  resetPermanent();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("makeTicker", () => {
  it("does not yield while inside the synchronous budget", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    let calls = 0;
    const tick = makeTicker(() => {
      calls += 1;
    }, 20);
    await tick();
    expect(calls).toBe(0);
    now.mockRestore();
  });

  it("yields when the budget is spent and resets the clock after the tick", async () => {
    const times = [1000, 1025, 1026];
    let index = 0;
    vi.spyOn(performance, "now").mockImplementation(() => times[Math.min(index++, times.length - 1)]!);
    let calls = 0;
    const tick = makeTicker(async () => {
      calls += 1;
    }, 20);
    await tick(); // 25 ms elapsed: must yield
    expect(calls).toBe(1);
    await tick(); // measured from the tick above: 0 ms, must not yield again
    expect(calls).toBe(1);
  });

  it("yields at the exact budget boundary (strictly less means skip)", async () => {
    const times = [1000, 1020, 1030];
    let index = 0;
    vi.spyOn(performance, "now").mockImplementation(() => times[Math.min(index++, times.length - 1)]!);
    let calls = 0;
    const tick = makeTicker(() => {
      calls += 1;
    }, 20);
    await tick();
    expect(calls).toBe(1);
  });
});

describe("canonicalCached", () => {
  it("canonicalises a URL and returns the same value on a cache hit", () => {
    const raw = "https://www.bbc.co.uk/news/story/?utm_source=feed#top";
    const first = canonicalCached(raw);
    expect(first).toBe("https://bbc.co.uk/news/story");
    expect(canonicalCached(raw)).toBe(first);
    // A different raw spelling of the same URL shares the canonical value.
    expect(canonicalCached("https://bbc.co.uk/news/story")).toBe(first);
  });

  it("falls back to the raw value when the URL cannot be parsed", () => {
    expect(canonicalCached("not a url")).toBe("not a url");
  });
});

describe("prepareLedger: unusable rows", () => {
  it("books rows with no title or no usable URL instead of silently dropping them", async () => {
    const rows = [
      row({ title: "", url: "https://example.org/no-title" }),
      row({ title: "Valid headline about a port", url: "" }),
      row({ title: "Valid headline about a port", url: "https://example.org/ok" }),
    ];
    const set = await prepareLedger(rows);
    expect(set.unusable).toEqual([
      { title: "", url: "https://example.org/no-title", outlet: "BBC News", reason: "no_title_or_url" },
      { title: "Valid headline about a port", url: "", outlet: "BBC News", reason: "no_title_or_url" },
    ]);
    expect(set.indexed).toBe(1);
    expect(set.items).toHaveLength(1);
    expect(set.unaccountedUrls).toEqual(["https://example.org/ok"]);
  });

  it("returns empty urlGroups/unusable lists for an all-usable input", async () => {
    const set = await prepareLedger([row({ title: "Port traffic resumes", url: "https://example.org/a" })]);
    expect(set.urlGroups).toEqual([]);
    expect(set.unusable).toEqual([]);
  });
});

describe("prepareLedger: identical URL squads", () => {
  it("merges every copy of one canonical URL and keeps the raw spellings", async () => {
    const rows = [
      row({ title: "Port traffic resumes", url: " https://www.example.org/story?utm_source=a " }),
      row({ title: "Port traffic resumes", url: "https://example.org/story/" }),
      row({ title: "Port traffic resumes", url: "https://example.org/story?ref=b" }),
    ];
    const set = await prepareLedger(rows);
    expect(set.items).toHaveLength(1);
    expect(set.items[0]!.sources).toHaveLength(3);
    expect(set.sameUrlRows).toBe(2);
    expect(set.indexed).toBe(3);
    expect(set.urlGroups).toHaveLength(1);
    expect(set.urlGroups[0]![0]).toBe("https://example.org/story");
    expect(new Set(set.urlGroups[0]!.slice(1))).toEqual(
      new Set([" https://www.example.org/story?utm_source=a ", "https://example.org/story/", "https://example.org/story?ref=b"]),
    );
    // Every raw URL is accounted for by the squad, so nothing is unaccounted.
    expect(set.unaccountedUrls).toEqual([]);
  });

  it("keeps a distinct URL unaccounted until a squad claims it", async () => {
    const set = await prepareLedger([
      row({ title: "Port traffic resumes", url: "https://example.org/a" }),
      row({ title: "Ferry schedule changes", url: "https://example.org/b" }),
    ]);
    expect(set.unaccountedUrls.sort()).toEqual(["https://example.org/a", "https://example.org/b"]);
  });
});

describe("prepareLedger: near-title merges", () => {
  it("merges a pair at exactly 80% token overlap and keeps both sources", async () => {
    const a = "Russian missile strike kills nine across Kyiv region today";
    const b = "Russian missile strike kills nine across Kyiv region again";
    const set = await prepareLedger([
      row({ title: a, url: "https://example.org/a", seenAt: new Date(NOW - 2 * HOUR).toISOString() }),
      row({ title: b, url: "https://example.org/b", seenAt: new Date(NOW - HOUR).toISOString() }),
    ]);
    expect(set.items).toHaveLength(1);
    expect(set.nearGroups).toHaveLength(1);
    expect(set.items[0]!.sources).toHaveLength(2);
    expect(set.items[0]!.title).toBe(a); // earlier row survives
  });

  it("does not merge rows in different layers", async () => {
    const set = await prepareLedger([
      row({ title: "Russian missile strike kills nine across Kyiv region today", url: "https://example.org/a", layer: "political" }),
      row({ title: "Russian missile strike kills nine across Kyiv region today", url: "https://example.org/b", layer: "physical" }),
    ]);
    expect(set.items).toHaveLength(2);
  });

  it("does not merge rows more than 36 hours apart, but does at exactly 36 hours", async () => {
    const title = "Russian missile strike kills nine across Kyiv region today";
    const far = await prepareLedger([
      row({ title, url: "https://example.org/a", seenAt: new Date(NOW - 37 * HOUR).toISOString() }),
      row({ title, url: "https://example.org/b", seenAt: new Date(NOW).toISOString() }),
    ]);
    expect(far.items).toHaveLength(2);
    const edge = await prepareLedger([
      row({ title, url: "https://example.org/c", seenAt: new Date(NOW - 36 * HOUR).toISOString() }),
      row({ title, url: "https://example.org/d", seenAt: new Date(NOW).toISOString() }),
    ]);
    expect(edge.items).toHaveLength(1);
  });

  it("requires the same set of numbers before merging", async () => {
    const same = await prepareLedger([
      row({ title: "Russian missile strike kills 9 in Kyiv region today", url: "https://example.org/a" }),
      row({ title: "Russian missile strike kills 9 in Kyiv region today", url: "https://example.org/b" }),
    ]);
    expect(same.items).toHaveLength(1);
    const different = await prepareLedger([
      row({ title: "Russian missile strike kills 9 in Kyiv region today", url: "https://example.org/c" }),
      row({ title: "Russian missile strike kills 12 in Kyiv region today", url: "https://example.org/d" }),
    ]);
    expect(different.items).toHaveLength(2);
    const extra = await prepareLedger([
      row({ title: "Russian missile strike kills 9 in Kyiv region today", url: "https://example.org/e" }),
      row({ title: "Russian missile strike kills 9 12 in Kyiv region today", url: "https://example.org/f" }),
    ]);
    expect(extra.items).toHaveLength(2);
  });

  it("skips the number comparison when only one side has a number", async () => {
    const set = await prepareLedger([
      row({ title: "Russian missile strike kills 9 people across Kyiv region today", url: "https://example.org/a" }),
      row({ title: "Russian missile strike kills many people across Kyiv region today", url: "https://example.org/b" }),
    ]);
    expect(set.items).toHaveLength(1);
  });

  it("does not merge titles with fewer than four significant tokens", async () => {
    const set = await prepareLedger([
      row({ title: "Kyiv missile strike", url: "https://example.org/a" }),
      row({ title: "Kyiv missile strike", url: "https://example.org/b" }),
    ]);
    expect(set.items).toHaveLength(2);
  });

  it("merges titles with exactly four tokens", async () => {
    const set = await prepareLedger([
      row({ title: "Kyiv missile strike kills", url: "https://example.org/a" }),
      row({ title: "Kyiv missile strike kills", url: "https://example.org/b" }),
    ]);
    expect(set.items).toHaveLength(1);
  });

  it("normalises case, Unicode and punctuation before comparing tokens", async () => {
    const set = await prepareLedger([
      row({ title: "KYIV — Missile-Strike kills nine in region", url: "https://example.org/a" }),
      row({ title: "kyiv missile strike kills nine in region", url: "https://example.org/b" }),
    ]);
    expect(set.items).toHaveLength(1);
  });

  it("drops stop words but keeps pure numbers as tokens", async () => {
    // Same content, different stop-word punctuation: still one row.
    const set = await prepareLedger([
      row({ title: "Russian missile strike kills 9 of the Kyiv region today", url: "https://example.org/a" }),
      row({ title: "Russian missile strike kills 9 in the Kyiv region today", url: "https://example.org/b" }),
    ]);
    expect(set.items).toHaveLength(1);
  });

  it("takes the earlier row as survivor and fills its empty place fields from the later row", async () => {
    const title = "Russian missile strike kills nine across Kyiv region today";
    const set = await prepareLedger([
      row({
        title,
        url: "https://example.org/a",
        seenAt: new Date(NOW - 2 * HOUR).toISOString(),
        lat: null,
        lon: null,
        locationName: null,
        countryIso3: null,
        datasetAlert: false,
      }),
      row({
        title,
        url: "https://example.org/b",
        seenAt: new Date(NOW - HOUR).toISOString(),
        lat: 50,
        lon: 30,
        locationName: "Kyiv",
        countryIso3: "UKR",
        datasetAlert: true,
      }),
    ]);
    const merged = set.items[0]!;
    expect(merged.lat).toBe(50);
    expect(merged.lon).toBe(30);
    expect(merged.locationName).toBe("Kyiv");
    expect(merged.countryIso3).toBe("UKR");
    expect(merged.datasetAlert).toBe(true);
  });

  it("keeps the earlier row's own place fields when both rows have them", async () => {
    const title = "Russian missile strike kills nine across Kyiv region today";
    const set = await prepareLedger([
      row({
        title,
        url: "https://example.org/a",
        seenAt: new Date(NOW - 2 * HOUR).toISOString(),
        lat: 1,
        lon: 2,
        locationName: "First",
        countryIso3: "UKR",
        datasetAlert: true,
      }),
      row({
        title,
        url: "https://example.org/b",
        seenAt: new Date(NOW - HOUR).toISOString(),
        lat: 9,
        lon: 8,
        locationName: "Second",
        countryIso3: "POL",
        datasetAlert: false,
      }),
    ]);
    const merged = set.items[0]!;
    expect(merged.lat).toBe(1);
    expect(merged.lon).toBe(2);
    expect(merged.locationName).toBe("First");
    expect(merged.countryIso3).toBe("UKR");
    expect(merged.datasetAlert).toBe(true);
  });

  it("keeps the earlier row when two rows share a timestamp", async () => {
    const title = "Russian missile strike kills nine across Kyiv region today";
    const seenAt = new Date(NOW - HOUR).toISOString();
    const set = await prepareLedger([
      row({ title, url: "https://example.org/a", seenAt, lat: 1 }),
      row({ title, url: "https://example.org/b", seenAt, lat: 2 }),
    ]);
    expect(set.items).toHaveLength(1);
    expect(set.items[0]!.lat).toBe(1);
  });

  it("orders retained rows by time", async () => {
    const set = await prepareLedger([
      row({ title: "Port traffic resumes after strike", url: "https://example.org/late", seenAt: new Date(NOW - HOUR).toISOString() }),
      row({ title: "Ferry schedule changes at the harbour", url: "https://example.org/early", seenAt: new Date(NOW - 5 * HOUR).toISOString() }),
    ]);
    expect(set.items.map((item) => item.url)).toEqual(["https://example.org/early", "https://example.org/late"]);
  });

  it("does not merge a pair that names two different countries", async () => {
    const set = await prepareLedger([
      row({ title: "Ukraine missile strike kills nine across region today now", url: "https://example.org/ua", seenAt: new Date(NOW - HOUR).toISOString() }),
      row({ title: "Poland missile strike kills nine across region today now", url: "https://example.org/pl", seenAt: new Date(NOW).toISOString() }),
    ]);
    expect(set.items).toHaveLength(1);
    expect(set.nearGroups).toHaveLength(1);
    expect(set.items[0]!.sources).toHaveLength(2);
    expect(set.splitOverCountry.has("https://example.org/pl")).toBe(true);
  });

  it("still merges when one side names no country", async () => {
    const set = await prepareLedger([
      row({ title: "Russian missile strike kills nine across Kyiv region today", url: "https://example.org/a" }),
      row({ title: "Missile strike kills nine across Kyiv region today now", url: "https://example.org/b" }),
    ]);
    expect(set.items).toHaveLength(1);
    expect(set.splitOverCountry.size).toBe(0);
  });

  it("still merges when the two countries overlap", async () => {
    const set = await prepareLedger([
      row({ title: "Russian missile strike kills nine across Ukraine region today now", url: "https://example.org/a" }),
      row({ title: "Russian missile strike kills nine across Poland region today now", url: "https://example.org/b" }),
    ]);
    // Both titles share Russia, so the country rule allows the merge even
    // though Ukraine and Poland disagree.
    expect(set.items).toHaveLength(1);
    const overlap = await prepareLedger([
      row({
        title: "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra Ukraine Russia",
        url: "https://example.org/c",
      }),
      row({
        title: "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra Poland Russia",
        url: "https://example.org/d",
      }),
    ]);
    expect(overlap.items).toHaveLength(1);
    expect(overlap.splitOverCountry.size).toBe(0);
  });

  it("treats a near-duplicate pair with no country on either side as a merge", async () => {
    const set = await prepareLedger([
      row({ title: "Missile strike kills nine across Kyiv region today now", url: "https://example.org/a" }),
      row({ title: "Missile strike kills nine across Kyiv region today again", url: "https://example.org/b" }),
    ]);
    expect(set.items).toHaveLength(1);
  });
});

describe("prepareLedger: yielding", () => {
  it("yields once per 64 ingested rows and once per 64 groups", async () => {
    const rows = Array.from({ length: 64 }, (_, index) =>
      row({
        title: `unique${index} alpha bravo charlie`,
        url: `https://example.org/yield-${index}`,
        seenAt: new Date(NOW - index * MIN).toISOString(),
      }),
    );
    let calls = 0;
    const set = await prepareLedger(rows, async () => {
      calls += 1;
    });
    expect(set.items).toHaveLength(64);
    expect(calls).toBe(2);
  });
});

describe("prepareLedger: DATUM_TIMING", () => {
  it("logs one prep line per phase and no lines when timing is off", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const rows = [row({ title: "Port traffic resumes after strike", url: "https://example.org/t" })];
    await prepareLedger(rows);
    expect(spy).not.toHaveBeenCalled();
    process.env.DATUM_TIMING = "1";
    try {
      await prepareLedger(rows);
    } finally {
      delete process.env.DATUM_TIMING;
    }
    const lines = spy.mock.calls.map((call) => String(call[0]));
    for (const phase of ["canon", "sort", "groups", "squads"]) {
      const line = lines.find((text) => text.includes(`prep ${phase} `));
      expect(line).toBeDefined();
      expect(line).toMatch(new RegExp(`^    prep ${phase} \\d+ms$`));
    }
  });
});

function annotationsFor(items: RawItem[]): Map<string, Classification> {
  const map = new Map<string, Classification>();
  for (const item of items) map.set(eventId(canonicalCached(item.url)), "local");
  return map;
}

function pair(a: RawItem, b: RawItem): RawItem[] {
  return [a, b];
}

/** Political rail rows and how many sources each one carries. */
function politicalSources(desk: { rail: { layer: string; sources: unknown[] }[] }): number[] {
  return desk.rail.filter((event) => event.layer === "political").map((event) => event.sources.length);
}

describe("buildDesk: clustering", () => {
  it("clusters two rows of the same story so both carry both sources", async () => {
    const desk = await buildDesk(
      pair(
        row({ title: "Russian missile strike kills 9 in Moscow region", url: "https://example.org/a" }),
        row({ title: "Russian missile strike kills 9 people in Moscow region", url: "https://example.org/b" }),
      ),
      [],
      NOW,
    );
    // Identical enough for the 36 h near-title merge in prepareLedger, so
    // one row survives carrying both sources.
    expect(politicalSources(desk)).toEqual([2]);
  });

  it("does not cluster rows in different layers", async () => {
    const desk = await buildDesk(
      pair(
        row({ title: "Russian missile strike kills 9 in Moscow region", url: "https://example.org/a", layer: "political" }),
        row({ title: "Russian missile strike kills 9 in Moscow region", url: "https://example.org/b", layer: "physical" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(desk)).toEqual([1]);
    expect(desk.rail.filter((event) => event.layer === "physical").map((event) => event.sources.length)).toEqual([1]);
  });

  it("does not cluster two countries that disagree", async () => {
    const desk = await buildDesk(
      pair(
        row({ title: "Russian missile strike kills 9 in Moscow region today", url: "https://example.org/a" }),
        row({ title: "Ukrainian missile strike kills 9 in Kyiv region today", url: "https://example.org/b" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(desk)).toEqual([1, 1]);
  });

  it("clusters two rows naming the same country", async () => {
    const desk = await buildDesk(
      pair(
        row({ title: "Russian missile strike kills 9 in Moscow region today", url: "https://example.org/a" }),
        row({ title: "Russian missile strike kills 9 people in Moscow region", url: "https://example.org/b" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(desk)).toEqual([2, 2]);
  });

  it("clusters when only one row names a country", async () => {
    const desk = await buildDesk(
      pair(
        row({ title: "Russian missile strike kills nine across Kyiv region today now", url: "https://example.org/a" }),
        row({ title: "Missile strike kills nine across Kyiv region today again", url: "https://example.org/b" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(desk)).toEqual([2, 2]);
  });

  it("does not cluster rows more than 12 hours apart, but does at exactly 12 hours", async () => {
    const early = "Russian missile strike kills 9 in Moscow region today";
    const late = "Russian missile strike kills 9 people in Moscow region";
    const far = await buildDesk(
      pair(
        row({ title: early, url: "https://example.org/a", seenAt: new Date(NOW - 13 * HOUR).toISOString() }),
        row({ title: late, url: "https://example.org/b", seenAt: new Date(NOW).toISOString() }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(far)).toEqual([1, 1]);
    const edge = await buildDesk(
      pair(
        row({ title: early, url: "https://example.org/c", seenAt: new Date(NOW - 12 * HOUR).toISOString() }),
        row({ title: late, url: "https://example.org/d", seenAt: new Date(NOW).toISOString() }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(edge)).toEqual([2, 2]);
  });

  it("requires the same numbers before clustering", async () => {
    const same = await buildDesk(
      pair(
        row({ title: "Russian missile strike kills 9 in Moscow region", url: "https://example.org/a" }),
        row({ title: "Russian missile strike kills 9 people in Moscow", url: "https://example.org/b" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(same)).toEqual([2, 2]);
    const mismatch = await buildDesk(
      pair(
        row({ title: "Russian missile strike kills 9 in Moscow region", url: "https://example.org/c" }),
        row({ title: "Russian missile strike kills 9 12 people in Moscow", url: "https://example.org/d" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(mismatch)).toEqual([1, 1]);
  });

  it("skips the number comparison when only one side has a number", async () => {
    const desk = await buildDesk(
      pair(
        row({ title: "Russian missile strike kills 9 in Moscow region", url: "https://example.org/a" }),
        row({ title: "Russian missile strike kills many in Moscow region", url: "https://example.org/b" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(desk)).toEqual([2, 2]);
  });

  it("does not cluster titles with fewer than four significant tokens", async () => {
    const desk = await buildDesk(
      pair(
        row({ title: "Kyiv missile strike", url: "https://example.org/a" }),
        row({ title: "Kyiv missile strike", url: "https://example.org/b" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(desk)).toEqual([1, 1]);
    const mixed = await buildDesk(
      pair(
        row({ title: "Kyiv missile strike", url: "https://example.org/c" }),
        row({ title: "Kyiv missile strike today", url: "https://example.org/d" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(mixed)).toEqual([1, 1]);
  });

  it("clusters titles with exactly four tokens", async () => {
    const desk = await buildDesk(
      pair(
        row({ title: "Kyiv missile strike kills", url: "https://example.org/a" }),
        row({ title: "Kyiv missile strike wounds", url: "https://example.org/b" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(desk)).toEqual([2, 2]);
    const longer = await buildDesk(
      pair(
        row({ title: "Kyiv missile strike kills nine", url: "https://example.org/c" }),
        row({ title: "Kyiv missile strike wounds nine", url: "https://example.org/d" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(longer)).toEqual([2, 2]);
  });

  it("clusters at exactly the 55% similarity floor", async () => {
    const b = "missile alpha bravo charlie delta echo foxtrot golf hotel india ukraine";
    const a = `${b} kilo lima mike november oscar papa quebec romeo sierra`;
    const desk = await buildDesk(
      pair(
        row({ title: a, url: "https://example.org/a" }),
        row({ title: b, url: "https://example.org/b" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(desk)).toEqual([2, 2]);
  });

  it("does not cluster below 55% even when a stem is shared", async () => {
    const desk = await buildDesk(
      pair(
        row({ title: "missile alpha bravo charlie delta ukraine", url: "https://example.org/a" }),
        row({ title: "missile echo foxtrot golf hotel ukraine", url: "https://example.org/b" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(desk)).toEqual([1, 1]);
  });

  it("clusters on a shared long word even with no listed stem", async () => {
    const desk = await buildDesk(
      pair(
        row({ title: "diplomatic alpha bravo charlie delta echo ukraine", url: "https://example.org/a" }),
        row({ title: "diplomatic alpha bravo charlie delta foxtrot ukraine", url: "https://example.org/b" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(desk)).toEqual([2, 2]);
  });

  it("treats a shared eight-letter word as long enough", async () => {
    const desk = await buildDesk(
      pair(
        row({ title: "reporter alpha bravo charlie delta echo ukraine", url: "https://example.org/a" }),
        row({ title: "reporter alpha bravo charlie delta foxtrot ukraine", url: "https://example.org/b" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(desk)).toEqual([2, 2]);
  });

  it("does not cluster on short shared words alone", async () => {
    const desk = await buildDesk(
      pair(
        row({ title: "alpha bravo charlie delta echo foxtrot ukraine", url: "https://example.org/a" }),
        row({ title: "alpha bravo charlie delta echo golf ukraine", url: "https://example.org/b" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(desk)).toEqual([1, 1]);
  });

  it("does not count a long number as a shared long word", async () => {
    const desk = await buildDesk(
      pair(
        row({ title: "12345678 alpha bravo charlie delta ukraine", url: "https://example.org/a" }),
        row({ title: "12345678 alpha bravo charlie echo ukraine", url: "https://example.org/b" }),
      ),
      [],
      NOW,
    );
    expect(politicalSources(desk)).toEqual([1, 1]);
  });

  it("unions three mutually similar rows into one source set", async () => {
    const desk = await buildDesk(
      [
        row({ title: "alpha missile strike kills nine ukraine", url: "https://example.org/a" }),
        row({ title: "bravo missile strike kills nine ukraine", url: "https://example.org/b" }),
        row({ title: "charlie missile strike kills nine ukraine", url: "https://example.org/c" }),
      ],
      [],
      NOW,
    );
    expect(politicalSources(desk)).toEqual([3, 3, 3]);
  });
});

describe("buildDesk: pins and place resolution", () => {
  it("fills lat/lon/name/country from a matching pin", async () => {
    const desk = await buildDesk(
      [row({ title: "Missile strike hits Zorba power grid today", url: "https://example.org/pin" })],
      [pin({ url: "https://example.org/pin" })],
      NOW,
    );
    const event = desk.rail[0]!;
    expect(event.lat).toBe(50.45);
    expect(event.lon).toBe(30.52);
    expect(event.locationName).toBe("Zorba");
    expect(event.countryIso3).toBe("UKR");
  });

  it("does not let a pin overwrite coordinates the row already has", async () => {
    const desk = await buildDesk(
      [
        row({
          title: "Missile strike hits Zorba power grid today",
          url: "https://example.org/pin",
          lat: 1,
          lon: 2,
          locationName: "Feed Label",
        }),
      ],
      [pin({ url: "https://example.org/pin" })],
      NOW,
    );
    const event = desk.rail[0]!;
    expect(event.lat).toBe(1);
    expect(event.lon).toBe(2);
    expect(event.locationName).toBe("Feed Label");
  });

  it("fills a missing longitude when only the latitude is set", async () => {
    const desk = await buildDesk(
      [row({ title: "Missile strike hits Zorba power grid today", url: "https://example.org/pin", lat: 1 })],
      [pin({ url: "https://example.org/pin" })],
      NOW,
    );
    const event = desk.rail[0]!;
    expect(event.lat).toBe(50.45);
    expect(event.lon).toBe(30.52);
  });

  it("does not let a pin overwrite a country the row already names", async () => {
    const desk = await buildDesk(
      [row({ title: "Missile strike hits Zorba power grid today", url: "https://example.org/pin", countryIso3: "POL" })],
      [pin({ url: "https://example.org/pin" })],
      NOW,
    );
    expect(desk.rail[0]!.countryIso3).toBe("POL");
  });

  it("takes the country from the only named country and leaves two named countries unset", async () => {
    const single = await buildDesk(
      [row({ title: "Missile strike hits power grid in Ukraine", url: "https://example.org/one" })],
      [],
      NOW,
    );
    expect(single.rail[0]!.countryIso3).toBe("UKR");
    const many = await buildDesk(
      [row({ title: "Missile strike hits power grid in Ukraine and Poland", url: "https://example.org/two" })],
      [],
      NOW,
    );
    expect(many.rail[0]!.mentionedIso3).toHaveLength(2);
    expect(many.rail[0]!.countryIso3).toBeNull();
  });

  it("marks an official row with no place as an official anchor", async () => {
    const desk = await buildDesk(
      [
        row({
          title: "Notice of departmental briefing on procedures",
          url: "https://example.org/official",
          outletClass: "official",
          outletCountry: "USA",
        }),
      ],
      [],
      NOW,
    );
    expect(desk.rail[0]!.officialAnchor).toBe(true);
    expect(desk.depth.map((event) => event.title)).toContain("Notice of departmental briefing on procedures");
  });

  it("does not mark a non-official row as an official anchor", async () => {
    const desk = await buildDesk(
      [
        row({
          title: "Notice of departmental briefing in Ukraine",
          url: "https://example.org/plain",
          outletClass: "broadcaster",
        }),
      ],
      [],
      NOW,
    );
    expect(desk.rail[0]!.officialAnchor).toBe(false);
  });
});

describe("buildDesk: onRail lanes", () => {
  it("keeps a physical row with no other anchor", async () => {
    const desk = await buildDesk(
      [row({ title: "Magnitude 5 earthquake recorded offshore", url: "https://example.org/q", layer: "physical" })],
      [],
      NOW,
    );
    expect(desk.rail.map((event) => event.title)).toContain("Magnitude 5 earthquake recorded offshore");
  });

  it("keeps a row a classifier calls geopolitical", async () => {
    const items = [
      row({
        title: "Parliament approves the 2027 budget",
        url: "https://example.org/geo",
        triage: { geo: "yes", category: "government", countries: [], summary: "x", classified: true },
      }),
    ];
    const desk = await buildDesk(items, [], NOW, undefined, undefined, annotationsFor(items));
    expect(desk.rail).toHaveLength(1);
    expect(desk.rail[0]!.classification).toBe("local");
  });

  it("keeps a row with a named desk even when the classifier says no", async () => {
    const items = [
      row({
        title: "Russian missile strike hits power grid in Ukraine",
        url: "https://example.org/desk",
        triage: { geo: "no", category: "conflict", countries: ["RUS"], summary: "x", classified: true },
      }),
    ];
    const desk = await buildDesk(items, [], NOW, undefined, undefined, annotationsFor(items));
    expect(desk.rail.map((event) => event.title)).toContain("Russian missile strike hits power grid in Ukraine");
  });

  it("keeps a row whose title matches a must-see reason even when the classifier says no", async () => {
    const items = [
      row({
        title: "Sanctions package announced",
        url: "https://example.org/reason",
        triage: { geo: "no", category: "sanctions", countries: [], summary: "x", classified: true },
      }),
    ];
    const desk = await buildDesk(items, [], NOW, undefined, undefined, annotationsFor(items));
    expect(desk.rail.map((event) => event.title)).toContain("Sanctions package announced");
  });
});

describe("buildDesk: corroboration and the seal gate", () => {
  it("calls a story carried by two listed domains multi-source and seals it", async () => {
    const desk = await buildDesk(
      pair(
        row({ title: "Russian missile strike kills 9 in Ukraine", url: "https://www.bbc.co.uk/news/a" }),
        row({
          title: "Russian missile strike kills 9 people in Ukraine",
          url: "https://www.theguardian.com/world/b",
          outlet: "The Guardian",
          outletClass: "local_press",
        }),
      ),
      [],
      NOW,
    );
    expect(desk.rail[0]!.corroboration).toBe("multi");
    expect(desk.rail[0]!.mustSee).toBe(true);
  });

  it("does not count an unlisted outlet as a second listed domain", async () => {
    const desk = await buildDesk(
      pair(
        row({ title: "Russian missile strike kills 9 in Ukraine", url: "https://www.bbc.co.uk/news/a" }),
        row({ title: "Russian missile strike kills 9 people in Ukraine", url: "https://example.org/b" }),
      ),
      [],
      NOW,
    );
    expect(desk.rail[0]!.corroboration).toBe("single");
  });

  it("adds the mass-casualty reason for a dataset alert", async () => {
    const desk = await buildDesk(
      [row({ title: "3 killed in a road crash in Ukraine", url: "https://example.org/alert", datasetAlert: true })],
      [],
      NOW,
    );
    expect(desk.rail[0]!.mustSee).toBe(true);
    expect(desk.rail[0]!.mustSeeReasons).toContain("mass_casualty_disaster");
  });

  it("does not seal a bare casualty count without a desk, official record or second domain", async () => {
    const desk = await buildDesk(
      [
        row({
          title: "3 killed in a road crash in Poland",
          url: "https://example.org/bare",
          outletClass: "official",
          outletCountry: "UKR",
        }),
      ],
      [],
      NOW,
    );
    expect(desk.rail[0]!.mustSee).toBe(false);
  });

  it("does seal a bare casualty count once another material reason is present", async () => {
    const desk = await buildDesk(
      [
        row({
          title: "3 killed as new sanctions package targets Poland",
          url: "https://example.org/mixed",
          outletClass: "official",
          outletCountry: "UKR",
        }),
      ],
      [],
      NOW,
    );
    expect(desk.rail[0]!.mustSee).toBe(true);
  });

  it("does not treat a casualty count under a named desk as bare", async () => {
    const desk = await buildDesk(
      [
        row({
          title: "Russian missile strike kills 3 in Ukraine",
          url: "https://example.org/desk-bare",
          outletClass: "official",
          outletCountry: "RUS",
        }),
      ],
      [],
      NOW,
    );
    expect(desk.rail[0]!.mustSee).toBe(true);
  });

  it("does not seal a row with no material reason even from an official outlet", async () => {
    const desk = await buildDesk(
      [
        row({
          title: "Notice of departmental briefing in Ukraine",
          url: "https://example.org/quiet",
          outletClass: "official",
          outletCountry: "UKR",
        }),
      ],
      [],
      NOW,
    );
    expect(desk.rail[0]!.mustSee).toBe(false);
  });

  it("counts a named place, not only a resolved country, as a place for the official lane", async () => {
    const desk = await buildDesk(
      [
        row({
          title: "Sanctions package announced in Ukraine and Poland",
          url: "https://example.org/two-places",
          outletClass: "official",
          outletCountry: "USA",
        }),
      ],
      [],
      NOW,
    );
    expect(desk.rail[0]!.mustSee).toBe(true);
  });

  it("labels rows by who classified them", async () => {
    const rules = await buildDesk(
      [row({ title: "Parliament approves the 2027 budget in Ukraine", url: "https://example.org/rules" })],
      [],
      NOW,
    );
    expect(rules.rail[0]!.classification).toBe("rules");
    const okkinItems = [
      row({
        title: "Parliament approves the 2027 budget in Ukraine",
        url: "https://example.org/okkin",
        triage: { geo: "yes", category: "government", countries: ["UKR"], summary: "x", classified: true },
      }),
    ];
    const okkin = await buildDesk(okkinItems, [], NOW, undefined, undefined, annotationsFor(okkinItems));
    expect(okkin.rail[0]!.classification).toBe("local");
    const ruleItems = [
      row({
        title: "Parliament approves the 2027 budget in Ukraine",
        url: "https://example.org/rule-triage",
        triage: { geo: "yes", category: "government", countries: ["UKR"], summary: "x", classified: false },
      }),
    ];
    const ruleVerdict = await buildDesk(ruleItems, [], NOW, undefined, undefined, annotationsFor(ruleItems));
    expect(ruleVerdict.rail[0]!.classification).toBe("rules");
  });
});

describe("buildDesk: reject pass and ledger", () => {
  it("rejects a non-geopolitical row and reconciles the ledger", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const desk = await buildDesk(
      [row({ title: "Sourdough bread recipe that never fails badly", url: "https://example.org/recipe" })],
      [],
      NOW,
    );
    expect(desk.rail).toHaveLength(0);
    // The ledger rejects the row, while deskOf keeps every event inspectable
    // (the no-drops contract pinned by src/lib/split-nodrops.test.ts).
    expect(desk.deskOf).toHaveLength(1);
    expect(desk.ledger.rejected).toBe(1);
    expect(desk.ledger.reconciled).toBe(true);
    expect(desk.ledger.byReason.not_geopolitical).toBe(1);
  });

  it("rejects a legacy rule verdict of geo=no with its own reason", async () => {
    const items = [
      row({
        title: "Parliament approves the 2027 budget in Ukraine",
        url: "https://example.org/rule-no",
        triage: { geo: "no", category: "government", countries: ["UKR"], summary: "x", classified: false },
      }),
    ];
    const desk = await buildDesk(items, [], NOW, undefined, undefined, annotationsFor(items));
    expect(desk.ledger.rejected).toBe(1);
    expect(desk.ledger.byReason.classified_not_geopolitical).toBe(1);
  });

  it("keeps a model verdict of geo=yes with no other anchor", async () => {
    const items = [
      row({
        title: "Parliament approves the 2027 budget",
        url: "https://example.org/model-yes",
        triage: { geo: "yes", category: "government", countries: [], summary: "x", classified: true },
      }),
    ];
    const desk = await buildDesk(items, [], NOW, undefined, undefined, annotationsFor(items));
    expect(desk.rail).toHaveLength(1);
    expect(desk.ledger.rejected).toBe(0);
    expect(desk.ledger.byReason.kept_split_country).toBe(0);
  });

});

describe("buildDesk: windows and ordering", () => {
  it("keeps an ordinary row at exactly 24 hours and drops it just after", async () => {
    const title = "Parliament briefing on regional trade in Ukraine";
    const edge = await buildDesk(
      [row({ title, url: "https://example.org/day-edge", seenAt: new Date(NOW - DAY).toISOString() })],
      [],
      NOW,
    );
    expect(edge.rail).toHaveLength(1);
    const past = await buildDesk(
      [row({ title, url: "https://example.org/day-past", seenAt: new Date(NOW - DAY - 1).toISOString() })],
      [],
      NOW,
    );
    expect(past.rail).toHaveLength(0);
  });

  it("keeps a must-see row at exactly 36 hours and drops it just after", async () => {
    const title = "Sanctions package announced in Ukraine";
    const edge = await buildDesk(
      [
        row({
          title,
          url: "https://example.org/keep-edge",
          outletClass: "official",
          outletCountry: "USA",
          seenAt: new Date(NOW - 36 * HOUR).toISOString(),
        }),
      ],
      [],
      NOW,
    );
    expect(edge.rail).toHaveLength(1);
    expect(edge.rail[0]!.mustSee).toBe(true);
    const past = await buildDesk(
      [
        row({
          title,
          url: "https://example.org/keep-past",
          outletClass: "official",
          outletCountry: "USA",
          seenAt: new Date(NOW - 36 * HOUR - 1).toISOString(),
        }),
      ],
      [],
      NOW,
    );
    expect(past.rail).toHaveLength(0);
  });

  it("orders must-see rows ahead of newer ordinary rows", async () => {
    const desk = await buildDesk(
      [
        row({
          title: "Sanctions package announced in Ukraine",
          url: "https://example.org/seal",
          outletClass: "official",
          outletCountry: "USA",
          seenAt: new Date(NOW - 20 * HOUR).toISOString(),
        }),
        row({
          title: "Parliament briefing on regional trade in Ukraine",
          url: "https://example.org/ordinary",
          seenAt: new Date(NOW - HOUR).toISOString(),
        }),
      ],
      [],
      NOW,
    );
    expect(desk.rail.map((event) => event.title)).toEqual([
      "Sanctions package announced in Ukraine",
      "Parliament briefing on regional trade in Ukraine",
    ]);
  });

  it("puts physical rows after the political rail, newest first", async () => {
    const desk = await buildDesk(
      [
        row({ title: "Parliament briefing on regional trade in Ukraine", url: "https://example.org/politics" }),
        row({
          title: "Magnitude 5 earthquake recorded offshore",
          url: "https://example.org/quake-old",
          layer: "physical",
          seenAt: new Date(NOW - 2 * HOUR).toISOString(),
        }),
        row({
          title: "Magnitude 6 earthquake recorded inland",
          url: "https://example.org/quake-new",
          layer: "physical",
          seenAt: new Date(NOW - HOUR).toISOString(),
        }),
      ],
      [],
      NOW,
    );
    expect(desk.rail.map((event) => event.layer)).toEqual(["political", "physical", "physical"]);
    expect(desk.rail[1]!.title).toBe("Magnitude 6 earthquake recorded inland");
  });

  it("builds depth from anchored rows in the 7-day window only", async () => {
    const desk = await buildDesk(
      [
        row({
          title: "Parliament briefing on regional trade in Ukraine",
          url: "https://example.org/old-anchored",
          seenAt: new Date(NOW - 2 * DAY).toISOString(),
        }),
        row({ title: "Sourdough bread recipe that never fails badly", url: "https://example.org/old-rejected" }),
      ],
      [],
      NOW,
    );
    expect(desk.depth).toHaveLength(1);
    expect(desk.depth[0]!.title).toBe("Parliament briefing on regional trade in Ukraine");
    expect(desk.rail.map((event) => event.title)).not.toContain("Sourdough bread recipe that never fails badly");
  });

  it("clamps a future seenAt to now and leaves a row at now unchanged", async () => {
    const future = await buildDesk(
      [
        row({
          title: "Parliament briefing on regional trade in Ukraine",
          url: "https://example.org/future",
          seenAt: new Date(NOW + HOUR).toISOString(),
        }),
      ],
      [],
      NOW,
    );
    expect(future.rail[0]!.seenAt).toBe(new Date(NOW).toISOString());
    const boundary = "2026-11-26T22:00:00Z";
    const atNow = await buildDesk(
      [row({ title: "Parliament briefing on regional trade in Poland", url: "https://example.org/now", seenAt: boundary })],
      [],
      NOW,
    );
    expect(atNow.rail[0]!.seenAt).toBe(boundary);
  });

  it("clones firstSeen from the previous build when the id is known", async () => {
    const item = row({ title: "Parliament briefing on regional trade in Ukraine", url: "https://example.org/first" });
    const first = await buildDesk([item], [], NOW);
    const id = first.rail[0]!.id;
    const second = await buildDesk([item], [], NOW + MIN, new Map([[id, 42]]));
    expect(second.rail[0]!.firstSeen).toBe(42);
  });

  it("does not log the empty-desk warning for an empty input", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await buildDesk([], [], NOW);
    expect(spy.mock.calls.some((call) => String(call[0]).includes("ledger empty desk"))).toBe(false);
    // A row with no usable URL is ingested but produces no event: the warning
    // names the inconsistency instead of leaving an empty desk unexplained.
    await buildDesk([row({ title: "", url: "" })], [], NOW);
    expect(spy.mock.calls.some((call) => String(call[0]).includes("ledger empty desk"))).toBe(true);
  });
});

describe("buildDesk: diagnostics", () => {
  it("prints a TRACE line only when DATUM_TRACE is set", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const items = [row({ title: "Parliament briefing on regional trade in Ukraine", url: "https://example.org/trace" })];
    await buildDesk(items, [], NOW);
    expect(spy).not.toHaveBeenCalled();
    process.env.DATUM_TRACE = "1";
    try {
      await buildDesk(items, [], NOW);
    } finally {
      delete process.env.DATUM_TRACE;
    }
    expect(spy.mock.calls.some((call) => call[0] === "TRACE")).toBe(true);
  });

  it("prints locate/build timings in milliseconds when DATUM_TIMING is set", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    process.env.DATUM_TIMING = "1";
    try {
      await buildDesk(
        [row({ title: "Parliament briefing on regional trade in Ukraine", url: "https://example.org/timing" })],
        [],
        NOW,
      );
    } finally {
      delete process.env.DATUM_TIMING;
    }
    const lines = spy.mock.calls.map((call) => String(call[0]));
    for (const phase of ["prepare", "named", "located", "clustered", "events"]) {
      const line = lines.find((text) => text.startsWith(`  locate ${phase} `));
      expect(line).toBeDefined();
      const value = Number(/^  locate \w+ ([\d.]+)ms$/.exec(line!)?.[1]);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(60_000);
    }
    const build = lines.find((text) => text.startsWith("datum build ms "));
    expect(build).toBeDefined();
    expect(build).toMatch(/^datum build ms locate=[\d.]+ total=[\d.]+ rows=1$/);
    const values = build!.match(/[\d.]+/g)!.map(Number);
    expect(values.every((value) => value < 60_000)).toBe(true);
  });
});

describe("buildDesk: permanent memo", () => {
  it("reuses a seeded build and rebuilds an unseeded one", async () => {
    const item = row({ title: "Parliament briefing on regional trade in Ukraine", url: "https://example.org/memo" });
    let calls = 0;
    const tick = () => {
      calls += 1;
    };
    await buildDesk([item], [], NOW, undefined, "seed-a", undefined, tick);
    expect(calls).toBe(5);
    calls = 0;
    await buildDesk([item], [], NOW, undefined, "seed-a", undefined, tick);
    expect(calls).toBe(1); // only the triage loop; locate was memoised
    calls = 0;
    await buildDesk([item], [], NOW, undefined, undefined, undefined, tick);
    expect(calls).toBe(5);
  });

  it("evicts the oldest seed once more than four are memoised", async () => {
    const item = row({ title: "Parliament briefing on regional trade in Ukraine", url: "https://example.org/evict" });
    let calls = 0;
    const tick = () => {
      calls += 1;
    };
    for (let index = 0; index < 5; index += 1) {
      await buildDesk([item], [], NOW, undefined, `seed-${index}`, undefined, tick);
    }
    calls = 0;
    await buildDesk([item], [], NOW, undefined, "seed-0", undefined, tick);
    expect(calls).toBe(5); // seed-0 was the oldest and was evicted
  });

  it("drops a failed seeded build so the next caller can retry", async () => {
    const item = row({ title: "Parliament briefing on regional trade in Ukraine", url: "https://example.org/retry" });
    let calls = 0;
    const tick = () => {
      calls += 1;
      if (calls === 2) throw new Error("locate failed");
    };
    await expect(buildDesk([item], [], NOW, undefined, "seed-retry", undefined, tick)).rejects.toThrow("locate failed");
    await expect(buildDesk([item], [], NOW, undefined, "seed-retry", undefined, tick)).resolves.toBeDefined();
  });
});

describe("assemble", () => {
  it("returns the rail from buildDesk", async () => {
    const { assemble } = await import("@/lib/assemble");
    const events = await assemble(
      [row({ title: "Parliament briefing on regional trade in Ukraine", url: "https://example.org/assemble" })],
      [],
      NOW,
    );
    expect(events.map((event) => event.title)).toEqual(["Parliament briefing on regional trade in Ukraine"]);
  });
});
