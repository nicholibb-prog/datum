import { beforeEach, describe, expect, it } from "vitest";

import { assemble, resetPermanent } from "@/lib/assemble";
import { seedRawItems } from "@/lib/seed-fixture";
import type { RawItem } from "@/lib/types";

// geo-fix2 (t2390u/t2395u): the rail must never show a future-dated row.
// The Jerusalem Post carried stamps ~15 min ahead of the snapshot clock on
// 2026-11-16 and sorted above every live row.

const NOW = Date.UTC(2026, 10, 16, 1, 30, 0); // 2026-11-16T01:30:00Z

// B8/51/158: the prepared set is memoised per row list, so a test that changes
// a stamp on the same rows must start from a cold stage.
beforeEach(() => {
  resetPermanent();
  
});

/** Real seed rows (they satisfy locate/pins) with one stamp forced. */
function rowsAt(seenAt: string): RawItem[] {
  return seedRawItems(NOW).map((row) => ({ ...row, seenAt }));
}

describe("rail future clamp", () => {
  it("clamps a stamp ahead of the snapshot clock to now", async () => {
    const future = new Date(NOW + 15 * 60_000).toISOString();
    const events = await assemble(rowsAt(future), [], NOW);
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) expect(e.seenAt).toBe(new Date(NOW).toISOString());
  });

  it("leaves past and present stamps untouched", async () => {
    const past = new Date(NOW - 60 * 60_000).toISOString();
    const events = await assemble(rowsAt(past), [], NOW);
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) expect(e.seenAt).toBe(past);
  });

  it("never sorts a clamped row above the clock", async () => {
    const events = await assemble(rowsAt(new Date(NOW + 900_000).toISOString()), [], NOW);
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) expect(Date.parse(e.seenAt)).toBeLessThanOrEqual(NOW);
  });
});
