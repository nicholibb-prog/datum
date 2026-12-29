/** The log line and the rate of one triage pass. */
import { laneMessage } from "@/lib/lane-message";
import type { LaneResult } from "@/lib/triage-lane-run";

/** One log line per pass, in the shape the desk journal already uses. */
export function passLine(result: LaneResult): string {
  const parts = [
    "datum triage pass",
    `new=${result.newRows}`,
    `held=${result.heldByLedger}`,
    `cloud=${result.cloudAnswered}`,
    `local=${result.sortedLocally}`,
    `calls=${result.cloud.calls}+${result.local.calls}`,
    `wait=${result.waiting}`,
    `spent=${result.cloud.spentTodayUsd.toFixed(4)}/${result.cloud.budgetUsd.toFixed(2)}`,
    `took=${result.tookMs}ms`,
  ];
  if (result.cloud.failure) parts.push(`cloud-down="${laneMessage("cloud", result.cloud.failure)}"`);
  if (result.local.failure) parts.push(`local-down="${laneMessage("local", result.local.failure)}"`);
  return parts.join(" ");
}

/**
 * B7/148: rows per minute of the pass that answered them (it said "808" for a
 * 9.9-minute pass; the rate is 82/min).
 */
export function itemsPerMinute(items: number, tookMs: number): number {
  if (!Number.isFinite(items) || items <= 0 || !Number.isFinite(tookMs) || tookMs <= 0) return 0;
  const minutes = tookMs / 60_000;
  return Math.round((items / minutes) * 10) / 10;
}
