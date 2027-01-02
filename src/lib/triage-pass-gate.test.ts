import { describe, expect, it } from "vitest";

import { passIntervalMs } from "@/lib/triage-lane-config";
import { nextPassAt, passDue } from "@/lib/triage-schedule";

const MIN = 60_000;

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
    // t2799u: 1 hour at the 2 h cadence: exactly one pass (at t=0), not 20.
    expect(started.length).toBe(1);
    const next = nextPassAt(started[0]!, interval, t0 + 1_000);
    expect(next - started[0]!).toBe(interval - MIN);
  });

  it("a row fetched just after a pass waits one interval at most", () => {
    const interval = passIntervalMs({});
    const last = 1_800_000_000_000;
    const fetched = last + 1_000; // a second after the pass
    const next = nextPassAt(last, interval, fetched);
    expect(next - fetched).toBeLessThanOrEqual(3 * 60 * MIN);
  });
});
