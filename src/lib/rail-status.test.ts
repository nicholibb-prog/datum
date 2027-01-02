import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { emptyPanelReason, failureLine, sourceStatus } from "@/lib/rail-status";

const base = {
  windowCount: 0,
  visibleCount: 0,
  filtered: false,
  phase: "settled" as const,
  parsed: 0,
  pending: [] as string[],
  failed: [] as { label: string; error: string | null }[],
};

const failed = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ label: `Feed ${index + 1}`, error: "429" }));

describe("sourceStatus — an empty rail never misreports why", () => {
  // W05-1: settled + zero failures means every source answered. The old copy
  // said "No listed source has answered yet", which was false.
  it("says every source answered when settled with no failures and no rows", () => {
    const line = sourceStatus({ phase: "settled", parsed: 0, pending: [], failed: [] });
    expect(line).toBe("Every listed source answered, and none carried an item for this window. The desk will try again.");
    expect(line).not.toContain("has answered yet");
  });

  it("keeps the failure names when settled with failures", () => {
    const line = sourceStatus({ phase: "settled", parsed: 0, pending: [], failed: failed(2) });
    expect(line).toContain("Feed 1 (429)");
    expect(line).toContain("Feed 2 (429)");
  });

  // W05-3: a first fetch used to name only the pending feeds, hiding that some
  // had already failed.
  it("names failures that already happened while still fetching", () => {
    const line = sourceStatus({ phase: "fetching", parsed: 0, pending: ["Wire", "MOFA"], failed: failed(3) });
    expect(line).toContain("Fetching Wire, MOFA.");
    expect(line).toContain("3 sources have already failed.");
  });

  it("does not claim a failure count when nothing has failed", () => {
    const line = sourceStatus({ phase: "fetching", parsed: 0, pending: ["Wire"], failed: [] });
    expect(line).toBe("Fetching Wire.");
  });

  // W05-5: four names is not the whole list when there are more failures.
  it("counts the failures it does not name", () => {
    const line = sourceStatus({ phase: "settled", parsed: 0, pending: [], failed: failed(9) });
    expect(line).toContain("Feed 4 (429)");
    expect(line).not.toContain("Feed 5 (429)");
    expect(line).toContain("and 5 more");
  });
});

describe("emptyPanelReason — empty vs filtered vs physical", () => {
  it("explains a filtered-to-nothing rail without blaming the window", () => {
    expect(emptyPanelReason({ ...base, windowCount: 40, parsed: 40, filtered: true })).toBe(
      "Zero rows match this desk, title, or must-see filter. The window itself is not empty.",
    );
  });

  // W05-2: physical rows are rendered in the same rail, so the political list
  // being empty is not the rail being empty.
  it("does not claim no headlines arrived while physical rows are on screen", () => {
    const reason = emptyPanelReason({ ...base, windowCount: 40, visiblePhysical: 3, parsed: 40 });
    expect(reason).toBe("No political item matches this view. Physical items are listed below.");
    expect(reason).not.toContain("None matched a desk or a material rule");
  });

  it("still reports the real empty state when nothing is on screen", () => {
    expect(emptyPanelReason({ ...base, parsed: 12 })).toBe(
      "12 headlines arrived. None matched a desk or a material rule. The desk will try again.",
    );
  });

  it("returns null whenever a political row is visible", () => {
    expect(emptyPanelReason({ ...base, visibleCount: 1, windowCount: 1, parsed: 1 })).toBeNull();
  });
});

describe("failureLine — the copy matches where it is rendered", () => {
  // W05-4: this line is rendered in the masthead; "Rows below" was never true.
  it("points at the rail, not at rows below the line", () => {
    const line = failureLine([{ label: "Wire", error: "403" }]);
    expect(line).toBe("1 source failed: Wire (403). Rows on the rail are from sources that answered.");
    expect(line).not.toContain("below");
  });

  it("pluralises only when more than one source failed (X02-5)", () => {
    const line = failureLine([
      { label: "Wire", error: "403" },
      { label: "Paper", error: "429" },
    ]);
    expect(line).toBe("2 sources failed: Wire (403); Paper (429). Rows on the rail are from sources that answered.");
  });

  it("says nothing when no source failed", () => {
    expect(failureLine([])).toBeNull();
  });
});

describe("rail block wiring", () => {
  // The caller passes the rendered row counts; the physical count is what makes
  // W05-2 true on screen, and the reason is announced as status text.
  it("feeds the physical count and announces the empty reason", () => {
    const source = readFileSync(new URL("../components/dashboard.tsx", import.meta.url), "utf8");
    expect(source).toContain("visiblePhysical: physicalRows.length");
    expect(source).toContain('<p className="empty" role="status">');
  });
});
