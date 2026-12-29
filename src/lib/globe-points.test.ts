import { describe, expect, it } from "vitest";

import { indexByFeature, mergeMark, pinShortlist, pinStackFor, stackPick, stackPoints } from "@/lib/globe-points";
import type { GeoEvent } from "@/lib/types";

const point = (id: string, lat: number, lng: number, mustSee = false) => ({ id, lat, lng, mustSee });

describe("stackPoints", () => {
  it("collapses identical coordinates and keeps must-see visible", () => {
    const stacked = stackPoints([point("a", 35.7, 51.4), point("b", 35.7, 51.4, true), point("c", 49.0, 31.0)]);
    expect(stacked).toHaveLength(2);
    expect(stacked[0].count).toBe(2);
    expect(stacked[0].mustSee).toBe(true);
    expect(stacked[0].ids).toEqual(["a", "b"]);
    expect(stacked[1].count).toBe(1);
  });

  it("groups neighbours inside one cell and splits across cells", () => {
    // Cell 0.75: floor(10.1/0.75)=13, floor(10.6/0.75)=14, so only the first
    // pair shares both cells; 21.0/0.75=28 rolls to the next column.
    const stacked = stackPoints([point("a", 10.1, 20.1), point("b", 10.2, 20.2), point("c", 10.2, 21.0)]);
    expect(stacked.map((entry) => entry.count)).toEqual([2, 1]);
  });

  it("drops impossible coordinates instead of drawing them", () => {
    // t2469: (0,0) is the null fix GDELT blank places arrive as, not a point.
    const stacked = stackPoints([point("x", Number.NaN, 3), point("y", 120, 3), point("z", 0, 200), point("ok", 0, 0)]);
    expect(stacked).toHaveLength(0);
  });

  it("keeps a real fix on the equator or the prime meridian", () => {
    const stacked = stackPoints([point("eq", 0, 12.5), point("pm", 48.85, 0)]);
    expect(stacked.map((entry) => entry.x.id).sort()).toEqual(["eq", "pm"]);
  });

  it("places a collapsed stack at the mean of its pins", () => {
    const stacked = stackPoints([point("a", 10.1, 20.1), point("b", 10.5, 20.4)], 1);
    expect(stacked).toHaveLength(1);
    expect(stacked[0].x.lat).toBeCloseTo(10.3, 6);
    expect(stacked[0].x.lng).toBeCloseTo(20.25, 6);
    expect(stacked[0].count).toBe(2);
  });

  it("keeps exact-coordinate grouping when the cell is zero", () => {
    const stacked = stackPoints([point("a", 1.0001, 2), point("b", 1.0002, 2)], 0);
    expect(stacked).toHaveLength(2);
  });
});

describe("pinShortlist", () => {
  const stack = (id: string, count: number, mustSee = false) => ({ x: point(id, 1, 1), count, mustSee, ids: [id] });

  it("keeps a must-see place on the chip row even when ten ordinary ones came first", () => {
    const ordinary = Array.from({ length: 12 }, (_, i) => stack(`o${i}`, 1));
    const chips = pinShortlist([...ordinary, stack("sealed", 1, true)], 10);
    expect(chips).toHaveLength(10);
    expect(chips[0].x.id).toBe("sealed");
    expect(chips.filter((entry) => entry.mustSee)).toHaveLength(1);
  });

  it("orders the rest by stack size, then by id so renders do not shuffle", () => {
    const chips = pinShortlist([stack("b", 2), stack("a", 2), stack("big", 9)], 3);
    expect(chips.map((entry) => entry.x.id)).toEqual(["big", "a", "b"]);
  });

  it("never returns more than the room it was given", () => {
    const all = [stack("a", 1), stack("b", 1), stack("c", 1)];
    expect(pinShortlist(all, 0)).toEqual([]);
    expect(pinShortlist(all, Number.NaN)).toEqual([]);
    expect(pinShortlist(all, 2.9)).toHaveLength(2);
    expect(pinShortlist(all, 99)).toHaveLength(3);
  });
});

describe("indexByFeature", () => {  it("returns the same shape object for repeated lookups", () => {
    const a = { feature: { id: 1 }, iso3: "AAA", name: "A" };
    const b = { feature: { id: 2 }, iso3: "BBB", name: "B" };
    const index = indexByFeature([a, b]);
    expect(index.get(a.feature)).toBe(a);
    expect(index.get({ id: 3 })).toBeUndefined();
  });
});

describe("stackPick", () => {
  const rows = [
    { id: "new", mustSee: false },
    { id: "sealed", mustSee: true },
  ] as unknown as GeoEvent[];
  const stack = { x: point("a", 0, 0), count: 2, mustSee: true, ids: ["new", "sealed"] };

  it("opens the must-see member first", () => {
    expect(stackPick(stack, rows)?.id).toBe("sealed");
  });

  it("falls back to the first id, then to null", () => {
    expect(stackPick({ ...stack, mustSee: false, ids: ["new"] }, rows)?.id).toBe("new");
    expect(stackPick({ ...stack, ids: ["gone"] }, rows)).toBeNull();
  });
});

describe("mergeMark", () => {
  it("never lets a plain event overwrite a must-see highlight", () => {
    const marked: Record<string, "event" | "must"> = {};
    mergeMark(marked, "IRN", false);
    mergeMark(marked, "IRN", true);
    mergeMark(marked, "IRN", false);
    expect(marked.IRN).toBe("must");
  });
});

describe("pinStackFor", () => {
  const regionOf = (iso3: string | null) => (iso3 === "IRN" ? "West Asia" : null) ?? undefined;
  const countryName = (iso3: string) => (iso3 === "IRN" ? "Iran" : iso3);

  it("builds region then country from the named country", () => {
    expect(pinStackFor({ countryIso3: "IRN", mentionedIso3: [] }, regionOf, countryName)).toEqual({
      region: "West Asia",
      country: { iso3: "IRN", name: "Iran" },
    });
  });

  it("falls back to the first mentioned country and to Unlisted", () => {
    expect(pinStackFor({ countryIso3: null, mentionedIso3: ["IRN"] }, regionOf, countryName)?.country?.iso3).toBe("IRN");
    expect(pinStackFor({ countryIso3: null, mentionedIso3: [] }, regionOf, countryName)).toEqual({ region: "Unlisted", country: null });
  });

  it("returns null for a missing event", () => {
    expect(pinStackFor(undefined, regionOf, countryName)).toBeNull();
  });
});
