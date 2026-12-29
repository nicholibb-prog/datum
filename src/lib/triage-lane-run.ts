/**
 * t2548: the cheap triage worker. One unit of work, called once per pass:
 *
 *   1. take every row the ledger does not hold (dedupe: a sorted row never
 *      goes to Okkin or DeepSeek again), in arrival order;
 *   2. if host RAM is above OKKIN_RAM_LIMIT_PCT or Ollama is down, stop: no
 *      row is marked, every row waits for the next pass;
 *   3. sort every new row with the free local model in short batches with a
 *      cool-down between batches;
 *   4. rows marked escalate/important/ambiguous go to DeepSeek Flash in large
 *      batches, one call in flight, each reserved against the hard daily MT
 *      budget first; when the budget is spent the lane pauses and those rows
 *      wait for the next MT day;
 *   5. everything else is banked "done" in the persistent ledger.
 *
 * Nothing is dropped and nothing is guessed.
 */
import type { Triage } from "@/lib/okkin";
import { BudgetGuard } from "@/lib/triage-budget";
import { batchEstimateUsd } from "@/lib/triage-estimate";
import { isEscalation, laneAsTriage, type LaneDecision, type LaneRow } from "@/lib/triage-lane";
import { ledgerPathFor, budgetPathFor } from "@/lib/triage-paths";
import { trimEntries } from "@/lib/triage-ledger-bound";
import { laneModels, pickLaneModel, runLaneBatches, unloadModel } from "@/lib/triage-okkin-lane";
import { ramGate, readMemInfo, type MemInfo } from "@/lib/triage-ram";
import { deepseekDailyBudgetUsd, deepseekLaneBatchSize, deepseekLaneConcurrency, ledgerMaxDays, ledgerMaxEntries, okkinFallbackOn, okkinPassBudgetMs, okkinRamLimitPct, priceSheet, triagePassBudgetMs, triagePassMaxRows, triagePrimaryLane } from "@/lib/triage-lane-config";
import { deepseekBatch } from "@/lib/deepseek-batch";
import type { TriageLedger } from "@/lib/triage-ledger";
import { existsSync } from "node:fs";
import { join } from "node:path";

type Env = Record<string, string | undefined>;
type Sleeper = (ms: number) => Promise<void>;

export interface LaneResult {
  /** Rows offered to this pass (not held by the ledger). */
  newRows: number;
  heldByLedger: number;
  /** Rows sorted locally this pass. */
  sortedLocally: number;
  /** Rows the local model marked escalate/important/ambiguous. */
  escalated: number;
  /** Rows answered by DeepSeek. */
  deepseekAnswered: number;
  /** Rows that must wait (Okkin down, RAM high, budget spent, call errors). */
  waiting: number;
  /** B7/147: Okkin batches that answered nothing and the rows they held. */
  failedBatches?: number;
  failedRows?: number;
  decisions: Map<string, LaneDecision>;
  answers: Map<string, Triage>;
  okkin: { ran: boolean; model: string | null; error: string | null; calls: number };
  deepseek: { ran: boolean; calls: number; paused: boolean; reason: string | null; spentTodayUsd: number; budgetUsd: number };
  tookMs: number;
  /** Which lane did the work: cloud, cloud then Okkin fallback, or the Okkin emergency switch. */
  mode?: "cloud" | "cloud+okkin-fallback" | "okkin-emergency";
  /** Rows beyond the per-pass cap, left for a later pass (newest are offered first). */
  deferred?: number;
}

export interface LaneOptions {
  env?: Env;
  ledger: TriageLedger;
  budget?: BudgetGuard;
  /** Clock once per pass (tests pin it). */
  now?: number;
  doFetch?: typeof fetch;
  /** Memory reading; omitted -> /proc/meminfo, explicit null -> no gate. */
  mem?: MemInfo | null;
  sleep?: Sleeper;
  /** Test hook: force the lane mode instead of reading data/OKKIN_TAKEOVER and the env. */
  mode?: TriageMode;
}

export type TriageMode = "cloud" | "okkin-emergency";

/**
 * t2800u: the emergency switch. Triage is cloud (DeepSeek via Jev) unless the
 * operator trips data/OKKIN_TAKEOVER (touch it; delete it to go back) or sets
 * TRIAGE_PRIMARY_LANE=okkin. Then the local Okkin lane does the pass.
 */
export function triageMode(env: Env = process.env): TriageMode {
  const dir = (env.DATUM_DIR ?? process.cwd()).trim() || process.cwd();
  if (existsSync(join(dir, "data", "OKKIN_TAKEOVER"))) return "okkin-emergency";
  return triagePrimaryLane(env) === "okkin" ? "okkin-emergency" : "cloud";
}

export function defaultBudget(env: Env = process.env): BudgetGuard {
  return new BudgetGuard(budgetPathFor(env), deepseekDailyBudgetUsd(env));
}

async function mapLimit<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function lane(): Promise<void> {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await work(items[index]!);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
  return results;
}

export async function runTriageLane(rows: LaneRow[], options: LaneOptions): Promise<LaneResult> {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now();
  const doFetch = options.doFetch ?? fetch;
  const ledger = options.ledger;
  const budget = options.budget ?? defaultBudget(env);
  const started = Date.now();
  const decisions = new Map<string, LaneDecision>();
  const answers = new Map<string, Triage>();
  const result: LaneResult = {
    newRows: 0,
    heldByLedger: 0,
    sortedLocally: 0,
    escalated: 0,
    deepseekAnswered: 0,
    waiting: 0,
    decisions,
    answers,
    okkin: { ran: false, model: null, error: null, calls: 0 },
    deepseek: { ran: false, calls: 0, paused: false, reason: null, spentTodayUsd: 0, budgetUsd: budget.snapshot(now).budgetUsd },
    tookMs: 0,
  };
  const fresh: LaneRow[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    if (ledger.holdOff(row.id, now)) {
      result.heldByLedger += 1;
      continue;
    }
    fresh.push(row);
  }
  result.newRows = fresh.length;
  // Bound the ledger (age + entry cap), then write the bound over the file:
  // the ledger load replays append lines, so a dropped row would come back on
  // the next boot otherwise. A kept row stays done and is never re-asked.
  const trimmed = trimEntries(ledger.entries, { maxDays: ledgerMaxDays(env), maxEntries: ledgerMaxEntries(env) }, now);
  if (trimmed.removedByAge + trimmed.removedByCap > 0) {
    // Trimming edits the map without an append, so mark the file behind before
    // compacting (item 165: compact skips when nothing changed).
    ledger.touch();
    await ledger.compactAsync();
  }
  result.deepseek.spentTodayUsd = budget.snapshot(now).spentUsd;
  // The spend guard covers the whole day, from the first pass of it.
  const opened = budget.snapshot(now);
  result.deepseek.paused = opened.paused;
  if (opened.paused) result.deepseek.reason = `daily DeepSeek budget reached ($${opened.spentUsd.toFixed(4)} of $${opened.budgetUsd.toFixed(2)} on ${opened.day} MT); rows wait for the next MT day`;
  if (fresh.length === 0) {
    result.tookMs = Math.max(1, Date.now() - started);
    return result;
  }
  // t2799u: bounded pass. Newest rows first, at most DATUM_TRIAGE_MAX_ROWS; the
  // older backlog waits (and ages out of the desk) instead of looping the GPU.
  const maxRows = triagePassMaxRows(env);
  const offered = fresh.length > maxRows ? fresh.slice(-maxRows).reverse() : [...fresh].reverse();
  result.deferred = fresh.length - offered.length;
  const mode = options.mode ?? triageMode(env);
  result.mode = mode;
  if (mode === "cloud") {
    const stats = await deepseekLane(offered, { env, now, doFetch, ledger, budget, answers, result, deadline: started + triagePassBudgetMs(env) });
    const left = offered.filter((row) => !answers.has(row.id));
    // Worst case only: the cloud failed (or is out of balance) and rows are still
    // unanswered, so the local lane covers a bounded slice and unloads again.
    if (left.length > 0 && okkinFallbackOn(env) && (stats.failedCalls > 0 || result.deepseek.paused)) {
      result.mode = "cloud+okkin-fallback";
      await localLane(left, { env, doFetch, sleep: options.sleep, mem: options.mem, decisions, answers, result });
    }
  } else {
    await localLane(offered, { env, doFetch, sleep: options.sleep, mem: options.mem, decisions, answers, result });
  }
  result.waiting = offered.filter((row) => !answers.has(row.id)).length + (result.deferred ?? 0);
  for (const id of answers.keys()) ledger.markDone(id, Date.now());
  result.tookMs = Math.max(1, Date.now() - started);
  return result;
}

interface LocalCtx {
  env: Env;
  doFetch: typeof fetch;
  sleep?: Sleeper;
  mem?: MemInfo | null;
  decisions: Map<string, LaneDecision>;
  answers: Map<string, Triage>;
  result: LaneResult;
}

/** The local Okkin lane: one bounded GPU burst (RAM gate, wall-clock cap), then an explicit unload. */
async function localLane(rows: LaneRow[], ctx: LocalCtx): Promise<void> {
  const { env, doFetch, result } = ctx;
  const gate = ramGate(okkinRamLimitPct(env), ctx.mem === undefined ? readMemInfo() : ctx.mem);
  if (!gate.ok) {
    result.okkin.error = `host RAM ${gate.usedPct}% above ${gate.limitPct}%; Okkin lane skipped, rows wait`;
    return;
  }
  const models = await laneModels(env, doFetch);
  const model = models.up ? pickLaneModel(models.models, env) : null;
  if (!models.up || !model) {
    result.okkin.error = "Okkin is down (no model answered at 127.0.0.1:11434); rows wait";
    return;
  }
  try {
    const run = await runLaneBatches(rows, { env, doFetch, sleep: ctx.sleep, model, now: () => Date.now(), deadlineMs: Date.now() + okkinPassBudgetMs(env) });
    result.okkin = { ran: true, model, error: run.error, calls: run.calls };
    result.failedBatches = run.failedBatches;
    result.failedRows = run.failed.length;
    result.sortedLocally = run.decisions.size;
    for (const row of rows) {
      const decision = run.decisions.get(row.id);
      if (!decision) continue;
      ctx.decisions.set(row.id, decision);
      if (isEscalation(decision.lane)) result.escalated += 1;
      // Nothing from this lane goes to the cloud (it is the cloud-down or
      // emergency path), so the local verdict stands for every row it answered.
      ctx.answers.set(row.id, laneAsTriage(decision));
    }
  } finally {
    await unloadModel(model, env, doFetch);
  }
}
async function deepseekLane(
  rows: LaneRow[],
  ctx: { env: Env; now: number; doFetch: typeof fetch; ledger: TriageLedger; budget: BudgetGuard; answers: Map<string, Triage>; result: LaneResult; deadline?: number },
): Promise<{ failedCalls: number; skipped: number }> {
  let failedCalls = 0;
  let skipped = 0;
  const { env, now, doFetch, ledger, budget, answers, result } = ctx;
  const size = deepseekLaneBatchSize(env);
  const chunks: LaneRow[][] = [];
  for (let index = 0; index < rows.length; index += size) chunks.push(rows.slice(index, index + size));
  result.deepseek.ran = true;
  await mapLimit(chunks, deepseekLaneConcurrency(env), async (chunk) => {
    // t2799u: a pass is bounded. After the wall-clock cap, or once a call failed
    // (cloud down: do not queue 12 timeouts), no further call starts.
    if (failedCalls > 0 || result.deepseek.paused || (ctx.deadline !== undefined && Date.now() >= ctx.deadline)) {
      skipped += 1;
      return;
    }
    const price = priceSheet(env);
    const estimate = batchEstimateUsd(chunk.length, price.inputPerM, price.outputPerM);
    const reservation = budget.reserve(estimate, now);
    if (!reservation) {
      const snap = budget.snapshot(now);
      result.deepseek.paused = true;
      result.deepseek.reason = `daily DeepSeek budget reached ($${snap.spentUsd.toFixed(4)} of $${snap.budgetUsd.toFixed(2)} on ${snap.day} MT); rows wait for the next MT day`;
      result.deepseek.spentTodayUsd = snap.spentUsd;
      result.waiting += chunk.length;
      // geo-t2560: no reservation was opened, so settle nothing.
      return;
    }
    const call = await deepseekBatch(chunk, env, doFetch);
    result.deepseek.calls += 1;
    if (!call.ok) failedCalls += 1;
    for (const row of chunk) {
      const triage = call.byId.get(row.id);
      if (triage && triage.classified !== false) {
        answers.set(row.id, triage);
        ledger.markDone(row.id, now);
        result.deepseekAnswered += 1;
      } else {
        // Item 6b: an unanswered row used to stay "trying" forever with no
        // attempt recorded, so the retry cap never bit and the row came back
        // every pass. Count the attempt like any other empty reply.
        ledger.markFailed(row.id, now);
        result.waiting += 1;
      }
    }
    // The batch reply carries no usage numbers, so the reservation stands as
    // the charge (it is an estimate above the measured batch cost).
    budget.settle(reservation, call.ok ? estimate : 0);
  });
  return { failedCalls, skipped };
}

export { ledgerPathFor, budgetPathFor };
