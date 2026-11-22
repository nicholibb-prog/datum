import { describe, expect, it } from "vitest";

import { passIntervalMs } from "@/lib/triage-lane-config";
import { nextPassAt, passDue } from "@/lib/triage-schedule";

const MIN = 60_000;

/**
 * t2548: the desk's pass gate (cache.ts triagePassDue) is passDue over
 * passIntervalMs. Driven here with explicit timestamps: a pass every 15 min,
 * never the old once-a-minute cadence, and never past the 20 min freshness.
 */
describe("t2548 cache pass gate", () => {
  it("starts one pass per interval, not one per kick", () => {
    const interval = passIntervalMs({});
    const t0 = 1_800_000_000_000;
    let last: number | null = null;
    const started: number[] = [];
    for (let now = t0; now < t0 + 3_600_000; now += 5_000) {
      if (passDue(last, interval, now)) {
        started.push(now);
        last = now;
      }
    }
    // 1 hour at a 15 min cadence with a 1 min slack: 5 passes, not 60.
    expect(started.length).toBe(5);
    expect(started.length).toBeLessThan(6);
    const gaps = started.slice(1).map((at, index) => at - started[index]!);
    for (const gap of gaps) expect(gap).toBe(14 * MIN);
  });

  it("a row fetched just after a pass waits less than 20 min", () => {
    const interval = passIntervalMs({});
    const last = 1_800_000_000_000;
    const fetched = last + 1_000; // a second after the pass
    const next = nextPassAt(last, interval, fetched);
    expect(next - fetched).toBeLessThan(20 * MIN);
    expect(next - fetched).toBeLessThanOrEqual(14 * MIN);
  });
});
