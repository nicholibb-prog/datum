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

  it("the pass line names a lane that is down, in words", () => {
    const line = passLine({
      newRows: 808,
      heldByLedger: 0,
      sortedLocally: 24,
      cloudAnswered: 0,
      cloud: { ran: true, calls: 1, failure: { kind: "billing", detail: "HTTP 402" }, budgetSpent: false, spentTodayUsd: 0.0417, budgetUsd: 0.1 },
      local: { ran: true, model: "okkin-lite:latest", calls: 1, failure: null },
      waiting: 784,
      deferred: 508,
      keptPrivate: 0,
      answers: new Map(),
      mode: "cloud+okkin-fallback",
      tookMs: 9_000,
    } satisfies LaneResult);
    expect(line).toContain('cloud-down="The cloud model is out of credit"');
    expect(line).not.toContain("local-down");
    expect(line).toContain("spent=0.0417/0.10");
  });
});
