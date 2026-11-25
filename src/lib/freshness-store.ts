/**
 * t2417 freshness store. The poller records, per item, when the source
 * published it (publishedAt), when this process first fetched it
 * (fetchedAt) and when it first reached a published snapshot (shownAt).
 * Only first times are kept, so a rebuild or a re-fetch never resets the lag.
 */
import { freshnessReport, LAG_24H_MS, MAX_SAMPLES, type FreshnessItem, type FreshnessReport } from "@/lib/lag-math";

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
 * Drops samples until there is room for the incoming row. Everything older than
 * the 24 h window goes first (it can no longer be measured), then the oldest
 * fetch, so a fresh row is never refused while a stale sample is kept. A full
 * scan only happens at the limit; the poller adds a few rows a minute.
 */
function evictOldestFetched(store: FreshnessStore, now: number): void {
  for (const [id, sample] of store.items) {
    if (now - (sample.fetchedAt ?? 0) > LAG_24H_MS) store.items.delete(id);
  }
  if (store.items.size < MAX_SAMPLES) return;
  let oldestId: string | null = null;
  let oldest = Number.POSITIVE_INFINITY;
  for (const [id, sample] of store.items) {
    const at = sample.fetchedAt ?? 0;
    if (at < oldest) {
      oldest = at;
      oldestId = id;
    }
  }
  if (oldestId != null) store.items.delete(oldestId);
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
  // geo-p95: the limit must drop the oldest FETCH, not the oldest insert. The
  // poller re-inserts by feed order every poll, so the first-inserted key is a
  // row that already left the 24 h window; evicting by insert order froze the
  // printable set (88 rows, 56 min stale) and the p95 read ~29 min behind.
  if (store.items.size >= MAX_SAMPLES) evictOldestFetched(store, fetchedAt);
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
