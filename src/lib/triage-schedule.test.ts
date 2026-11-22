/**
 * t2548: pass interval and freshness tests.
 *
 * Before: the pass timer kicked every 5 s (OKKIN_KICK_MS) and a drain could
 * start a new 1,500-row pass every minute. Now a pass is due once per
 * TRIAGE_PASS_INTERVAL_MS (15 min), clamped under the 20 min freshness goal.
 */
import { describe, expect, it } from "vitest";

import { nextPassAt, passDue, passSchedule, withinFreshness } from "@/lib/triage-schedule";
import {
  TRIAGE_FRESHNESS_GOAL_MS,
  TRIAGE_PASS_INTERVAL_DEFAULT_MS,
  TRIAGE_PASS_INTERVAL_MAX_MS,
  passIntervalMs,
} from "@/lib/triage-lane-config";
import { OKKIN_KICK_MS } from "@/lib/cache";

const MIN = 60_000;

describe("t2548 pass interval", () => {
  it("runs a pass every 15 minutes by default, under the 20 minute freshness goal", () => {
    expect(passIntervalMs({})).toBe(15 * MIN);
    expect(TRIAGE_PASS_INTERVAL_DEFAULT_MS).toBe(15 * MIN);
    expect(passIntervalMs({})).toBeLessThan(TRIAGE_FRESHNESS_GOAL_MS);
  });

  it("is configurable but can never be set past 19 minutes", () => {
    expect(passIntervalMs({ TRIAGE_PASS_INTERVAL_MS: String(5 * MIN) })).toBe(5 * MIN);
    expect(passIntervalMs({ TRIAGE_PASS_INTERVAL_MS: "60000" })).toBe(1 * MIN);
    // 45 min is clamped to the 19 min ceiling, not honoured.
    expect(passIntervalMs({ TRIAGE_PASS_INTERVAL_MS: String(45 * MIN) })).toBe(TRIAGE_PASS_INTERVAL_MAX_MS);
    expect(TRIAGE_PASS_INTERVAL_MAX_MS).toBe(19 * MIN);
    expect(TRIAGE_PASS_INTERVAL_MAX_MS).toBeLessThan(TRIAGE_FRESHNESS_GOAL_MS);
    // Garbage falls back to the default.
    expect(passIntervalMs({ TRIAGE_PASS_INTERVAL_MS: "soon" })).toBe(15 * MIN);
    expect(withinFreshness(45 * MIN, TRIAGE_FRESHNESS_GOAL_MS)).toBe(false);
  });

  it("schedules the next pass one interval after the last, minus the 1 min slack", () => {
    const t0 = 1_000_000_000_000;
    const schedule = passSchedule(15 * MIN);
    expect(schedule.maxWaitMs).toBe(15 * MIN);
    expect(schedule.passesPerHour).toBe(4);
    expect(nextPassAt(null, 15 * MIN, t0)).toBe(t0);
    expect(nextPassAt(t0, 15 * MIN, t0 + 1000)).toBe(t0 + 14 * MIN);
    expect(passDue(t0, 15 * MIN, t0 + 13 * MIN)).toBe(false);
    expect(passDue(t0, 15 * MIN, t0 + 14 * MIN)).toBe(true);
    // A long stall does not schedule a burst of catch-up passes.
    expect(nextPassAt(t0, 15 * MIN, t0 + 60 * MIN)).toBe(t0 + 60 * MIN);
  });

  it("no longer allows a pass every minute (the old 5 s kick)", () => {
    const oldPassesPerHour = Math.ceil(3_600_000 / OKKIN_KICK_MS / 12);
    expect(oldPassesPerHour).toBeGreaterThan(4 * 10);
    expect(passSchedule(passIntervalMs({})).passesPerHour).toBe(4);
  });
});
