/**
 * One triage pass: ask a model to sort the headlines the ledger does not hold.
 *
 *   1. take every row without an answer, newest first, up to the pass cap;
 *   2. send them to the cloud model in batches, each reserved against the hard
 *      daily budget first;
 *   3. if the cloud is down or its budget is spent, the free local model covers
 *      a bounded slice (or it does the whole pass, when it is the primary lane);
 *   4. bank the answers in the ledger, so a row is never asked twice.
 *
 * A headline with contact details in it never goes to the cloud (privacy-gate.ts).
 * It keeps its word-rule label unless the local model is doing the work.
 *
 * A lane that refuses a call is closed for a while (lane-health.ts) and the pass
 * stops asking it. The rows wait without using up a try. Only a row whose own
 * answer is missing from a good reply counts one.
 */
import type { Triage } from "@/lib/okkin";
import { LaneHealth, type LaneFailure } from "@/lib/lane-health";
import { holdsPrivateDetail } from "@/lib/privacy-gate";
import { BudgetGuard } from "@/lib/triage-budget";
import { batchEstimateUsd } from "@/lib/triage-estimate";
import { laneAsTriage, type LaneRow } from "@/lib/triage-lane";
import { budgetPathFor } from "@/lib/triage-paths";
import { trimEntries } from "@/lib/triage-ledger-bound";
import { laneModels, pickLaneModel, runLaneBatches, unloadModel } from "@/lib/triage-okkin-lane";
import { ramGate, readMemInfo, type MemInfo } from "@/lib/triage-ram";
import { deepseekDailyBudgetUsd, deepseekLaneBatchSize, ledgerMaxDays, ledgerMaxEntries, okkinFallbackOn, okkinPassBudgetMs, okkinRamLimitPct, priceSheet, triagePassBudgetMs, triagePassMaxRows, triagePrimaryLane } from "@/lib/triage-lane-config";
import { deepseekBatch } from "@/lib/deepseek-batch";
import type { TriageLedger } from "@/lib/triage-ledger";
import { existsSync } from "node:fs";
import { join } from "node:path";

type Env = Record<string, string | undefined>;
type Sleeper = (ms: number) => Promise<void>;

export interface LaneResult {
  /** Rows without an answer when the pass began. */
  newRows: number;
  heldByLedger: number;
  /** Rows the local model answered. */
  sortedLocally: number;
  /** Rows the cloud model answered. */
  cloudAnswered: number;
  /** Rows that still have no answer and wait for a later pass. */
  waiting: number;
  /** Of those, rows beyond the per-pass cap (newest are offered first). */
  deferred: number;
  /** Rows kept off the cloud because they carry contact details. They do not count as waiting. */
  keptPrivate: number;
  answers: Map<string, Triage>;
  local: { ran: boolean; model: string | null; failure: LaneFailure | null; calls: number };
  cloud: { ran: boolean; calls: number; failure: LaneFailure | null; budgetSpent: boolean; spentTodayUsd: number; budgetUsd: number };
  tookMs: number;
  /** Which lane did the work: cloud, cloud then local, or local only. */
  mode: "cloud" | "cloud+okkin-fallback" | "okkin-emergency";
}

export interface LaneOptions {
  env?: Env;
  ledger: TriageLedger;
  /** Which lanes are resting after a failure. Omitted: a fresh one, both open. */
  health?: LaneHealth;
  budget?: BudgetGuard;
  /** Clock once per pass (tests pin it). */
  now?: number;
  doFetch?: typeof fetch;
  /** Memory reading; omitted -> /proc/meminfo, explicit null -> no gate. */
  mem?: MemInfo | null;
  sleep?: Sleeper;
  /** Test hook: force the lane mode instead of reading data/OKKIN_TAKEOVER and the env. */
  mode?: TriageMode;
  /** False on a pass that only tests whether the cloud is back: the graphics card stays idle. */
  localAllowed?: boolean;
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

export async function runTriageLane(rows: LaneRow[], options: LaneOptions): Promise<LaneResult> {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now();
  const ledger = options.ledger;
  const budget = options.budget ?? defaultBudget(env);
  const health = options.health ?? new LaneHealth();
  const started = Date.now();
  const mode = options.mode ?? triageMode(env);
  const opened = budget.snapshot(now);
  const result: LaneResult = {
    newRows: 0,
    heldByLedger: 0,
    sortedLocally: 0,
    cloudAnswered: 0,
    waiting: 0,
    deferred: 0,
    keptPrivate: 0,
    answers: new Map(),
    local: { ran: false, model: null, failure: null, calls: 0 },
    cloud: { ran: false, calls: 0, failure: null, budgetSpent: opened.paused, spentTodayUsd: opened.spentUsd, budgetUsd: opened.budgetUsd },
    tookMs: 0,
    mode,
  };
  const fresh: LaneRow[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    if (ledger.holdOff(row.id, now)) result.heldByLedger += 1;
    else fresh.push(row);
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
  if (fresh.length === 0) {
    result.tookMs = Math.max(1, Date.now() - started);
    return result;
  }
  const maxRows = triagePassMaxRows(env);
  const offered = fresh.length > maxRows ? fresh.slice(-maxRows).reverse() : [...fresh].reverse();
  result.deferred = fresh.length - offered.length;
  const context: PassContext = { env, now, doFetch: options.doFetch ?? fetch, sleep: options.sleep, mem: options.mem, ledger, health, budget, result, deadline: started + triagePassBudgetMs(env) };
  if (mode === "cloud") {
    await cloudLane(offered, context);
    const left = offered.filter((row) => !result.answers.has(row.id));
    // Worst case only: the cloud is down or out of budget and rows are still
    // unanswered, so the local lane covers a bounded slice and unloads again.
    const cloudOut = result.cloud.failure !== null || result.cloud.budgetSpent;
    if (left.length > 0 && cloudOut && okkinFallbackOn(env) && options.localAllowed !== false) {
      result.mode = "cloud+okkin-fallback";
      await localLane(left, context);
    }
  } else {
    await localLane(offered, context);
  }
  const unanswered = offered.filter((row) => !result.answers.has(row.id));
  result.keptPrivate = mode === "cloud" ? unanswered.filter((row) => holdsPrivateDetail(row.title, row.outlet)).length : 0;
  result.waiting = unanswered.length - result.keptPrivate + result.deferred;
  for (const id of result.answers.keys()) ledger.markDone(id, now);
  result.tookMs = Math.max(1, Date.now() - started);
  return result;
}

interface PassContext {
  env: Env;
  now: number;
  doFetch: typeof fetch;
  sleep?: Sleeper;
  mem?: MemInfo | null;
  ledger: TriageLedger;
  health: LaneHealth;
  budget: BudgetGuard;
  result: LaneResult;
  /** No new cloud call starts after this moment. */
  deadline: number;
}

/** The local lane: one bounded burst on the graphics card (memory gate, time cap), then an explicit unload. */
async function localLane(rows: LaneRow[], ctx: PassContext): Promise<void> {
  const { env, doFetch, result, health, now } = ctx;
  const stop = (failure: LaneFailure): void => {
    result.local.failure = failure;
    health.fail("local", failure, now);
  };
  if (health.resting("local", now)) {
    result.local.failure = health.get("local").failure;
    return;
  }
  const gate = ramGate(okkinRamLimitPct(env), ctx.mem === undefined ? readMemInfo() : ctx.mem);
  if (!gate.ok) return stop({ kind: "memory", detail: `${gate.usedPct}% used, limit ${gate.limitPct}%` });
  const models = await laneModels(env, doFetch);
  if (!models.up) return stop({ kind: "unreachable" });
  const model = pickLaneModel(models.models, env);
  if (!model) return stop({ kind: "no-model" });
  try {
    const run = await runLaneBatches(rows, { env, doFetch, sleep: ctx.sleep, model, now: () => Date.now(), deadlineMs: Date.now() + okkinPassBudgetMs(env) });
    result.local = { ran: true, model, failure: run.failure, calls: run.calls };
    result.sortedLocally = run.decisions.size;
    for (const [id, decision] of run.decisions) result.answers.set(id, laneAsTriage(decision));
    if (run.failure) health.fail("local", run.failure, now);
    else health.ok("local", now);
  } finally {
    await unloadModel(model, env, doFetch);
  }
}

/** The cloud lane: one call at a time, stopped by the first failure, the budget or the clock. */
async function cloudLane(offered: LaneRow[], ctx: PassContext): Promise<void> {
  const { env, now, doFetch, ledger, budget, result, health } = ctx;
  // The only way to the cloud call below, and nothing private gets past it.
  const rows = offered.filter((row) => !holdsPrivateDetail(row.title, row.outlet));
  if (health.resting("cloud", now)) {
    result.cloud.failure = health.get("cloud").failure;
    return;
  }
  const size = deepseekLaneBatchSize(env);
  const price = priceSheet(env);
  for (let index = 0; index < rows.length && Date.now() < ctx.deadline; index += size) {
    const chunk = rows.slice(index, index + size);
    const estimate = batchEstimateUsd(chunk.length, price.inputPerM, price.outputPerM);
    const reservation = budget.reserve(estimate, now);
    if (!reservation) {
      result.cloud.budgetSpent = true;
      break;
    }
    result.cloud.ran = true;
    result.cloud.calls += 1;
    const call = await deepseekBatch(chunk, env, doFetch);
    budget.settle(reservation, call.ok ? estimate : 0);
    if (call.failure) {
      // The lane is down, not these rows: they wait, and no try is counted.
      result.cloud.failure = call.failure;
      health.fail("cloud", call.failure, now);
      break;
    }
    health.ok("cloud", now);
    for (const row of chunk) {
      const triage = call.byId.get(row.id);
      if (triage && triage.classified !== false) {
        result.answers.set(row.id, triage);
        result.cloudAnswered += 1;
      } else {
        // A good reply that skipped this row: that is about the row.
        ledger.markFailed(row.id, now);
      }
    }
  }
  result.cloud.spentTodayUsd = budget.snapshot(now).spentUsd;
}
