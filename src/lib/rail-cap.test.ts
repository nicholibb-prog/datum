import { describe, expect, it } from "vitest";

import { RAIL_CAP, assemble, buildDesk, resetPermanent } from "@/lib/assemble";
import { railProgress, railProgressLine } from "@/lib/live-contract";
import { ledgerLine } from "@/lib/rail-status";
import type { RawItem } from "@/lib/types";

const NOW = Date.parse("2026-11-14T22:00:00.000Z");
const HOUR = 60 * 60 * 1000;

function row(overrides: Partial<RawItem> & Pick<RawItem, "title" | "url">): RawItem {
  return {
    seenAt: new Date(NOW - 30 * 60 * 1000).toISOString(),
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

/**
 * Distinct outlets for the long tail. SPEC.md:18 has no per-outlet ceiling, so
 * the 100-cap fixtures spread their rows across outlets only to keep the
 * fixtures readable; the volume ceiling is the only cut under test.
 */
const OUTLETS = [
  "BBC News",
  "The Guardian",
  "Euronews",
  "Al Jazeera",
  "France 24",
  "Deutsche Welle",
  "NPR",
  "The Japan Times",
  "The Moscow Times",
  "TASS",
  "Anadolu",
  "Ukrinform",
  "Ukrainska Pravda",
  "Arab News",
  "Middle East Eye",
  "Al-Monitor",
  "The Jerusalem Post",
  "Africanews",
  "Balkan Insight",
  "Le Monde",
];

/** Distinct, anchorable political rows, newest first (site 1 is the newest). */
function ordinary(count: number, tag = "cap"): RawItem[] {
  return Array.from({ length: count }, (_, index) =>
    row({
      outlet: OUTLETS[index % OUTLETS.length]!,
      title: `Kyiv reports Russian shelling at grid site ${tag}-${index + 1}`,
      url: `https://www.bbc.co.uk/news/${tag}-${index + 1}`,
      seenAt: new Date(NOW - (index + 1) * 60_000).toISOString(),
    }),
  );
}

/** A sealed must-see event: a fatality rule carried by two listed domains. */
function mustSeePair(seenAt: string): RawItem[] {
  const title = "Russian bombing kills 26 people at Ukraine aid centre, Kyiv says";
  return [
    row({ title, url: "https://www.bbc.co.uk/news/cap-aid-centre", seenAt }),
    row({
      title,
      url: "https://www.theguardian.com/world/cap-aid-centre",
      outlet: "The Guardian",
      outletClass: "local_press",
      seenAt,
    }),
  ];
}

function quake(index: number): RawItem {
  return row({
    title: `M 5.${index} earthquake, 40 km SE of Fiji`,
    url: `https://earthquake.usgs.gov/earthquakes/eventpage/cap-quake-${index}`,
    outlet: "USGS",
    outletClass: "dataset",
    layer: "physical",
    datasetAlert: true,
    lat: -18.1,
    lon: 178.2,
  });
}

const political = (events: Awaited<ReturnType<typeof assemble>>) =>
  events.filter((event) => event.layer === "political");

describe("rail cap (SPEC.md:8,35)", () => {
  it("caps the political rail at 100 after the window filter", async () => {
    resetPermanent();
    const events = political(await assemble(ordinary(101), [], NOW));
    expect(RAIL_CAP).toBe(100);
    expect(events).toHaveLength(100);
    // Newest first: the oldest of the 101 is the row the cap holds back.
    expect(events[0]?.title).toContain("site cap-1");
    expect(events.some((event) => event.title.includes("site cap-101"))).toBe(false);
  });

  it("counts only rows that survive the window filter against the cap", async () => {
    resetPermanent();
    const stale = Array.from({ length: 5 }, (_, index) =>
      row({
        title: `Kyiv reports Russian shelling at stale site ${index + 1}`,
        url: `https://www.bbc.co.uk/news/cap-stale-${index + 1}`,
        seenAt: new Date(NOW - (25 + index) * HOUR).toISOString(),
      }),
    );
    const events = political(await assemble([...ordinary(101), ...stale], [], NOW));
    // The 5 stale rows are outside the 24 h window and must not consume slots.
    expect(events).toHaveLength(100);
    expect(events.some((event) => event.title.includes("stale site"))).toBe(false);
  });

  it("keeps must-see cards ahead of ordinary ones when the cap cuts", async () => {
    resetPermanent();
    const raw = [...mustSeePair(new Date(NOW - 30 * HOUR).toISOString()), ...ordinary(101)];
    const events = political(await assemble(raw, [], NOW));
    expect(events).toHaveLength(100);
    // The 30 h must-see row is inside its 36 h keep window; it must survive the
    // cut even though 101 newer ordinary rows are queued behind it.
    expect(events[0]?.mustSee).toBe(true);
    expect(events[0]?.title).toContain("aid centre");
    expect(events.filter((event) => event.mustSee)).toHaveLength(1);
    expect(events.filter((event) => !event.mustSee)).toHaveLength(99);
  });

  it("leaves physical rows outside the political ceiling", async () => {
    resetPermanent();
    const events = await assemble([...ordinary(101), quake(1), quake(2), quake(3)], [], NOW);
    expect(political(events)).toHaveLength(100);
    expect(events.filter((event) => event.layer === "physical")).toHaveLength(3);
  });

  it("reports the capped reality in the ledger and the progress copy", async () => {
    resetPermanent();
    const desk = await buildDesk(ordinary(101), [], NOW);
    expect(desk.rail).toHaveLength(100);
    expect(desk.ledger.rail).toEqual({ cap: 100, kept: 100, held: 1 });
    // The held row is not lost: the desk still accounts for all 101 rows (it
    // stays in the depth shells), which is why the ledger says so explicitly.
    expect(desk.ledger.shown).toBe(101);
    const line = ledgerLine(desk.ledger);
    expect(line).toContain("101 shown");
    expect(line).toContain("100 on the rail; 1 held by the 100-item cap");
    const progress = railProgress(desk.rail, NOW);
    expect(progress.perDay).toBe(100);
    expect(progress.met).toBe(true);
    expect(railProgressLine(progress)).toBe("100 last 24h · target met");
  });

  it("does not count a kept must-see slot as a 24 h row in the progress line", async () => {
    resetPermanent();
    const raw = [...mustSeePair(new Date(NOW - 30 * HOUR).toISOString()), ...ordinary(101)];
    const desk = await buildDesk(raw, [], NOW);
    expect(desk.rail.filter((event) => event.layer === "political")).toHaveLength(100);
    // The 30 h must-see row is on the rail but is not a last-24 h row, so the
    // copy reports 99 honestly instead of calling the full rail "100/day".
    const progress = railProgress(desk.rail, NOW);
    expect(progress.perDay).toBe(99);
    expect(railProgressLine(progress)).toBe("99 last 24h · 1 short of 100/day");
  });

  it("does not claim a cap cut when the rail is under 100", async () => {
    resetPermanent();
    const desk = await buildDesk(ordinary(7), [], NOW);
    expect(desk.ledger.rail).toEqual({ cap: 100, kept: 7, held: 0 });
    expect(ledgerLine(desk.ledger)).not.toContain("held by the");
    expect(railProgressLine(railProgress(desk.rail, NOW))).toBe("7 last 24h · 93 short of 100/day");
  });
});
