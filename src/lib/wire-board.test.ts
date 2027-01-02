import { describe, expect, it } from "vitest";

import { buildDesk } from "@/lib/assemble";
import { FEEDS } from "@/lib/feeds";
import type { GeoEvent, RawItem } from "@/lib/types";
import { wireBoard, WIRES } from "@/lib/wire-board";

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
const heard = (event: GeoEvent) =>
  Object.fromEntries(wireBoard(event).slots.filter((slot) => slot.lines.length > 0).map((slot) => [slot.outlet, slot.lines.map((line) => line.title)]));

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
    const board = wireBoard(find(pool, bbc));
    expect(board.slots.map((slot) => slot.outlet)).toEqual([...WIRES]);
    // The AP row was folded into the BBC row as a near-duplicate; its own words survive.
    expect(heard(find(pool, bbc))).toEqual({ "Associated Press": [ap], "BBC News": [bbc], Reuters: [reuters] });
    expect(board.carrying).toBe(3);
  });

  it("repeats no title in the payload when a source has the row's own", async () => {
    const [event] = await deskOf(raw("Reuters", "Missile strike on Kyiv kills five people"));
    expect(JSON.parse(JSON.stringify(event!.sources[0]))).not.toHaveProperty("title");
  });

  it("leaves out a story that only shares a place", async () => {
    const panda = "China opens new panda base";
    const pool = await deskOf(raw("BBC News", panda), raw("Reuters", "China exports rise in November"));
    expect(heard(find(pool, panda))).toEqual({ "BBC News": [panda] });
  });
});
