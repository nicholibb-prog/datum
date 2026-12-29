import { describe, expect, it } from "vitest";

import {
  emptyPanelReason,
  failureLine,
  globeNote,
  ledgerLine,
  sourceStatus,
  type FeedFailure,
} from "@/lib/rail-status";

/**
 * T04 (mutation gap): `rail-status.test.ts` covered `sourceStatus` for the two
 * and three-failure cases. `globeNote` and `ledgerLine` were never executed at
 * all (18 NoCoverage mutants), and the list-truncation boundaries ("and N
 * more", "sources have failed" singular) were unasserted. Every branch below is
 * one surviving or uncovered mutant.
 */
const feed = (label: string, error: string | null = "429"): FeedFailure => ({ label, error });
const feeds = (count: number): FeedFailure[] => Array.from({ length: count }, (_, i) => feed(`Feed ${i + 1}`));

describe("sourceStatus — list truncation and plural forms", () => {
  it("says '1 source has failed' for a single failure", () => {
    const line = sourceStatus({ phase: "fetching", parsed: 0, pending: ["Wire"], failed: [feed("Wire")] });
    expect(line).toContain("1 source has already failed.");
  });

  it("names at most four pending feeds and counts the rest", () => {
    const pending = ["A", "B", "C", "D", "E", "F"];
    const line = sourceStatus({ phase: "fetching", parsed: 0, pending, failed: [] });
    expect(line).toBe("Fetching A, B, C, D, and 2 more.");
  });

  it("names at most four failures and counts the rest", () => {
    const line = sourceStatus({ phase: "settled", parsed: 0, pending: [], failed: feeds(6) });
    expect(line).toContain("Feed 1 (429); Feed 2 (429); Feed 3 (429); Feed 4 (429); and 2 more");
  });

  it("falls back to 'failed' when a failure carries no error text", () => {
    const line = sourceStatus({ phase: "settled", parsed: 0, pending: [], failed: [feed("Wire", null)] });
    expect(line).toContain("Wire (failed)");
  });

  it("says nothing when rows parsed", () => {
    expect(sourceStatus({ phase: "settled", parsed: 7, pending: [], failed: [] })).toBe("");
  });

  it("names the empty fetching rail with no pending feeds at all", () => {
    const line = sourceStatus({ phase: "fetching", parsed: 0, pending: [], failed: [] });
    expect(line).toBe("Fetching the listed sources. The rail stays empty until one answers.");
  });
});

describe("emptyPanelReason", () => {
  const base = {
    windowCount: 0,
    visibleCount: 0,
    filtered: false,
    phase: "settled" as const,
    parsed: 0,
    pending: [] as string[],
    failed: [] as FeedFailure[],
  };

  it("is null when political rows are visible", () => {
    expect(emptyPanelReason({ ...base, visibleCount: 3 })).toBeNull();
  });

  it("points at the physical rows instead of claiming no headlines", () => {
    expect(emptyPanelReason({ ...base, visiblePhysical: 2 })).toBe(
      "No political item matches this view. Physical items are listed below.",
    );
  });

  it("names a filter that matched nothing in a non-empty window", () => {
    expect(emptyPanelReason({ ...base, filtered: true, windowCount: 12 })).toBe(
      "Zero rows match this desk, title, or must-see filter. The window itself is not empty.",
    );
  });

  it("does not blame the filter when the window is empty", () => {
    expect(emptyPanelReason({ ...base, filtered: true, windowCount: 0 })).not.toContain("window itself is not empty");
  });

  it("reports headlines that matched no rule, naming a failure", () => {
    const line = emptyPanelReason({ ...base, parsed: 9, failed: [feed("Wire")] });
    expect(line).toContain("9 headlines arrived. None matched a desk or a material rule.");
    expect(line).toContain("1 sources failed, including Wire.");
  });

  it("reports headlines that matched no rule with no failures", () => {
    const line = emptyPanelReason({ ...base, parsed: 4 });
    expect(line).toBe("4 headlines arrived. None matched a desk or a material rule. The desk will try again.");
  });
});

describe("globeNote", () => {
  it("is silent once a country is marked", () => {
    expect(globeNote({ political: 0, marked: 1, phase: "fetching" })).toBeNull();
  });

  it("distinguishes fetching from a settled empty rail", () => {
    expect(globeNote({ political: 0, marked: 0, phase: "fetching" })).toBe(
      "No country is highlighted yet. The desk is still fetching, and a highlight is a country named in a headline.",
    );
    expect(globeNote({ political: 0, marked: 0, phase: "settled" })).toBe(
      "No country is highlighted. The rail has no headline that names a country.",
    );
  });

  it("says the headlines name no country when rows exist", () => {
    expect(globeNote({ political: 5, marked: 0, phase: "settled" })).toBe(
      "No country is highlighted. The headlines on the rail do not name a country.",
    );
    // Rows on a fetching desk still take the settled wording: rows exist.
    expect(globeNote({ political: 5, marked: 0, phase: "fetching" })).toBe(
      "No country is highlighted. The headlines on the rail do not name a country.",
    );
  });
});

describe("failureLine", () => {
  it("is null with no failures", () => {
    expect(failureLine([])).toBeNull();
  });

  it("uses the singular for one source and names the error", () => {
    expect(failureLine([feed("Wire")])).toBe(
      "1 source failed: Wire (429). Rows on the rail are from sources that answered.",
    );
  });

  it("names at most three sources", () => {
    const line = failureLine(feeds(5));
    expect(line).toContain("5 sources failed: Feed 1 (429); Feed 2 (429); Feed 3 (429).");
    expect(line).not.toContain("Feed 4");
  });
});

describe("ledgerLine accounts for every parsed item", () => {
  const base = { ingested: 10, shown: 7, duplicates: 1, rejected: 2, reconciled: true };

  it("says nothing has arrived yet at zero ingested", () => {
    expect(ledgerLine({ ...base, ingested: 0 })).toBe("No item has arrived yet.");
  });

  it("prints the totals and the per-reason tail", () => {
    expect(ledgerLine({ ...base, byReason: { reported_fatalities: 2, not_geopolitical: 2 } })).toBe(
      "10 arrived: 7 shown, 1 duplicates, 2 non-geopolitical (reported_fatalities 2).",
    );
  });

  it("omits the not_geopolitical reason from the tail", () => {
    const line = ledgerLine({ ...base, byReason: { not_geopolitical: 2 } });
    expect(line).not.toContain("not_geopolitical");
    expect(line).not.toContain("(");
  });

  it("flags totals that do not balance", () => {
    expect(ledgerLine({ ...base, reconciled: false })).toContain("Account totals do not balance.");
  });

  it("names what the rail cap held back, and stays quiet at zero", () => {
    expect(ledgerLine({ ...base, rail: { cap: 100, kept: 100, held: 12 } })).toContain(
      "100 on the rail; 12 held by the 100-item cap.",
    );
    expect(ledgerLine({ ...base, rail: { cap: 100, kept: 7, held: 0 } })).not.toContain("held by the");
  });
});
