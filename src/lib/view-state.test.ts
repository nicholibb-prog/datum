import { describe, expect, it } from "vitest";

import { DEFAULT_VIEW, parseStackHash, parseViewSearch, stackHash, viewSearch } from "@/lib/view-state";

const DESKS = ["ukraine", "sahel"];

describe("view in the URL (item 101)", () => {
  it("writes the default view as an empty query string", () => {
    expect(viewSearch(DEFAULT_VIEW)).toBe("");
  });

  it("round-trips desk, filter and toggles", () => {
    const view = { desk: "sahel", query: "coup", mustOnly: true, physical: true };
    const search = viewSearch(view, DESKS);
    expect(search).toContain("desk=sahel");
    expect(parseViewSearch(search, DESKS)).toEqual(view);
  });

  it("ignores an unknown desk and a hand-edited mega query", () => {
    expect(parseViewSearch("?desk=trap", DESKS).desk).toBe("all");
    expect(parseViewSearch(`?q=${"x".repeat(500)}`, DESKS).query).toHaveLength(200);
    expect(parseViewSearch("?must=0&physical=1", DESKS)).toEqual({ ...DEFAULT_VIEW, physical: true });
  });

  it("degrades to the default view on a broken query string", () => {
    expect(parseViewSearch("??=&=", DESKS)).toEqual(DEFAULT_VIEW);
  });
});

describe("nest stack in the hash (item 102)", () => {
  const stack = [
    { kind: "region" as const, region: "Africa", focusIso: "MLI" },
    { kind: "country" as const, region: "Africa", iso3: "MLI", name: "Mali" },
    { kind: "event" as const, id: "e1" },
  ];

  it("round-trips a stack through the hash", () => {
    expect(parseStackHash(stackHash(stack), new Set(["e1"]))).toEqual(stack);
    expect(stackHash([])).toBe("");
    expect(parseStackHash("", new Set())).toEqual([]);
  });

  it("drops a shell whose row has vanished, and everything sealed behind it", () => {
    // The region and the country still exist; only the record is gone.
    expect(parseStackHash(stackHash(stack), new Set())).toEqual(stack.slice(0, 2));
  });

  it("rejects malformed, foreign and oversized input without throwing", () => {
    expect(parseStackHash("#nest=not-json", new Set())).toEqual([]);
    expect(parseStackHash("#nest=%7B%7D", new Set())).toEqual([]);
    expect(parseStackHash("#other=1", new Set())).toEqual([]);
    expect(parseStackHash(`#nest=${encodeURIComponent(JSON.stringify([{ kind: "event" }]))}`, new Set())).toEqual([]);
    const long = [
      { kind: "region", region: "Africa", focusIso: null },
      ...Array.from({ length: 20 }, (_, index) => ({ kind: "event", id: `e${index}` })),
    ];
    expect(parseStackHash(`#nest=${encodeURIComponent(JSON.stringify(long))}`, new Set(long.map((row) => (("id" in row) ? row.id : ""))))).toHaveLength(6);
  });

  it("refuses a record shell at the bottom of the stack", () => {
    const orphan = [{ kind: "event" as const, id: "e1" }];
    expect(parseStackHash(stackHash(orphan), new Set(["e1"]))).toEqual([]);
  });
});
