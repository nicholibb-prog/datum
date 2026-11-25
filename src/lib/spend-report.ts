/**
 * geo-t2560: DeepSeek spend for the MT day, read from the one ledger the
 * budget guard writes (`data/triage-budget.jsonl`). The desk shows the same
 * number the guard enforces, so "under the cap" is checkable from outside.
 *
 * Spend is settled lines plus reservations that were never settled (a call
 * that is in flight or died mid-call was still charged). Lines written before
 * geo-t2560 carry no lane, so they are counted as triage.
 */
import { readFileSync } from "node:fs";

import { mountainDay, spendOnDay, type SpendEvent } from "@/lib/spend-ledger";
import { deepseekDailyBudgetUsd } from "@/lib/triage-lane-config";
import { budgetPathFor } from "@/lib/triage-paths";

export interface SpendReport {
  day: string;
  budgetUsd: number;
  /** Settled, plus reservations still open (in flight or interrupted). */
  spentUsd: number;
  settledUsd: number;
  openUsd: number;
  calls: number;
  paused: boolean;
  /** Fraction of the cap used, 0..1 (rounded to 4 places). */
  fraction: number;
}

function readLines(path: string): SpendEvent[] {
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const out: SpendEvent[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as SpendEvent;
      if (parsed && (parsed.ev === "reserve" || parsed.ev === "settle") && typeof parsed.usd === "number") out.push(parsed);
    } catch {
      // a torn last line is not a spend record
    }
  }
  return out;
}

export function spendReport(now = Date.now(), env: Record<string, string | undefined> = process.env): SpendReport {
  const day = mountainDay(now);
  const budgetUsd = deepseekDailyBudgetUsd(env);
  const totals = spendOnDay(readLines(budgetPathFor(env)), day);
  const spentUsd = Math.round((totals.settledUsd + totals.openUsd) * 1e6) / 1e6;
  return {
    day,
    budgetUsd,
    spentUsd,
    settledUsd: totals.settledUsd,
    openUsd: totals.openUsd,
    calls: totals.calls,
    paused: spentUsd >= budgetUsd - 1e-9,
    fraction: budgetUsd > 0 ? Math.round((spentUsd / budgetUsd) * 1e4) / 1e4 : 1,
  };
}

/** The ledger path the reporter reads (tests point DATUM_DIR at a scratch dir). */
export function spendLedgerPath(env: Record<string, string | undefined> = process.env): string {
  return budgetPathFor(env);
}
