/**
 * t2548: budget-guard tests (fail first: the module above did not exist).
 *
 * The cap is $0.10 per Mountain Time calendar day. Hitting it pauses the lane;
 * the next MT day re-opens it. A restart reads the file, so it cannot reset.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BudgetGuard, mtDay } from "@/lib/triage-budget";
import { DEEPSEEK_DAILY_BUDGET_USD_DEFAULT, deepseekDailyBudgetUsd } from "@/lib/triage-lane-config";

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "datum-budget-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** 2026-11-21 09:00 MT (16:00 UTC). */
const MORNING = Date.UTC(2026, 10, 21, 16, 0, 0);
/** 2026-11-21 23:59 MT (06:59 UTC next day). */
const LATE = Date.UTC(2026, 10, 22, 6, 59, 0);
/** 2026-11-22 00:30 MT. */
const NEXT_DAY = Date.UTC(2026, 10, 22, 7, 30, 0);

describe("t2548 DeepSeek daily budget guard", () => {
  it("defaults to $0.10 a day and names the MT calendar day", () => {
    expect(deepseekDailyBudgetUsd({})).toBe(0.1);
    expect(DEEPSEEK_DAILY_BUDGET_USD_DEFAULT).toBe(0.1);
    expect(mtDay(MORNING)).toBe("2026-11-21");
    // 05:59 UTC is still 22:59 the evening before in Denver.
    expect(mtDay(Date.UTC(2026, 10, 22, 5, 59))).toBe("2026-11-21");
    expect(mtDay(NEXT_DAY)).toBe("2026-11-22");
  });

  it("pauses when the cap is hit and resumes on the next MT day", () => {
    const guard = new BudgetGuard(join(dir, "budget.jsonl"), 0.1);
    const first = guard.reserve(0.05, MORNING);
    expect(first).not.toBeNull();
    guard.settle(first!, 0.05);
    const second = guard.reserve(0.05, MORNING + 60_000);
    expect(second).not.toBeNull();
    guard.settle(second!, 0.05);
    expect(guard.snapshot(MORNING + 120_000).paused).toBe(true);
    expect(guard.reserve(0.01, MORNING + 120_000)).toBeNull();
    // Still paused the last minute of the day...
    expect(guard.reserve(0.01, LATE)).toBeNull();
    // ...and open again just after midnight MT.
    expect(guard.reserve(0.01, NEXT_DAY)).not.toBe("null");
    expect(guard.snapshot(NEXT_DAY).spentUsd).toBe(0.01);
  });

  it("refuses a batch whose estimate would pass the cap", () => {
    const guard = new BudgetGuard(null, 0.1);
    expect(guard.reserve(0.06, MORNING)).not.toBeNull();
    expect(guard.allows(0.05, MORNING)).toBe(false);
    expect(guard.allows(0.04, MORNING)).toBe(true);
  });

  it("persists across a restart: a new guard reads the same spend", () => {
    const path = join(dir, "budget.jsonl");
    const guard = new BudgetGuard(path, 0.1);
    guard.settle(guard.reserve(0.1, MORNING)!, 0.1);
    const rebooted = new BudgetGuard(path, 0.1);
    expect(rebooted.snapshot(MORNING + 1).spentUsd).toBe(0.1);
    expect(rebooted.snapshot(MORNING + 1).paused).toBe(true);
    expect(rebooted.reserve(0.0001, MORNING + 1)).toBeNull();
  });

  it("counts an unsettled reservation (a crash mid-call) against the day", () => {
    const path = join(dir, "budget.jsonl");
    const guard = new BudgetGuard(path, 0.1);
    const id = guard.reserve(0.09, MORNING)!;
    expect(id).toBeTruthy();
    const lines = readFileSync(path, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    const rebooted = new BudgetGuard(path, 0.1);
    expect(rebooted.snapshot(MORNING).spentUsd).toBe(0.09);
    expect(rebooted.reserve(0.02, MORNING)).toBeNull();
  });
});
