import { describe, expect, it } from "vitest";

import { drainDelayMs, GEO_DRAIN_MIN_MS, passFullShare } from "@/lib/triage-drain";
import { geoBatchTimeoutMs } from "@/lib/triage-lane-config";

/**
 * geo-t2560: the two knobs that left 102 rows at a 23.6 min p95 on
 * 2026-11-24 (data/datum-user.log: a 808-row pass took 594817 ms and answered
 * 358 rows on DeepSeek; 45 s of that row's wait was its batch restarting).
 */
describe("geo-t2560 drain delay", () => {
  it("keeps the full interval when no batch ran out of time", () => {
    expect(passFullShare({ full: 0, calls: 40 })).toBe(0);
    expect(drainDelayMs(240_000, passFullShare({ full: 0, calls: 40 }))).toBe(240_000);
    expect(passFullShare({ calls: 0 })).toBe(0);
  });

  it("moves the next pass earlier in proportion to the wasted batches", () => {
    expect(drainDelayMs(240_000, passFullShare({ full: 1, calls: 4 }))).toBe(180_000);
    expect(drainDelayMs(240_000, passFullShare({ full: 4, calls: 4 }))).toBe(GEO_DRAIN_MIN_MS);
    expect(drainDelayMs(240_000, 5)).toBe(GEO_DRAIN_MIN_MS);
    expect(drainDelayMs(240_000, -1)).toBe(240_000);
  });
});

describe("geo-t2560 Okkin batch timeout", () => {
  it("gives a full 24-row batch 126 s, not the fixed 120 s that cut it off", () => {
    expect(geoBatchTimeoutMs(24, {})).toBe(126_000);
    expect(geoBatchTimeoutMs(1, {})).toBe(60_000);
    expect(geoBatchTimeoutMs(24, { OKKIN_TIMEOUT_PER_ROW_MS: "50000" })).toBeLessThanOrEqual(300_000);
    // Still bounded: a dead model cannot hold a pass forever.
    expect(geoBatchTimeoutMs(24, { OKKIN_TIMEOUT_PER_ROW_MS: "8000" })).toBe(222_000);
  });
});
