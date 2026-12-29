import { describe, expect, it } from "vitest";

import { buildDesk, resetPermanent } from "@/lib/assemble";
import { classifyBulk } from "@/lib/okkin";
import { FEEDS } from "@/lib/feeds";
import type { RawItem } from "@/lib/types";

const NOW = Date.parse("2026-11-14T22:00:00.000Z");

function row(partial: Partial<RawItem> & Pick<RawItem, "title" | "url">): RawItem {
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
    ...partial,
  };
}

/** Distinct outlets for the long tail (SPEC.md:18 has no per-outlet ceiling). */
const GRID_OUTLETS = [
  "BBC News", "The Guardian", "Euronews", "Al Jazeera", "France 24",
  "Deutsche Welle", "NPR", "The Japan Times", "The Moscow Times", "TASS",
  "Anadolu", "Ukrinform", "Ukrainska Pravda", "Arab News", "Middle East Eye",
  "Al-Monitor", "The Jerusalem Post", "Africanews", "Balkan Insight", "Le Monde",
];

/** A realistic mix: duplicates by URL, near-title dupes, non-geo, physical, long tail. */
function fixture(): RawItem[] {
  const rows: RawItem[] = [
    row({ title: "Russian shelling kills 3 in Kharkiv, Ukraine says", url: "https://www.bbc.co.uk/news/a-kharkiv" }),
    row({
      title: "Russian shelling kills 3 in Kharkiv, Ukraine says",
      url: "https://www.bbc.co.uk/news/a-kharkiv?utm_source=rss",
      outlet: "Reuters",
      outletClass: "wire",
    }),
    row({
      title: "Russian shelling kills 3 in Kharkiv, Ukraine says",
      url: "https://www.theguardian.com/world/a-kharkiv",
      outlet: "The Guardian",
      outletClass: "local_press",
    }),
    row({ title: "Sri Lanka cricket team wins the Asia Cup final", url: "https://www.thehindu.com/sport/asia-cup", outlet: "The Hindu" }),
    row({ title: "Sourdough bread recipe that never fails", url: "https://www.bbc.co.uk/food/sourdough" }),
    row({
      title: "M 6.6 earthquake, 40 km SE of Fiji",
      url: "https://earthquake.usgs.gov/earthquakes/eventpage/x",
      outlet: "USGS",
      outletClass: "dataset",
      layer: "physical",
      datasetAlert: true,
      lat: -18.1,
      lon: 178.2,
    }),
    row({ title: "Notice of OFAC Sanctions Action", url: "https://www.federalregister.gov/documents/2026/11/14/ofac-1", outlet: "Federal Register", outletClass: "official", outletCountry: "USA" }),
  ];
  for (let index = 0; index < 140; index += 1) {
    rows.push(
      row({
        outlet: GRID_OUTLETS[index % GRID_OUTLETS.length]!,
        title: `Kyiv reports Russian drone attack on grid site ${index + 1}`,
        url: `https://www.bbc.co.uk/news/grid-${index + 1}`,
        seenAt: new Date(NOW - (index + 1) * 60_000).toISOString(),
      }),
    );
  }
  return rows;
}

function expectBalanced(ledger: Awaited<ReturnType<typeof buildDesk>>["ledger"], ingested: number) {
  expect(ledger.ingested).toBe(ingested);
  expect(ledger.shown + ledger.duplicates + ledger.rejected).toBe(ingested);
  expect(ledger.reconciled).toBe(true);
  for (const record of ledger.records.filter((entry) => entry.detail === "duplicate")) {
    expect(record.duplicates).toMatch(/^[0-9a-f]{16}$/);
    expect(record.duplicates).not.toBe(record.itemId);
  }
  for (const record of ledger.records.filter((entry) => entry.detail === "rejected")) {
    expect(record.reason.length).toBeGreaterThan(0);
  }
}

describe("drop ledger: ingest = shown + duplicate + rejected(reason)", () => {
  it("accounts for every parsed item exactly once", async () => {
    resetPermanent();
    const raw = fixture();
    const desk = await buildDesk(raw, [], NOW);
    expectBalanced(desk.ledger, raw.length);
    // Both duplicates by URL and by near-identical title are recorded.
    const kinds = new Set(desk.ledger.records.filter((entry) => entry.detail === "duplicate").map((entry) => entry.kind));
    expect(kinds.has("same_url")).toBe(true);
    expect(kinds.has("near_title")).toBe(true);
    // The two non-geopolitical rows are rejected with a reason, not dropped silently.
    const rejected = desk.ledger.records.filter((entry) => entry.detail === "rejected");
    expect(rejected.map((entry) => entry.title).sort()).toEqual(["Sourdough bread recipe that never fails", "Sri Lanka cricket team wins the Asia Cup final"]);
    expect(rejected.every((entry) => entry.reason === "not_geopolitical")).toBe(true);
    // SPEC.md:8,35: the desk still accounts for every shown row, but the rail
    // is capped at 100 political rows; the rest stay in the depth shells.
    expect(desk.ledger.shown).toBe(raw.length - desk.ledger.duplicates - desk.ledger.rejected);
    const railPolitical = desk.rail.filter((event) => event.layer === "political");
    expect(railPolitical).toHaveLength(100);
    expect(desk.rail.some((event) => event.title.includes("grid site 1"))).toBe(true);
    expect(desk.rail.some((event) => event.title.includes("grid site 140"))).toBe(false);
    expect(desk.ledger.rail.cap).toBe(100);
    expect(desk.ledger.rail.kept).toBe(100);
    expect(desk.ledger.rail.held).toBeGreaterThan(0);
  });

  it("redacts credentials in a recorded URL without changing the counts (item 176)", async () => {
    resetPermanent();
    const raw = [
      row({ title: "Russian shelling kills 3 in Kharkiv, Ukraine says", url: "https://user:pw@www.bbc.co.uk/news/a-kharkiv?token=abc123&id=1" }),
      row({ title: "Russian shelling kills 3 in Kharkiv, Ukraine says", url: "https://www.bbc.co.uk/news/a-kharkiv?token=abc123&id=1" }),
    ];
    const desk = await buildDesk(raw, [], NOW);
    expectBalanced(desk.ledger, raw.length);
    for (const record of desk.ledger.records) {
      expect(record.url).not.toContain("abc123");
      expect(record.url).not.toContain("pw@");
    }
  });

  it("books a row with no URL as a duplicate row and still balances (accountRows wiring)", async () => {
    resetPermanent();
    const raw = [
      row({ title: "Russian shelling kills 3 in Kharkiv, Ukraine says", url: "https://www.bbc.co.uk/news/a-kharkiv" }),
      row({ title: "A linkless row from a broken feed", url: "" }),
    ];
    const desk = await buildDesk(raw, [], NOW);
    // The census now comes from accountRows; a row with no URL cannot be shown
    // or rejected by identity, so it is booked as a duplicate row (as the old
    // walk did) and the identity still balances instead of reporting a gap.
    expectBalanced(desk.ledger, raw.length);
    expect(desk.ledger.shown).toBe(1);
    expect(desk.ledger.duplicates).toBe(1);
  });

  it("still balances when Okkin is down, and marks items unclassified", async () => {
    const down = (async () => {
      throw new Error("connection refused");
    }) as unknown as typeof fetch;
    const batch = fixture().map((item, index) => ({ id: `i${index}`, title: item.title, outlet: item.outlet }));
    const result = await classifyBulk(batch, {}, down, 2);
    expect(result.ran).toBe(false);
    expect(result.classified).toBe(0);
    expect(result.unclassified).toBe(batch.length);
    expect(result.error).toMatch(/Okkin is down/);
    resetPermanent();
    const desk = await buildDesk(fixture(), [], NOW);
    expect(desk.ledger.reconciled).toBe(true);
    expect(desk.ledger.shown).toBeGreaterThan(0);
  });

  it("keeps the full source list unique with the widened registry", async () => {
    const ids = new Set(FEEDS.map((feed) => feed.id));
    expect(ids.size).toBe(FEEDS.length);
    expect(FEEDS.length).toBeGreaterThan(100);
    expect(FEEDS.every((feed) => /^https:\/\//.test(feed.url))).toBe(true);
  });
});
