/**
 * t2411 split router. Every headline gets exactly one classifier:
 *
 *   private / controversial (local pre-check, no cloud)  -> Okkin
 *   everything else                                      -> DeepSeek
 *   DeepSeek refusal, error, timeout or crew-lite block   -> Okkin, reason
 *                                                           "ds-fallback"
 *
 * Okkin is throttled (concurrency 1, batches, cool-down). Its failures never
 * drop an item: the item stays in the queue and is retried on the next pass,
 * so once Okkin is reachable again the backlog drains itself.
 */
import { deepseekClassify, deepseekConcurrency } from "@/lib/deepseek";
import { classifyBatched, classifyOne, installedModels, isLocalRequest, okkinCooldownMs, pickModel, triagePrompt, UNCLASSIFIED, type Triage } from "@/lib/okkin";
import { routeIntent } from "@/lib/route-intent";
import { splitBag } from "@/lib/split-calls";
import { recordCall, recordQueued, type Classifier, type RouteReason } from "@/lib/split-store";
import { TRIAGE_RETRY_MAX_DEFAULT, triageRetryMax, type TriageLedger } from "@/lib/triage-ledger";
export type { TriageLedger } from "@/lib/triage-ledger";

export interface SplitItem {
  id: string;
  title: string;
  outlet: string;
}

export interface SplitVerdict {
  id: string;
  triage: Triage;
  classifiedBy: Classifier;
  reason: RouteReason | null;
}

export interface SplitPassResult {
  ran: boolean;
  /** Okkin model that answered, else null. */
  model: string | null;
  error: string | null;
  deepseek: number;
  okkin: number;
  fallback: number;
  /** Still queued for a retry (Okkin down, paused or refusing). */
  queued: number;
  classified: number;
  unclassified: number;
  byId: Map<string, Triage>;
  verdicts: SplitVerdict[];
  /** t2468: rows the real answer was empty/errored for (retried, then left untriaged). */
  empty?: number;
  /** t2468: rows the ledger already holds (not asked this pass). */
  skipped?: number;
  tookMs: number;
}

type Env = Record<string, string | undefined>;

/** Runs `work` over `items` with at most `limit` in flight, order kept. */
export async function mapLimit<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const lanes = Math.max(1, Math.min(limit, items.length));
  async function lane(): Promise<void> {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await work(items[index]!);
    }
  }
  await Promise.all(Array.from({ length: lanes }, lane));
  return results;
}

/**
 * Local pre-check, no network: private or controversial goes to Okkin, the
 * rest to DeepSeek. The reason travels with the item so the ledger can say
 * *why* Okkin saw it.
 */
export function preCheck(item: SplitItem): { model: Classifier; reason: RouteReason | null } {
  const intent = routeIntent(item.title, item.outlet);
  return intent.model === "okkin"
    ? { model: "okkin", reason: (intent.reason ?? "controversial") }
    : { model: "deepseek", reason: null };
}

/** True only for a live local Okkin origin: a paused host (127.0.0.1:9) is not one. */
export function okkinReachable(env: Env = process.env): boolean {
  const raw = (env.OLLAMA_HOST ?? "").trim() || "http://127.0.0.1:11434";
  const url = raw.startsWith("http://") || raw.startsWith("https://") ? raw : `http://${raw}`;
  return isLocalRequest(url) && new URL(url).port !== "9";
}

export function okkinPausedReason(env: Env = process.env): string | null {
  if (okkinReachable(env)) return null;
  return `Okkin is paused or unreachable (OLLAMA_HOST=${(env.OLLAMA_HOST ?? "").trim() || "unset"}); items stay queued and are retried`;
}

export function dsPrompt(item: SplitItem): string {
  return triagePrompt(item.title, item.outlet);
}

export interface SplitOptions {
  env?: Env;
  doFetch?: typeof fetch;
  dsFetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /**
   * t2409: stop starting new Okkin work once this epoch ms is reached. Items
   * not attempted stay queued (never fall back to rules); the next pass retries.
   */
  deadlineMs?: number;
  /** DeepSeek calls in flight; default deepseekConcurrency(env) (8). */
  concurrency?: number;
  /**
   * t2468: persistent triage ledger. A row with a non-empty answer is never
   * asked again; an empty/errored row retries at most TRIAGE_RETRY_MAX (3)
   * times with exponential backoff, then stays in the data untriaged.
   */
  ledger?: TriageLedger;
  /** t2468: retry budget for empty/errored rows (default TRIAGE_RETRY_MAX, 3). */
  retryMax?: number;
}

/**
 * t2468: does this triage carry a real, non-empty answer the ledger can bank?
 * An answer is real when the triage is classified and has a non-empty summary
 * or category (the "unclassified" placeholder is not an answer).
 */
export function triageHasAnswer(triage: Triage | undefined | null): boolean {
  if (!triage || triage.classified === false) return false;
  const summary = typeof triage.summary === "string" ? triage.summary.trim() : "";
  const category = typeof triage.category === "string" ? triage.category.trim() : "";
  return summary.length > 0 || (category.length > 0 && category !== "unclassified");
}

/**
 * One split pass over `items`. Never throws and never drops: an item is in
 * `verdicts` only when a model produced it, everything else is in the queue.
 */
export async function splitClassifyPass(items: SplitItem[], options: SplitOptions = {}): Promise<SplitPassResult> {
  const started = Date.now();
  const env = options.env ?? process.env;
  const doFetch = options.doFetch ?? fetch;
  const dsFetch = options.dsFetch ?? fetch;
  const now = options.now ?? Date.now;
  const store = splitBag();
  const result: SplitPassResult = {
    ran: false,
    model: null,
    error: null,
    deepseek: 0,
    okkin: 0,
    fallback: 0,
    queued: 0,
    classified: 0,
    unclassified: 0,
    byId: new Map(),
    verdicts: [],
    empty: 0,
    skipped: 0,
    tookMs: 0,
  };
  const cloud: SplitItem[] = [];
  const local = new Map<string, RouteReason>();
  // t2468: the persistent ledger. Rows it already holds an answer for, or has
  // spent their retries on, are not asked again (but stay in the data).
  const ledger = options.ledger;
  const retryMax = options.retryMax ?? triageRetryMax(env) ?? TRIAGE_RETRY_MAX_DEFAULT;
  const skip = new Set<string>();
  const passNow = now();
  for (const item of items) {
    if (ledger && ledger.holdOff(item.id, passNow)) {
      skip.add(item.id);
      continue;
    }
    const route = preCheck(item);
    if (route.model === "okkin") local.set(item.id, route.reason ?? "controversial");
    else cloud.push(item);
  }
  const skipped = items.filter((item) => skip.has(item.id)).length;
  result.empty = 0;
  result.skipped = 0;
  /** The ledger's verdict on one item: bank the answer, or count a failed try. */
  const book = (item: SplitItem, triage: Triage | null): void => {
    if (!ledger) return;
    if (triage && triageHasAnswer(triage)) ledger.markDone(item.id, now());
    else {
      ledger.markFailed(item.id, now(), retryMax);
      result.empty = (result.empty ?? 0) + 1;
    }
  };

  // DeepSeek lane, bounded parallel (default 8); every failure re-routes to Okkin.
  const settle = async (item: SplitItem, triage: Triage, reason: RouteReason | null, by: Classifier): Promise<void> => {
    // A DeepSeek-answered item that Okkin then saw is a fallback by definition.
    const why = by === "deepseek" ? null : reason;
    result.verdicts.push({ id: item.id, triage, classifiedBy: by, reason: why });
    result.byId.set(item.id, triage);
    result.classified += 1;
    if (by === "deepseek") result.deepseek += 1;
    else result.okkin += 1;
    recordCall(store, { id: item.id, classifiedBy: by, reason: why, at: now() });
  };
  const requeue = (item: SplitItem, reason: RouteReason): void => {
    local.set(item.id, reason);
    recordQueued(store, item.id, item.title, item.outlet, reason, now());
  };

  const concurrency = Math.max(1, Math.min(options.concurrency ?? deepseekConcurrency(env), Math.max(1, cloud.length)));
  await mapLimit(cloud, concurrency, async (item) => {
    // geo-p95: past the pass deadline no new DeepSeek call starts; the item
    // stays queued (never a rule guess) and the next pass picks it up.
    if (options.deadlineMs != null && now() >= options.deadlineMs) {
      requeue(item, "ds-fallback");
      result.fallback += 1;
      return;
    }
    const call = await deepseekClassify(item.title, item.outlet, dsPrompt(item), env, dsFetch);
    if (call.ok) {
      if (!triageHasAnswer(call.triage)) {
        // An empty verdict is not an answer: book a failed try, fall back.
        book(item, call.triage);
        requeue(item, "ds-fallback");
        result.fallback += 1;
        return;
      }
      book(item, call.triage);
      recordCall(store, {
        id: item.id,
        classifiedBy: "deepseek",
        reason: null,
        at: now(),
        promptTokens: call.usage.promptTokens,
        completionTokens: call.usage.completionTokens,
        estimatedCostUsd: call.usage.estimatedCostUsd,
      });
      result.deepseek += 1;
      result.classified += 1;
      result.byId.set(item.id, call.triage);
      result.verdicts.push({ id: item.id, triage: call.triage, classifiedBy: "deepseek", reason: null });
      return;
    }
    // t2411: refusal, error, timeout or proxy block -> Okkin, ds-fallback.
    book(item, null);
    requeue(item, "ds-fallback");
    result.fallback += 1;
  });

  // Okkin lane: whatever the pre-check sent there plus every DeepSeek fallback.
  // Keep the arrival order: private/controversial first, then fallbacks.
  const pending: SplitItem[] = items.filter((item) => local.has(item.id));
  const pendingReasons = new Map<string, RouteReason>(local);
  const paused = okkinPausedReason(env);
  if (pending.length > 0) {
    result.ran = true;
    if (!okkinReachable(env)) {
      // Okkin down or paused: keep every item queued, no rule fallback.
      result.error = paused;
      for (const item of pending) requeue(item, pendingReasons.get(item.id) ?? "controversial");
    } else {
      const installed = await installedModels(env, doFetch);
      const model = pickModel(installed, env);
      if (!model) {
        result.error = "Okkin is down (no model answered at 127.0.0.1:11434)";
        for (const item of pending) requeue(item, pendingReasons.get(item.id) ?? "controversial");
      } else {
        result.model = model;
        const byId = await classifyBatched(
          pending,
          (item) => classifyOne(item.title, item.outlet, model, env, doFetch),
          env,
          options.sleep,
          options.deadlineMs,
          now,
        );
        for (const item of pending) {
          const triage = byId.get(item.id) ?? UNCLASSIFIED;
          const reason = pendingReasons.get(item.id) ?? "controversial";
          if (triage.classified) await settle(item, triage, reason, "okkin");
          else requeue(item, reason);
        }
      }
    }
  }
  // Queued = still waiting for Okkin, from this pass or an earlier one.
  const passed = new Set(items.map((item) => item.id));
  // t2468: rows the ledger holds (answered once, or N tries spent) wait for no
  // model; they leave the Okkin queue and are shown as-is (never hidden).
  if (ledger) for (const id of skip) store.queue.delete(id);
  result.queued = [...store.queue.keys()].filter((id) => passed.has(id)).length;
  result.unclassified = result.queued;
  if (result.ran && result.model === null && result.queued > 0 && !result.error) result.error = "Okkin did not answer";
  result.skipped = skipped;
  result.tookMs = Math.max(1, Date.now() - started);
  return result;
}

export { okkinCooldownMs };
