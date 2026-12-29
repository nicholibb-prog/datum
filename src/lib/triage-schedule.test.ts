/**
 * t2548 / geo-t2560: pass interval and freshness tests.
 *
 * Before: the pass timer kicked every 5 s (OKKIN_KICK_MS) and a drain could
 * start a new 1,500-row pass every minute. t2548 made a pass due once per
 * TRIAGE_PASS_INTERVAL_MS (then 15 min). geo-t2560: the p95 run must stay
 * under 5 min, so the default is now 4 min (worst wait 4:00 - 1:00 + 2:00 =
 * 5:00) and nothing may stretch it past 4 min.
 */
import { describe, expect, it } from "vitest";

import { nextPassAt, passDue, passSchedule, withinFreshness, worstWaitMs } from "@/lib/triage-schedule";
import {
  TRIAGE_FRESHNESS_GOAL_MS,
  TRIAGE_PASS_INTERVAL_DEFAULT_MS,
  TRIAGE_PASS_INTERVAL_MAX_MS,
  okkinFallbackOn,
  okkinPassBudgetMs,
  triagePassBudgetMs,
  triagePassMaxRows,
  triagePrimaryLane,
  passIntervalMs,
} from "@/lib/triage-lane-config";
import { OKKIN_KICK_MS } from "@/lib/cache";

const MIN = 60_000;

describe("t2548/geo-t2560 pass interval", () => {
  it("runs one bounded pass every 2 hours by default (t2799u: 1-3 h, never all day)", () => {
    expect(passIntervalMs({})).toBe(120 * MIN);
    expect(TRIAGE_PASS_INTERVAL_DEFAULT_MS).toBe(120 * MIN);
    expect(passIntervalMs({})).toBeGreaterThanOrEqual(60 * MIN);
    expect(passIntervalMs({})).toBeLessThanOrEqual(180 * MIN);
  });

  it("DATUM_TRIAGE_INTERVAL_MS wins over TRIAGE_PASS_INTERVAL_MS", () => {
    expect(passIntervalMs({ DATUM_TRIAGE_INTERVAL_MS: String(60 * MIN), TRIAGE_PASS_INTERVAL_MS: String(30 * MIN) })).toBe(60 * MIN);
    expect(passIntervalMs({ DATUM_TRIAGE_INTERVAL_MS: "", TRIAGE_PASS_INTERVAL_MS: String(30 * MIN) })).toBe(30 * MIN);
    expect(passIntervalMs({ DATUM_TRIAGE_INTERVAL_MS: "7200000" })).toBe(7_200_000);
  });

  it("caps every pass: wall-clock budgets, row cap, cloud primary, fallback on", () => {
    expect(triagePassBudgetMs({})).toBe(90_000);
    expect(okkinPassBudgetMs({})).toBe(60_000);
    expect(triagePassMaxRows({})).toBe(300);
    expect(triagePassBudgetMs({ DATUM_TRIAGE_PASS_BUDGET_MS: "1" })).toBe(90_000);
    expect(triagePrimaryLane({})).toBe("deepseek");
    expect(triagePrimaryLane({ TRIAGE_PRIMARY_LANE: "okkin" })).toBe("okkin");
    expect(okkinFallbackOn({})).toBe(true);
    expect(okkinFallbackOn({ TRIAGE_OKKIN_FALLBACK: "off" })).toBe(false);
  });

  it("is configurable but can never be set past 3 hours", () => {
    expect(passIntervalMs({ TRIAGE_PASS_INTERVAL_MS: String(3 * MIN) })).toBe(3 * MIN);
    expect(passIntervalMs({ TRIAGE_PASS_INTERVAL_MS: "45000" })).toBe(45_000);
    // A day is clamped to the 3 h ceiling, not honoured.
    expect(passIntervalMs({ TRIAGE_PASS_INTERVAL_MS: String(24 * 60 * MIN) })).toBe(TRIAGE_PASS_INTERVAL_MAX_MS);
    expect(TRIAGE_PASS_INTERVAL_MAX_MS).toBe(180 * MIN);
    // Garbage falls back to the default.
    expect(passIntervalMs({ TRIAGE_PASS_INTERVAL_MS: "soon" })).toBe(120 * MIN);
    expect(withinFreshness(45 * MIN, TRIAGE_FRESHNESS_GOAL_MS)).toBe(false);
  });

  it("schedules the next pass one interval after the last, minus the 1 min slack", () => {
    const t0 = 1_000_000_000_000;
    const schedule = passSchedule(15 * MIN);
    expect(schedule.maxWaitMs).toBe(15 * MIN);
    expect(schedule.passesPerHour).toBe(4);
    expect(nextPassAt(null, 15 * MIN, t0)).toBe(t0);
    expect(nextPassAt(t0, 15 * MIN, t0 + 1000)).toBe(t0 + 14 * MIN);
    // geo-p95: 4 min is paced from start to start, not finish to start.
    expect(nextPassAt(t0, 4 * MIN, t0 + 1000)).toBe(t0 + 3 * MIN);
    expect(nextPassAt(t0, 45_000, t0)).toBe(t0 + 60_000);
    expect(passDue(t0, 15 * MIN, t0 + 13 * MIN)).toBe(false);
    // geo-p95: a failed or slow pass does not push the next one further out.
    expect(nextPassAt(t0, 4 * MIN, t0 + 40 * MIN)).toBe(t0 + 40 * MIN);
    // Worst wait: one start gap plus one pass run (a row landing mid-pass).
    expect(worstWaitMs(4 * MIN, 45_000)).toBe(4 * MIN - MIN + 45_000);
    expect(worstWaitMs(4 * MIN, 45_000)).toBeLessThanOrEqual(5 * MIN);
    expect(passDue(t0, 15 * MIN, t0 + 14 * MIN)).toBe(true);
    // A long stall does not schedule a burst of catch-up passes.
    expect(nextPassAt(t0, 15 * MIN, t0 + 60 * MIN)).toBe(t0 + 60 * MIN);
  });

  it("schedules at most one pass an hour at the 2 h default (not a pass every kick)", () => {
    const oldPassesPerHour = Math.ceil(3_600_000 / OKKIN_KICK_MS / 12);
    expect(oldPassesPerHour).toBeGreaterThan(4 * 10);
    expect(passSchedule(passIntervalMs({})).passesPerHour).toBe(1);
  });
});
