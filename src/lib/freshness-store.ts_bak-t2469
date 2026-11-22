/**
 * t2417 freshness store. The poller records, per item, when the source
 * published it (publishedAt), when this process first fetched it
 * (fetchedAt) and when it first reached a published snapshot (shownAt).
 * Only first times are kept, so a rebuild or a re-fetch never resets the lag.
 */
import { freshnessReport, MAX_SAMPLES, type FreshnessItem, type FreshnessReport } from "@/lib/lag-math";

export type FreshnessSample = FreshnessItem;

export interface FreshnessStore {
  items: Map<string, FreshnessSample>;
  lastReport: FreshnessReport | null;
  /** t2468 (iter 1): rows whose feed stamp moved between two polls. */
  unstable?: number;
  unstableIds?: Set<string>;
  /** t2469: canonical url -> first raw url seen with it (triage lookup). */
  aliases?: Map<string, string>;
}

const globalStore = globalThis as unknown as { __datumFresh?: FreshnessStore };

export function freshStore(): FreshnessStore {
  if (!globalStore.__datumFresh) globalStore.__datumFresh = { items: new Map(), lastReport: null };
  return globalStore.__datumFresh;
}

export function resetFreshness(): void {
  freshStore().items.clear();
  freshStore().lastReport = null;
}

/**
 * Records an item seen for the first time in a fetch at `fetchedAt`.
 * publishedAt is the feed's own stamp, or null when the source gave none.
 */
export function recordPublished(
  store: FreshnessStore,
  id: string,
  publishedAt: number | null,
  fetchedAt: number,
  synthetic = false,
): void {
  const prev = store.items.get(id);
  if (prev) {
    if (prev.publishedAt == null && publishedAt != null) store.items.set(id, { ...prev, publishedAt });
    return;
  }
  if (store.items.size >= MAX_SAMPLES) {
    const oldest = store.items.keys().next().value;
    if (oldest !== undefined) store.items.delete(oldest);
  }
  store.items.set(id, { id, publishedAt, fetchedAt, shownAt: fetchedAt, synthetic, shown: false });
}

/** Stamps shownAt the first time an id reaches a published snapshot. */
export function markShown(store: FreshnessStore, ids: Iterable<string>, now: number): void {
  for (const id of ids) {
    const sample = store.items.get(id);
    if (!sample || sample.shown) continue;
    store.items.set(id, { ...sample, shown: true, shownAt: Math.max(sample.fetchedAt ?? now, now) });
  }
}

export function freshnessNow(now = Date.now()): FreshnessReport {
  const store = freshStore();
  const report = freshnessReport([...store.items.values()], now);
  store.lastReport = report;
  // t2468 (iter 1): how many rows were fetched with a feed stamp that later
  // moved (a page rendering one time on several rows). Measurement only.
  return { ...report, unstableStamps: store.unstable ?? 0 };
}

/** The raw rows, oldest first (tests and the daemon). */
export function freshnessRows(): FreshnessSample[] {
  return [...freshStore().items.values()];
}
