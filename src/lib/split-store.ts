/**
 * t2411 split-device accounting: which model classified each item, how much
 * DeepSeek it took, and which items are still queued for a retry. Counts are
 * kept per item with a timestamp so the API can answer "share in the last 1h /
 * 24h" without keeping the events themselves.
 */
export type Classifier = "deepseek" | "okkin";
export type RouteReason = "private" | "controversial" | "ds-fallback";

export interface CallRecord {
  id: string;
  classifiedBy: Classifier;
  reason: RouteReason | null;
  at: number;
  promptTokens?: number;
  completionTokens?: number;
  estimatedCostUsd?: number;
}

export interface SplitCounts {
  total: number;
  deepseek: number;
  okkin: number;
  private: number;
  controversial: number;
  fallback: number;
  ratio: { deepseek: number; okkin: number };
}

export interface TokenTotals {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  calls: number;
}

export type CallEntry = { id: string; classifiedBy: Classifier; reason: RouteReason | null };

export interface SplitStoreShape {
  calls: CallRecord[];
  queue: Map<string, { title: string; outlet: string; reason: RouteReason | null; since: number }>;
  tokens: TokenTotals;
  /** t2411: who classified each item, keyed by id, kept independent of the log. */
  callsById: Map<string, CallEntry>;
}

export const MAX_CALLS = 5_000;

export function emptySplit(): SplitStoreShape {
  return {
    calls: [],
    queue: new Map(),
    tokens: { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCostUsd: 0, calls: 0 },
    callsById: new Map(),
  };
}

export function recordCall(store: SplitStoreShape, call: CallRecord): void {
  store.calls.push(call);
  if (call.classifiedBy === "deepseek" && call.promptTokens !== undefined) {
    store.tokens.promptTokens += call.promptTokens ?? 0;
    store.tokens.completionTokens += call.completionTokens ?? 0;
    store.tokens.totalTokens += (call.promptTokens ?? 0) + (call.completionTokens ?? 0);
    store.tokens.estimatedCostUsd += call.estimatedCostUsd ?? 0;
    store.tokens.calls += 1;
  }
  store.callsById.set(call.id, { id: call.id, classifiedBy: call.classifiedBy, reason: call.reason });
  while (store.callsById.size > MAX_CALLS) {
    const oldest = store.callsById.keys().next().value;
    if (oldest === undefined) break;
    store.callsById.delete(oldest);
  }
  if (store.calls.length > MAX_CALLS) store.calls = store.calls.slice(-MAX_CALLS);
  store.queue.delete(call.id);
}

export function recordQueued(store: SplitStoreShape, id: string, title: string, outlet: string, reason: RouteReason | null, now = Date.now()): void {
  const existing = store.queue.get(id);
  // An item already waiting keeps its first "since"; a fallback reason is
  // kept unless the pre-check names a sharper one (private, controversial).
  if (existing) store.queue.set(id, { ...existing, reason: reason ?? existing.reason });
  else store.queue.set(id, { title, outlet, reason, since: now });
}

export function countSplit(calls: CallRecord[]): SplitCounts {
  const counts: SplitCounts = { total: 0, deepseek: 0, okkin: 0, private: 0, controversial: 0, fallback: 0, ratio: { deepseek: 0, okkin: 0 } };
  for (const call of calls) {
    counts.total += 1;
    if (call.classifiedBy === "deepseek") counts.deepseek += 1;
    else counts.okkin += 1;
    if (call.reason === "private") counts.private += 1;
    else if (call.reason === "controversial") counts.controversial += 1;
    else if (call.reason === "ds-fallback") counts.fallback += 1;
  }
  if (counts.total > 0) {
    counts.ratio = {
      deepseek: Math.round((counts.deepseek / counts.total) * 1000) / 10,
      okkin: Math.round((counts.okkin / counts.total) * 1000) / 10,
    };
  }
  return counts;
}

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

export interface SplitWindow {
  last1h: SplitCounts;
  last24h: SplitCounts;
  queued: number;
  tokens: TokenTotals;
  /** DeepSeek spend inside the last 24 h, USD (crew-lite estimate). */
  estimatedCost24h: number;
  /** Items queued for Okkin, by the reason they wait. */
  queueByReason: { private: number; controversial: number; "ds-fallback": number };
}

/** Counts for the last 1 h and 24 h, queue depth and DeepSeek spend. */
export function splitWindow(store: SplitStoreShape, now = Date.now()): SplitWindow {
  const in1h = store.calls.filter((call) => now - call.at <= HOUR_MS);
  const in24h = store.calls.filter((call) => now - call.at <= DAY_MS);
  const tokens24h = in24h.filter((call) => call.classifiedBy === "deepseek");
  const queueByReason = { private: 0, controversial: 0, "ds-fallback": 0 };
  for (const entry of store.queue.values()) {
    if (entry.reason) queueByReason[entry.reason] += 1;
  }
  return {
    last1h: countSplit(in1h),
    last24h: countSplit(in24h),
    queued: store.queue.size,
    tokens: { ...store.tokens },
    estimatedCost24h: Math.round(tokens24h.reduce((sum, call) => sum + (call.estimatedCostUsd ?? 0), 0) * 1e6) / 1e6,
    queueByReason,
  };
}

/**
 * t2411 re-queue: items marked asked during a pause (Okkin unreachable since
 * `since`) must be asked again. Their records are dropped from the call log
 * and they are put back in the Okkin queue until a model answers.
 */
export function requeuePaused(store: SplitStoreShape, since: number, items: { id: string; title: string; outlet: string; reason?: RouteReason | null }[]): number {
  const asked = new Set(items.map((item) => item.id));
  const before = store.calls.length;
  store.calls = store.calls.filter((call) => !(asked.has(call.id) && call.at >= since));
  for (const id of asked) store.callsById.delete(id);
  let requeued = 0;
  for (const item of items) {
    recordQueued(store, item.id, item.title, item.outlet, item.reason ?? "controversial", Date.now());
    requeued += 1;
  }
  if (store.calls.length !== before) store.tokens.calls = Math.max(0, store.tokens.calls - (before - store.calls.length));
  return requeued;
}
