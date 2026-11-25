/**
 * t2417 freshness store. The poller records, per item, when the source
 * published it (publishedAt), when this process first fetched it
 * (fetchedAt) and when it first reached a published snapshot (shownAt).
 * Only first times are kept, so a rebuild or a re-fetch never resets the lag.
 */
import { BACKLOG_MS, freshnessReport, LAG_24H_MS, MAX_SAMPLES, type FreshnessItem, type FreshnessReport } from "@/lib/lag-math";

export type FreshnessSample = FreshnessItem;

export interface FreshnessStore {
  items: Map<string, FreshnessSample>;
  lastReport: FreshnessReport | null;
  /** geo-p95: rows dropped by the sample cap (a new row taking an old slot). */
  evicted?: number;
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
  const before = store.items.size;
  for (const [id, sample] of store.items) {
    if (now - (sample.fetchedAt ?? 0) > LAG_24H_MS) store.items.delete(id);
  }
  if (store.items.size < MAX_SAMPLES) {
    store.evicted = (store.evicted ?? 0) + (before - store.items.size);
    return;
  }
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
  store.evicted = (store.evicted ?? 0) + (before - store.items.size);
}

/**
 * geo-p95 readout: the buffer's shape at a glance. `insertedFirst` is the key
 * the old cap would have dropped; the desk's newest fetch should be well after
 * it. A large `pastWindow` means the cap is not keeping up; a `measured` set
 * mixed with rows older than the clock means the window is starving.
 */
export function freshnessShape(now = Date.now()): {
  samples: number;
  pastWindow: number;
  insertedFirst: string | null;
  shownInWindow: number;
  evicted: number;
  backwardStamps: number;
} {
  const store = freshStore();
  let pastWindow = 0;
  let backward = 0;
  let shownInWindow = 0;
  for (const sample of store.items.values()) {
    const at = sample.fetchedAt ?? 0;
    const inWindow = now - at <= LAG_24H_MS;
    if (!inWindow) pastWindow += 1;
    if (inWindow && sample.shown) shownInWindow += 1;
    if (at > now + 2 * 60_000) backward += 1;
  }
  return {
    samples: store.items.size,
    pastWindow,
    // geo-p95: a clean restart fetches the feeds in a fixed order, so when the
    // buffer fills every poll the FIRST key is always this same row and the
    // fresh rows land on the same feed-oldest slots each run. The count of
    // shown samples fetched inside the 24 h window is the number the p95 sees.
    insertedFirst: store.items.keys().next().value ?? null,
    shownInWindow,
    evicted: store.evicted ?? 0,
    backwardStamps: backward,
  };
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
  /** geo-p95: our own poll of the feeding feed added the id on this fetch. */
  ownPoll = false,
  /**
   * When the row became available. Pass null for a row already on the first
   * page we fetched. Omit only for callers that predate that distinction;
   * those samples keep the publish stamp as their start.
   */
  availableAt?: number | null,
): void {
  const availability = availableAt === undefined ? publishedAt : availableAt;
  const prev = store.items.get(id);
  if (prev) {
    if (prev.publishedAt == null && publishedAt != null) store.items.set(id, { ...prev, publishedAt });
    // geo-p95: the alias entry is written first; the row's own key follows in
    // the same poll, so a first fetch that is our poll marks it as ours.
    if (!prev.ownPoll && ownPoll) store.items.set(id, { ...prev, ownPoll: true });
    // The first observation stands. A later poll must not turn a census row
    // into a lag sample by copying an old publish stamp.
    return;
  }
  // geo-p95: the limit must drop the oldest FETCH, not the oldest insert. The
  // poller re-inserts by feed order every poll, so the first-inserted key is a
  // row that already left the 24 h window; evicting by insert order froze the
  // printable set (88 rows, 56 min stale) and the p95 read ~29 min behind.
  if (store.items.size >= MAX_SAMPLES) evictOldestFetched(store, fetchedAt);
  store.items.set(id, { id, publishedAt, fetchedAt, shownAt: fetchedAt, synthetic, shown: false, ownPoll, availableAt: availability });
}

/** geo-p95: fetched-to-shown beyond this is first-poll history, not lag. */
export const SHOWN_CUTOFF_MS = BACKLOG_MS;

/**
 * geo-p95: which rows a published snapshot may count as lag.
 * - A row the desk shows more than 30 min after this process first fetched it
 *   is first-poll history (the ledger already refuses rows older than 30 min
 *   as backlog): it is recorded shown=false, not as the worst lag. This is why
 *   a row whose sample the buffer dropped, then refused, then finally admitted
 *   no longer reads as ~a full day late.
 * - `coldStart` (the first snapshot after a clean restart) is not a lag sample:
 *   every row in it was fetched before the desk could show anything.
 * - `firstFetched` holds ids fetched since the desk last published; showing one
 *   of those late is real waiting, so it is still measured.
 */
export interface ShownOptions {
  coldStart?: boolean;
  firstFetched?: ReadonlySet<string>;
}

/** Stamps shownAt the first time an id reaches a published snapshot. */
export function markShown(
  store: FreshnessStore,
  ids: Iterable<string>,
  now: number,
  opts: ShownOptions = {},
): void {
  for (const id of ids) {
    const sample = store.items.get(id);
    if (!sample || sample.shown) continue;
    // A cold start admits the whole desk at once; nothing in it was waiting.
    if (opts.coldStart) {
      store.items.set(id, { ...sample, shown: false, shownAt: sample.fetchedAt ?? now });
      continue;
    }
    // A row fetched since the desk last published and only now shown was
    // waiting on the pipeline, so it is measured however late it is.
    if (opts.firstFetched?.has(id) === true) {
      store.items.set(id, { ...sample, shown: true, shownAt: Math.max(sample.fetchedAt ?? now, now) });
      continue;
    }
    // Otherwise the desk only admitted a row it already had: past the cutoff
    // that is first-poll history and the ledger calls it backlog, so it is
    // recorded as not shown instead of entering the p95 as the worst lag.
    const row = now - (sample.fetchedAt ?? now) <= SHOWN_CUTOFF_MS;
    store.items.set(id, {
      ...sample,
      shown: row,
      shownAt: row ? Math.max(sample.fetchedAt ?? now, now) : sample.fetchedAt ?? now,
    });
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
