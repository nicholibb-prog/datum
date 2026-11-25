/**
 * t2548: the cheap triage pass as the desk runs it. ENSEMBLE_TRIAGE=on wires
 * it instead of the t2411 split pass, whose timer offered every feed change to
 * crew-lite (~1,500 calls/hour). Off by default here; the operator opts in in
 * ops/datum-env.sh once the local model is unpaused.
 *
 * The pass itself is runTriageLane: a free Ollama sort of every new row, only
 * escalate/important/ambiguous rows to DeepSeek in batches, ledger dedupe, the
 * persisted daily budget, the RAM gate, and rows waiting (never dropped) when
 * a lane is unavailable.
 */
import type { Triage } from "@/lib/okkin";
import { runTriageLane, type LaneResult } from "@/lib/triage-lane-run";
import type { TriageLedger } from "@/lib/triage-ledger";

type Env = Record<string, string | undefined>;

export function ensembleTriageOn(env: Env = process.env): boolean {
  return (env.ENSEMBLE_TRIAGE ?? "").trim().toLowerCase() === "on";
}

export interface PassItem {
  id: string;
  title: string;
  outlet: string;
}

export interface CheapPass {
  run: LaneResult;
  /** What the desk should publish: one Triage per sorted row. */
  byId: Map<string, Triage>;
}

export async function runCheapPass(
  items: PassItem[],
  ledger: TriageLedger,
  env: Env = process.env,
  options: { doFetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; mem?: { totalKb: number; availableKb: number } | null } = {},
): Promise<CheapPass> {
  // Tests pass both fetches (Ollama and crew-lite); production uses fetch.
  const run = await runTriageLane(items, { env, ledger, doFetch: options.doFetch, sleep: options.sleep, mem: options.mem });
  return { run, byId: run.answers };
}

/** One log line per pass, in the shape the desk journal already uses. */
export function passLine(result: LaneResult): string {
  return [
    "datum cheap pass",
    `model=${result.okkin.model ?? "none"}`,
    `new=${result.newRows}`,
    `held=${result.heldByLedger}`,
    `local=${result.sortedLocally}`,
    `escalated=${result.escalated}`,
    `deepseek=${result.deepseekAnswered}`,
    `calls=${result.okkin.calls}+${result.deepseek.calls}`,
    `wait=${result.waiting}`,
    `spent=${result.deepseek.spentTodayUsd.toFixed(4)}/${result.deepseek.budgetUsd.toFixed(2)}`,
    `failedBatches=${result.failedBatches ?? 0}`,
    `failedRows=${result.failedRows ?? 0}`,
    `took=${result.tookMs}ms`,
  ].join(" ");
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
