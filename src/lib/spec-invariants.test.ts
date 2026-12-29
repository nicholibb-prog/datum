import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it } from "vitest";

import { buildDesk, resetPermanent } from "@/lib/assemble";
import { eventId } from "@/lib/drop-log";
import { canonicalUrl } from "@/lib/url";
import type { RawItem, Triage } from "@/lib/types";

/**
 * SPEC invariants that no single module owns (G02 section 8 item 5):
 *   - rail volume is bounded (SPEC.md:8,35): 100 items, with no per-outlet
 *     ceiling (SPEC.md:18);
 *   - the rail window is 24h, must-see 36h, depth 7 days (SPEC.md:8);
 *   - a triage verdict alone never creates a must-see seal (SPEC.md:24-26);
 *   - `/api/events` reaches no model module (SPEC.md:30,36).
 */
const NOW = Date.parse("2026-11-26T22:00:00.000Z");
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function row(overrides: Partial<RawItem> & Pick<RawItem, "title" | "url">): RawItem {
  return {
    seenAt: new Date(NOW - 30 * MINUTE).toISOString(),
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

const OUTLETS = [
  "BBC News", "The Guardian", "Euronews", "Al Jazeera", "France 24",
  "Deutsche Welle", "NPR", "The Japan Times", "The Moscow Times", "TASS",
  "Anadolu", "Ukrinform", "Ukrainska Pravda", "Arab News", "Middle East Eye",
  "Al-Monitor", "The Jerusalem Post", "Africanews", "Balkan Insight", "Le Monde",
];

function ordinary(count: number, tag: string): RawItem[] {
  return Array.from({ length: count }, (_, index) =>
    row({
      outlet: OUTLETS[index % OUTLETS.length]!,
      title: `Kyiv reports Russian shelling at grid site ${tag}-${index + 1}`,
      url: `https://www.bbc.co.uk/news/${tag}-${index + 1}`,
      seenAt: new Date(NOW - (index + 1) * MINUTE).toISOString(),
    }),
  );
}

const political = (events: { layer: string }[]) => events.filter((event) => event.layer === "political");

beforeEach(() => {
  resetPermanent();
});

describe("rail volume (SPEC.md:8,35)", () => {
  it("keeps at most 100 political items after the window filter", async () => {
    const desk = await buildDesk(ordinary(101, "cap"), [], NOW);
    expect(political(desk.rail)).toHaveLength(100);
    // Volume, not importance: the oldest ordinary row is the one held back.
    expect(desk.rail.some((event) => event.title.includes("cap-101"))).toBe(false);
  });

  it("keeps every row from one listed outlet (SPEC.md:18, no outlet cap)", async () => {
    const raw = Array.from({ length: 9 }, (_, index) =>
      row({
        title: `Kyiv reports Russian shelling at outlet site ${index + 1}`,
        url: `https://www.bbc.co.uk/news/outlet-${index + 1}`,
        seenAt: new Date(NOW - (index + 1) * MINUTE).toISOString(),
      }),
    );
    const desk = await buildDesk(raw, [], NOW);
    // A single prolific outlet is volume, not a class to rank or hide: all
    // nine rows stay inside the 100-row ceiling.
    expect(political(desk.rail)).toHaveLength(9);
    expect(desk.rail.some((event) => event.title.includes("outlet site 9"))).toBe(true);
    expect(desk.ledger.rail).toEqual({ cap: 100, kept: 9, held: 0 });
  });
});

describe("rolling windows (SPEC.md:8)", () => {
  it("rails the last 24h, keeps depth to 7 days, and drops an older row", async () => {
    const fresh = row({
      title: "Kyiv reports Russian shelling at grid site fresh",
      url: "https://www.bbc.co.uk/news/window-fresh",
      seenAt: new Date(NOW - HOUR).toISOString(),
      countryIso3: "UKR",
    });
    const yesterday = row({
      title: "Tokyo and Seoul reopen a disputed fisheries talks channel",
      url: "https://www.bbc.co.uk/news/window-yesterday",
      seenAt: new Date(NOW - 25 * HOUR).toISOString(),
      countryIso3: "JPN",
    });
    const sixDays = row({
      title: "Nairobi hosts a regional trade summit",
      url: "https://www.bbc.co.uk/news/window-six-days",
      seenAt: new Date(NOW - (7 * DAY - HOUR)).toISOString(),
      countryIso3: "KEN",
    });
    const eightDays = row({
      title: "Brasilia announces a new infrastructure plan",
      url: "https://www.bbc.co.uk/news/window-eight-days",
      seenAt: new Date(NOW - (7 * DAY + HOUR)).toISOString(),
      countryIso3: "BRA",
    });

    const desk = await buildDesk([fresh, yesterday, sixDays, eightDays], [], NOW);
    const railIds = new Set(desk.rail.map((event) => event.id));
    const depthIds = new Set(desk.depth.map((event) => event.id));
    const idOf = (item: RawItem) => eventId(canonicalUrl(item.url) || item.url);

    expect(railIds.has(idOf(fresh))).toBe(true);
    expect(railIds.has(idOf(yesterday))).toBe(false);
    expect(railIds.has(idOf(sixDays))).toBe(false);
    expect(railIds.has(idOf(eightDays))).toBe(false);

    expect(depthIds.has(idOf(yesterday))).toBe(true);
    expect(depthIds.has(idOf(sixDays))).toBe(true);
    expect(depthIds.has(idOf(eightDays))).toBe(false);
    for (const event of desk.depth) {
      expect(NOW - Date.parse(event.seenAt)).toBeLessThanOrEqual(7 * DAY);
    }
  });
});

describe("seal gate (SPEC.md:24-26)", () => {
  it("a classified triage 'yes' alone does not seal an item with no material rule", async () => {
    const item = row({
      title: "The committee published its annual report on procurement",
      url: "https://www.bbc.co.uk/news/seal-gate-triage-only",
      outletClass: "wire",
    });
    const triage: Triage = {
      geo: "yes",
      category: "government",
      countries: [],
      summary: "procurement report",
      classified: true,
    };
    // The poller keys annotations by event id; buildDesk honours item.triage
    // only when the annotation map names that id (assemble.ts:70-76).
    const annotations = new Map([[eventId(canonicalUrl(item.url) || item.url), "okkin" as const]]);
    const desk = await buildDesk([{ ...item, triage }], [], NOW, undefined, undefined, annotations);
    const event = desk.rail.find((candidate) => candidate.title === item.title);
    // It is on the rail (a classifier "yes" is an anchor), but it must not
    // carry the seal: the seal needs a title rule plus official/two-domain/
    // dataset, and a verdict is not a material rule.
    expect(event).toBeDefined();
    expect(event?.mustSeeReasons).toEqual([]);
    expect(event?.mustSee).toBe(false);
  });
});

describe("events path (SPEC.md:30,36)", () => {
  it("the /api/events route imports no model or triage module", () => {
    const source = readFileSync(new URL("../app/api/events/route.ts", import.meta.url), "utf8");
    expect(source).toMatch(/readSnapshot/);
    expect(source).not.toMatch(/from "@\/lib\/(okkin|split|split-calls|deepseek|deepseek-batch|triage)/);
  });
});
