import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { DEFAULT_VIEW, nextDesk, parseStackHash, parseViewSearch, QUERY_MAX, stackHash, viewAfterEscape, viewSearch, viewUrl } from "@/lib/view-state";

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

describe("the view effect writes every change, including the first (W02b)", () => {
  it("writes the first keystroke typed into a bare URL", () => {
    expect(viewUrl("/", "", "", { ...DEFAULT_VIEW, query: "c" }, DESKS)).toBe("/?q=c");
  });

  it("stays quiet when the address bar already matches, so the restore is not an echo", () => {
    expect(viewUrl("/", "", "", DEFAULT_VIEW, DESKS)).toBeNull();
    const view = { ...DEFAULT_VIEW, desk: "sahel", query: "coup" };
    expect(viewUrl("/", viewSearch(view, DESKS), "", view, DESKS)).toBeNull();
  });

  it("writes the search without disturbing the hash, and normalises a stale desk", () => {
    expect(viewUrl("/desk", "", "#nest=x", { ...DEFAULT_VIEW, mustOnly: true }, DESKS)).toBe("/desk?must=1#nest=x");
    expect(viewUrl("/", "?desk=trap", "", DEFAULT_VIEW, DESKS)).toBe("/");
  });

  it("routes the dashboard's view effect through viewUrl instead of skipping its first change", () => {
    const source = readFileSync(new URL("../components/dashboard.tsx", import.meta.url), "utf8");
    expect(source).toContain("viewUrl(window.location.pathname, window.location.search, window.location.hash, view, DESK_IDS)");
    expect(source).not.toContain("wroteView");
  });
});

describe("nest stack in the hash (item 102)", () => {
  const stack = [
    { kind: "region" as const, region: "Africa", focusIso: "MLI" },
    { kind: "country" as const, region: "Africa", iso3: "MLI", name: "Mali" },
    { kind: "event" as const, id: "e1" },
    { kind: "wires" as const, id: "e1" },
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

describe("toolbar reversibility (W02)", () => {
  it("Escape clears a non-empty filter and falls through when the filter is empty", () => {
    const view = { desk: "sahel", query: "coup", mustOnly: true, physical: true };
    // Escape in the filter must clear it, not close the open shell behind it.
    expect(viewAfterEscape(view)).toEqual({ ...view, query: "" });
    expect(viewAfterEscape({ ...DEFAULT_VIEW, query: "  " })).toEqual(DEFAULT_VIEW);
    // Nothing to clear: return null so the shell's Escape still pops a level.
    expect(viewAfterEscape(DEFAULT_VIEW)).toBeNull();
  });

  it("pressing the pressed desk chip releases back to all desks", () => {
    expect(nextDesk("all", "sahel")).toBe("sahel");
    expect(nextDesk("korea", "sahel")).toBe("sahel");
    expect(nextDesk("sahel", "sahel")).toBe("all");
  });

  it("caps a long query before it reaches the URL, so reload shows the same rows", () => {
    const long = { ...DEFAULT_VIEW, query: "x".repeat(QUERY_MAX + 50) };
    const search = viewSearch(long, DESKS);
    expect(search).toContain(`q=${"x".repeat(QUERY_MAX)}`);
    expect(parseViewSearch(search, DESKS).query).toHaveLength(QUERY_MAX);
  });

  it("keeps the desk on a reload even when the caller gives no desk list", () => {
    const view = { ...DEFAULT_VIEW, desk: "sahel", query: "coup" };
    // viewSearch trusts the id when there is no list; parse must agree.
    expect(parseViewSearch(viewSearch(view))).toEqual(view);
  });
});
