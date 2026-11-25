import { describe, expect, it } from "vitest";

import type { LaneResult } from "@/lib/triage-lane-run";
import { itemsPerMinute, passLine } from "@/lib/triage-pass";

/**
 * B7/148: the status route reported "808 rows per minute" for a 9.9-minute
 * pass because it echoed the row count. The rate is rows / minutes.
 */
describe("B7/148 items per minute", () => {
  it("is a rate, not a count", () => {
    expect(itemsPerMinute(808, 594_817)).toBe(81.5);
    expect(itemsPerMinute(24, 60_000)).toBe(24);
    expect(itemsPerMinute(0, 1000)).toBe(0);
    expect(itemsPerMinute(5, 0)).toBe(0);
  });

  it("the pass line says how many Okkin batches answered nothing", () => {
    const line = passLine({
      okkin: { model: "okkin-lite:latest", calls: 34 },
      newRows: 808,
      heldByLedger: 0,
      sortedLocally: 808,
      escalated: 358,
      deepseekAnswered: 358,
      deepseek: { calls: 15, spentTodayUsd: 0.0417, budgetUsd: 0.1 },
      waiting: 0,
      failedBatches: 2,
      failedRows: 48,
      tookMs: 594_817,
    } as unknown as LaneResult);
    expect(line).toContain("failedBatches=2 failedRows=48");
    expect(line).toContain("spent=0.0417/0.10");
  });
});
