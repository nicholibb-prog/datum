import { describe, expect, it } from "vitest";

import { buildDesk } from "@/lib/assemble";
import { FEEDS } from "@/lib/feeds";
import type { GeoEvent, RawItem } from "@/lib/types";
import { contradicts, disputeLine, wireBoard, WIRES } from "@/lib/wire-board";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

function raw(outlet: string, title: string, hours = 1): RawItem {
  return {
    title,
    url: `https://example.test/${encodeURIComponent(outlet)}/${encodeURIComponent(title)}`,
    seenAt: ago(hours),
    outlet,
    outletCountry: null,
    outletClass: "wire",
    language: "en",
    layer: "political",
    locationName: null,
    lat: null,
    lon: null,
    countryIso3: null,
    datasetAlert: false,
  };
}

async function deskOf(...items: RawItem[]): Promise<GeoEvent[]> {
  return (await buildDesk(items, [], NOW)).deskOf;
}
const find = (pool: GeoEvent[], title: string) => pool.find((event) => event.title === title)!;
const heard = (event: GeoEvent, pool: GeoEvent[]) =>
  Object.fromEntries(wireBoard(event, pool).slots.filter((slot) => slot.lines.length > 0).map((slot) => [slot.outlet, slot.lines.map((line) => line.title)]));

describe("wires side by side", () => {
  it("compares only wires Datum already reads", () => {
    const read = new Set(FEEDS.map((feed) => feed.outlet));
    for (const wire of WIRES) expect(read.has(wire), wire).toBe(true);
    expect([...WIRES]).toEqual([...WIRES].sort());
  });

  it("gives every wire one slot, each with its own headline, and leaves the others silent", async () => {
    const bbc = "Missile strike on Kyiv kills five people, mayor says";
    const ap = "Missile strike on Kyiv kills five people, the mayor says today";
    const reuters = "Missile strike on Kyiv kills five people, officials say";
    const pool = await deskOf(raw("BBC News", bbc, 3), raw("Associated Press", ap, 2), raw("Reuters", reuters, 1), raw("The Guardian", bbc, 1));
    const board = wireBoard(find(pool, bbc), pool);
    expect(board.slots.map((slot) => slot.outlet)).toEqual([...WIRES]);
    // The AP row was folded into the BBC row as a near-duplicate; its own words survive.
    expect(heard(find(pool, bbc), pool)).toEqual({ "Associated Press": [ap], "BBC News": [bbc], Reuters: [reuters] });
    expect(board.carrying).toBe(3);
    expect(board.disputed).toBeNull();
  });

  it("repeats no title in the payload when a source has the row's own", async () => {
    const [event] = await deskOf(raw("Reuters", "Missile strike on Kyiv kills five people"));
    expect(JSON.parse(JSON.stringify(event!.sources[0]))).not.toHaveProperty("title");
  });

  it("marks a story disputed when another wire carries the denial, from either side", async () => {
    const report = "Missile strike on Kyiv kills five";
    const denial = "Russia denies missile strike on Kyiv";
    const pool = await deskOf(raw("BBC News", report, 2), raw("TASS", denial, 1));
    for (const title of [report, denial]) {
      const board = wireBoard(find(pool, title), pool);
      expect(board.disputed).toEqual({ denier: "TASS", reporter: "BBC News" });
      expect(disputeLine(board)).toBe("Disputed: TASS carries a denial of what BBC News reports.");
      expect(board.carrying).toBe(1);
      expect(board.slots.find((slot) => slot.outlet === "TASS")!.lines).toMatchObject([{ title: denial, denies: true }]);
      expect(board.slots.find((slot) => slot.outlet === "BBC News")!.lines).toMatchObject([{ title: report, denies: false }]);
    }
  });

  it("never marks two stories that only share a place", async () => {
    const panda = "China opens new panda base";
    const pool = await deskOf(raw("BBC News", panda), raw("Reuters", "China exports rise in November"), raw("TASS", "China denies visa to reporter"));
    const board = wireBoard(find(pool, panda), pool);
    expect(board.disputed).toBeNull();
    expect(heard(find(pool, panda), pool)).toEqual({ "BBC News": [panda] });
  });

  it("needs two wires, and both within 12 hours", async () => {
    const report = "Missile strike on Kyiv kills five";
    const denial = "Russia denies missile strike on Kyiv";
    for (const items of [
      [raw("BBC News", report, 2), raw("BBC News", denial, 1)],
      [raw("BBC News", report, 2), raw("The Guardian", denial, 1)],
      [raw("BBC News", report, 15), raw("TASS", denial, 1)],
    ]) {
      const pool = await deskOf(...items);
      expect(wireBoard(find(pool, report), pool).disputed).toBeNull();
    }
  });
});

describe("contradicts", () => {
  it.each([
    ["Russia denies missile strike on Kyiv", "Missile strike on Kyiv kills five"],
    ["Kremlin denies striking Kyiv hospital", "Russian missiles struck Kyiv hospital, killing 20"],
    ["Israel denies Gaza hospital strike", "Israeli strike on Gaza hospital kills 12"],
    ["Israel denies killing journalists in Gaza", "Israeli strike kills journalists in Gaza"],
    ["Iran rejects claims of attack on tanker near Oman", "US says Iran attacked tanker near Oman"],
  ])("yes: %s / %s", (denial, report) => {
    expect(contradicts(denial, report)).toBe(true);
    expect(contradicts(report, denial)).toBe(false);
  });

  it.each([
    // Not a denial of fact: something is withheld, or nobody denies yet.
    ["Israel denies Gaza aid entry", "Aid entry to Gaza resumes"],
    ["US denies strike missiles to Ukraine", "US sends strike missiles to Ukraine"],
    ["Russia to deny missile strike on Kyiv", "Missile strike on Kyiv kills five"],
    ["Palestinians denied food after strike on Gaza", "Strike on Gaza kills ten"],
    // Denies a detail, not the event.
    ["Russia denies targeting civilians in Kyiv strike", "Missile strike on Kyiv kills five"],
    ["Russia denies missile strike on Kyiv was deliberate", "Missile strike on Kyiv kills five"],
    ["Russia denies killing 20 in Kyiv strike", "Strike on Kyiv kills five"],
    // The other way round, somewhere else, or somebody else.
    ["Israel denies attack on Iran", "Iran attack on Israel kills three"],
    ["Israel denies attack on Iran", "Attack on Israel by Iran kills three"],
    ["Ukraine denies strike on Russia", "Russia strike on Ukraine kills five"],
    ["Israel denies strike on hospital", "Strike on hospital in Sudan kills 20"],
    ["Iran denies attack on tanker near Oman", "Houthis claim attack on tanker near Oman"],
    ["Iran denies attack on tanker near Oman", "Attack on tanker near Oman by Houthis kills two"],
    // The other headline does not say it happened.
    ["Russia denies missile strike on Kyiv", "Kyiv braces for missile strike on Kyiv power grid"],
    ["Russia denies missile strike on Kyiv", "No missile strike on Kyiv overnight, mayor says"],
    ["Russia denies missile strike on Kyiv", "Was there a missile strike on Kyiv?"],
    ["Russia denies missile strike on Kyiv", "Russia threatens missile strike on Kyiv"],
    ["Russia denies missile strike on Kyiv", "Moscow denies missile strike on Kyiv"],
    ["Iran denies plan to strike Israel", "Iran to strike Israel within days"],
    // Diplomacy is never called disputed.
    ["Iran denies nuclear talks with US", "Iran and US hold nuclear talks"],
    ["China opens new panda base", "China exports rise"],
  ])("no: %s / %s", (denial, report) => {
    expect(contradicts(denial, report)).toBe(false);
  });
});
