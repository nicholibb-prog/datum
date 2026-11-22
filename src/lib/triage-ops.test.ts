/**
 * t2548: the operator runbook for the cheap lane. Pins the env names, their
 * defaults, and where state lives, so a restart (or an operator) cannot reset
 * the budget or the ledger by accident.
 */
import { describe, expect, it } from "vitest";

import {
  DEEPSEEK_BATCH_SIZE_DEFAULT,
  DEEPSEEK_DAILY_BUDGET_USD_DEFAULT,
  OKKIN_BATCH_SIZE_DEFAULT,
  OKKIN_COOLDOWN_MS_DEFAULT,
  OKKIN_KEEP_ALIVE_DEFAULT,
  OKKIN_NUM_CTX_DEFAULT,
  OKKIN_RAM_LIMIT_PCT_DEFAULT,
  TRIAGE_LEDGER_MAX_DAYS_DEFAULT,
  TRIAGE_LEDGER_MAX_ENTRIES_DEFAULT,
  TRIAGE_PASS_INTERVAL_DEFAULT_MS,
  TRIAGE_PASS_INTERVAL_MAX_MS,
} from "@/lib/triage-lane-config";
import { budgetPathFor, ledgerPathFor } from "@/lib/triage-paths";

describe("t2548 operator defaults", () => {
  it("keeps the brief's defaults", () => {
    expect(TRIAGE_PASS_INTERVAL_DEFAULT_MS).toBe(15 * 60_000);
    expect(TRIAGE_PASS_INTERVAL_MAX_MS).toBeLessThan(20 * 60_000);
    expect(OKKIN_RAM_LIMIT_PCT_DEFAULT).toBe(70);
    expect(DEEPSEEK_DAILY_BUDGET_USD_DEFAULT).toBe(0.1);
    expect(OKKIN_BATCH_SIZE_DEFAULT).toBe(24);
    expect(OKKIN_COOLDOWN_MS_DEFAULT).toBe(2_000);
    expect(OKKIN_NUM_CTX_DEFAULT).toBe(2048);
    expect(OKKIN_KEEP_ALIVE_DEFAULT).toBe("60s");
    expect(DEEPSEEK_BATCH_SIZE_DEFAULT).toBe(25);
    expect(TRIAGE_LEDGER_MAX_DAYS_DEFAULT).toBe(30);
    expect(TRIAGE_LEDGER_MAX_ENTRIES_DEFAULT).toBe(20_000);
  });

  it("keeps its state in data/ unless the operator points it elsewhere", () => {
    expect(ledgerPathFor({ DATUM_DIR: "/srv/datum" })).toBe("/srv/datum/data/triage-ledger.jsonl");
    expect(budgetPathFor({ DATUM_DIR: "/srv/datum" })).toBe("/srv/datum/data/triage-budget.jsonl");
    expect(ledgerPathFor({ DATUM_DIR: "/srv/datum", TRIAGE_LEDGER_FILE: "/tmp/l.jsonl" })).toBe("/tmp/l.jsonl");
  });
});
