import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { unzipSync, strFromU8 } from "fflate";

import { buildDesk, makeTicker } from "@/lib/assemble";
import { deskKeyState, deskState, markDirty, publishDesk, readDesk, lastPublishedAt, trackFlight } from "@/lib/desk-store";
import { BROWSER_AGENT, FEEDS, GDELT_INDEX, USER_AGENT, feedTimeoutMs, type Feed } from "@/lib/feeds";
import { beginHostFetch, finishHostFetch, hostDelayMs, parseRetryAfter, releaseHost, type HostBackoff } from "@/lib/host-backoff";
import { feedDelayMs, noteFeedFailure, type FeedBackoff } from "@/lib/feed-backoff";
import { ruleTriage } from "@/lib/classify";
import type { Triage } from "@/lib/okkin";
import { splitClassifyPass, type SplitPassResult } from "@/lib/split";
import { splitBag, queuedItems } from "@/lib/split-calls";
import { DISK_CHECK_MS, diskLow, guardDisk } from "@/lib/disk-guard";
import { splitWindow } from "@/lib/split-store";
import { TriageLedger } from "@/lib/triage-ledger";
import { journal } from "@/lib/journal";
import { METRICS_WINDOW_MS, logEvent, metricsEnabled, metricsLine, type LogOutcome } from "@/lib/log-line";
import { redactError, redactText } from "@/lib/redact";
import { nextPassAt, passDue } from "@/lib/triage-schedule";
import { okkinPassBudgetMs, passIntervalMs, triagePassBudgetMs, triagePassMaxRows } from "@/lib/triage-lane-config";
import { triageMode } from "@/lib/triage-lane-run";
import { ensembleTriageOn, itemsPerMinute, passLine, runCheapPass } from "@/lib/triage-pass";
import { mayFetch, newFetchBudget, recordFetch, type FetchBudget } from "@/lib/fetch-budget";
import { canonicalUrl } from "@/lib/url";
import type { Classification } from "@/lib/types";
import { feedBodyProblem, parseFeedDocument } from "@/lib/parse-feed";
import { expandPins, mentionUrls, pinsFromExport, type PlacePin } from "@/lib/pins";
import { isSeedMode, seedRawItems } from "@/lib/seed-fixture";
import type { DropLedger } from "@/lib/drop-log";
import { markShown, recordPublished, freshStore, freshnessNow } from "@/lib/freshness-store";
import { nextPollAt } from "@/lib/freshness";
import { availabilityAt } from "@/lib/lag-math";
import type { FeedHealth, GeoEvent, RawItem, Snapshot } from "@/lib/types";
import { createHash } from "node:crypto";

/** t2469: a repeat poll of an unchanged feed no longer rebuilds the desk. */
export interface FeedSlot {
  items: RawItem[];
  fetchedAt: number | null;
  nextAt: number;
  error: string | null;
  etag: string | null;
  modified: string | null;
}

interface Bag {
  slots: Map<string, FeedSlot>;
  pins: PlacePin[];
  pinKeys: Map<string, PlacePin>;
  gdeltSeen: Set<string>;
  gdeltFile: string | null;
  gdeltFetchedAt: number | null;
  gdeltError: string | null;
  gdeltNextAt: number;
  flight: Promise<void> | null;
  backfill: Promise<void> | null;
  seen: Map<string, number>;
  /**
   * t2468 (iter 1): url -> the feed stamp seen when this process FIRST fetched
   * it. A feed page renders one "latest" time across several rows, so such a
   * row's stamp can be hours newer than it really published; a stamp that
   * changes between polls proves it is only a render time.
   */
  stamped?: Map<string, number>;
  /** t2417: poll cycles per feed, for the jitter. */
  polls: Map<string, number>;
  /**
   * t2469: content revision per feed. Bumped only when a poll returns a new
   * body (or a different item set), so a 304 answer no longer forces a full
   * snapshot rebuild every cycle.
   */
  revs: Map<string, number>;
  timer: ReturnType<typeof setInterval> | null;
  hosts: Map<string, HostBackoff>;
  /** Timeouts and 5xx back off this feed only. 429/403 stay on `hosts`. */
  feedBackoff: Map<string, FeedBackoff>;
  inflight: Set<string>;
  synthetic: boolean;
  logged: boolean;
  /** Every run-of-show event before the depth window and before the rail cap. */
  deskOf: GeoEvent[];
  /**
   * geo-p95: rows this process first fetched while the desk was down (a clean
   * restart). The first snapshot after that is a cold start, and rows it shows
   * belong to the cold-start census, not to the p95.
   */
  coldFetched?: Set<string>;
  /** geo-p95: false until the first snapshot is published (cold start). */
  warmOnce?: boolean;
  /** B12/7: the last poll's added/removed row counts per feed (for /api/health). */
  pollChanges?: Map<string, { added: number; removed: number }>;
  ledger: DropLedger;
  /** Okkin progress for the current item set; null until a pass runs. */
  okkin: OkkinStatus | null;
  okkinTried: Set<string>;
  /** t2468: the persistent triage ledger (data/triage-ledger.jsonl). */
  triage?: TriageLedger;
  /** t2468: the store-answered ids were banked once this boot. */
  triageSeeded?: boolean;
  /** geo6: last time the in-memory ledger was written over its file. */
  triageCompactAt?: number;
  okkinFlight: Promise<void> | null;
  okkinSummaries: Record<string, string>;
  okkinAnnotations: Record<string, Triage>;
  /** B11/40: the per-feed hour budget and the ids already reported. */
  fetchBudget?: FetchBudget;
  fetchBudgetLogged?: Set<string>;
  /** G19: rolling 60 s counters for the optional --metrics line. */
  logMetrics?: { at: number; polls: number; refreshes: number; errors: number; latencies: number[] };
  /** B9/53: bumped whenever okkinAnnotations is replaced (the per-build memo). */
  okkinAnnotationsAt?: number;
  /** t2411: who classified each item ("deepseek"/"okkin") and why. */
  okkinCalls: Record<string, { classifiedBy: "deepseek" | "okkin"; reason: "private" | "controversial" | "ds-fallback" | null }>;
  /** t2411: ids currently queued for Okkin, with the reason they wait. */
  okkinQueue: Record<string, "private" | "controversial" | "ds-fallback">;
  /** geo-p95: last pass left work behind, so the next pass starts now. */
  okkinDrain?: boolean;
  /** geo-p95: a pass answered everything it offered. */
  okkinIdle?: boolean;
  /** t2548: epoch ms of the last triage pass; a pass is due per passIntervalMs. */
  triagePassAt?: number;
}

/**
 * Items per Okkin pass. t2397: a floor of 100/day needs headroom for new rows.
 * t2409: this is a *time* budget, not a drop limit -- whatever a pass does not
 * reach stays queued and goes first next pass.
 * geo-p95: 240 items/pass could not keep a ~5k backlog under the 5 min p95
 * goal, so a pass now offers up to 1500 items (DeepSeek answers 8 at a time).
 */
export const OKKIN_BATCH_LIMIT = 1500;
/** t2409: how long one background Okkin/split pass may run before yielding. */
const OKKIN_PASS_BUDGET_MS = 4 * 60_000;
/**
 * t2548: one triage pass per TRIAGE_PASS_INTERVAL_MS (15 min default, 1..19
 * min), with a 1 min slack so a row fetched just after a pass waits 14 min,
 * not 15. The 5 s kick below is only the clock; it no longer starts a pass.
 */
const OKKIN_TIMER_MS = 5_000;
/** geo-p95: the queue is drained back-to-back while the last pass found work. */
export const OKKIN_KICK_MS = OKKIN_TIMER_MS;
/** t2468: ceiling on one pass's offer; the offer itself is the open queue depth. */
export const OKKIN_BACKLOG_CAP = 1_500;
const OKKIN_TRIED_MAX = 20_000;
/**
 * Item 212/156: a hard ceiling on the per-url side tables (triage annotations,
 * summaries, call records, and the feed-stamp memo). They are keyed by URL and
 * nothing ever removed an entry, so a long-lived process grows by every row it
 * has ever seen. The cap is far above the live window (~4-5k rows), so it only
 * evicts history, never current rows; an evicted row keeps its ledger entry and
 * is simply shown untriaged if it ever comes back.
 */
const SIDE_TABLE_MAX = 25_000;

/**
 * B8/156: the per-url tables are pruned to ids the desk still holds. The cap
 * above only bites at 25k, far above the ~4-5k live rows, so a process that
 * runs for a day kept every row it had ever seen (annotations, summaries,
 * calls, queue, and the feed-stamp memo). Rows still in `keep` are never
 * touched: the ledger keeps ids, not the Triage, so a pruned annotation is an
 * answer lost, not a row re-asked.
 */
export function pruneRecord<V>(record: Record<string, V>, keep: Set<string> | Map<string, unknown>): number {
  let removed = 0;
  for (const key of Object.keys(record)) {
    if (keep.has(key)) continue;
    delete record[key];
    removed += 1;
  }
  return removed;
}

/** B8/158: same for a Set of ids (gdeltSeen). */
export function pruneSet(set: Set<string>, keep: Set<string> | Map<string, unknown>): number {
  let removed = 0;
  for (const key of [...set]) {
    if (keep.has(key)) continue;
    set.delete(key);
    removed += 1;
  }
  return removed;
}

/**
 * B8/57/156/157/161: the same rows were held several times (deskOf, the rail
 * and depth lists, and the per-url side tables). Runs after each pass, when
 * the desk for that pass is known: an entry keyed by an id the desk no longer
 * holds is history the ledger already banked. A row still on the desk is never
 * touched (it may be waiting for its answer).
 */
export function pruneSideTables(state: Bag = bag()): number {
  const keepIds = new Set<string>();
  for (const event of state.deskOf) {
    keepIds.add(event.id);
    keepIds.add(event.url);
    for (const source of event.sources) keepIds.add(source.url);
  }
  let removed = pruneRecord(state.okkinAnnotations, keepIds);
  removed += pruneRecord(state.okkinSummaries, keepIds);
  removed += pruneRecord(state.okkinCalls, keepIds);
  removed += pruneRecord(state.okkinQueue, keepIds);
  for (const id of [...state.okkinTried]) if (!keepIds.has(id)) state.okkinTried.delete(id);
  // B8/10: gdeltSeen remembers which daily export files were ingested; keep
  // yesterday's and today's (a mention can name either), never the archive.
  if (state.gdeltSeen.size > 4) pruneSet(state.gdeltSeen, new Set([...state.gdeltSeen].slice(-2)));
  // B8/161: the alias map (canonical url -> raw url) kept one entry per raw
  // url ever seen; keep the ones a row on the desk uses.
  const aliases = freshStore().aliases;
  if (aliases) {
    for (const [canon, raw] of [...aliases]) {
      if (keepIds.has(canon) || keepIds.has(raw)) continue;
      aliases.delete(canon);
      removed += 1;
    }
  }
  return removed;
}

/** Evicts the oldest inserted keys until the table is at `max` entries. */
export function boundMap<K, V>(map: Map<K, V>, max = SIDE_TABLE_MAX): void {
  let excess = map.size - max;
  if (excess <= 0) return;
  for (const key of map.keys()) {
    if (excess-- <= 0) break;
    map.delete(key);
  }
}

/** Same bound for the plain objects the desk persists in its bag. */
export function boundRecord<V>(record: Record<string, V>, max = SIDE_TABLE_MAX): Record<string, V> {
  const keys = Object.keys(record);
  let excess = keys.length - max;
  if (excess <= 0) return record;
  for (const key of keys) {
    if (excess-- <= 0) break;
    delete record[key];
  }
  return record;
}
/**
 * t2468: the persistent triage ledger. Answers survive restarts, so the
 * ~10k-18k tiny DeepSeek calls/hour spent re-triaging rows that were already
 * answered stop. Nothing is deleted from the desk: rows past TRIAGE_RETRY_MAX
 * failed tries stay in the data and are shown untriaged.
 */
export function triageLedgerPath(env: Record<string, string | undefined> = process.env): string {
  const raw = (env.TRIAGE_LEDGER_FILE ?? "").trim();
  if (raw) return raw;
  const dir = (env.DATUM_DIR ?? process.cwd()).trim() || process.cwd();
  return `${dir}/data/triage-ledger.jsonl`;
}

export function triageLedgerForTests(): TriageLedger {
  return bag().triage ?? new TriageLedger(null);
}

export interface OkkinStatus {
  ran: boolean;
  model: string | null;
  error: string | null;
  classified: number;
  unclassified: number;
  itemsPerMinute: number;
  tookMs: number;
  updatedAt: number;
}

const globalBag = globalThis as unknown as { __datum?: Bag };

function bag(): Bag {
  if (!globalBag.__datum) {
    globalBag.__datum = {
      slots: new Map(FEEDS.map((feed) => [feed.id, emptySlot()])),
      pins: [],
      pinKeys: new Map(),
      gdeltSeen: new Set(),
      gdeltFile: null,
      gdeltFetchedAt: null,
      gdeltError: null,
      gdeltNextAt: 0,
      flight: null,
      backfill: null,
      seen: new Map(),
      polls: new Map(),
      revs: new Map(),
      timer: null,
      hosts: new Map(),
      feedBackoff: new Map(),
      inflight: new Set(),
      synthetic: false,
      logged: false,
      deskOf: [],
      ledger: { ingested: 0, shown: 0, duplicates: 0, rejected: 0, reconciled: true, byReason: {}, byReasonRowsUnlisted: 0, records: [] },
      okkin: null,
      okkinTried: new Set(),
      okkinFlight: null,
      okkinSummaries: {},
      okkinAnnotations: {},
      okkinCalls: {},
      okkinQueue: {},
    };
  }
  const state = globalBag.__datum;
  state.pinKeys ??= new Map();
  state.revs ??= new Map();
  state.gdeltSeen ??= new Set();
  state.backfill ??= null;
  state.seen ??= new Map();
  state.timer ??= null;
  state.hosts ??= new Map();
  state.feedBackoff ??= new Map();
  state.inflight ??= new Set();
  state.synthetic ??= false;
  state.logged ??= false;
  state.deskOf ??= [];
  state.ledger ??= { ingested: 0, shown: 0, duplicates: 0, rejected: 0, reconciled: true, byReason: {}, byReasonRowsUnlisted: 0, records: [] };
  state.okkinTried ??= new Set();
  state.triage ??= new TriageLedger(triageLedgerPath());
  state.triageSeeded ??= false;
  state.okkinFlight ??= null;
  state.okkinSummaries ??= {};
  state.okkinAnnotations ??= {};
  state.okkinCalls ??= {};
  state.okkinQueue ??= {};
  return state;
}

/**
 * Attaches the last Okkin annotation. t2397: an item the model failed on (or
 * has not reached yet) is tagged by the rule classifier instead of being left
 * unclassified, so every row keeps a geo tag, category and summary.
 */
/** t2469: one badge per row. On boot the annotation map only holds the first
 *  ~275 rows' canonical keys, so the try/catch + regex fallback ran ruleTriage
 *  on thousands of rows per build. Key by the row's own url, then its canonical. */
function classifyEvent(event: GeoEvent, triage: Triage | undefined, summary: string | undefined, canonical: Map<string, string>, fallback: Map<string, Classification>): GeoEvent {
  if (triage?.classified) {
    return { ...event, classification: "okkin", geo: triage.geo, category: triage.category, summary: summary ?? triage.summary };
  }
  const key = canonical.get(event.url) ?? canonicalUrl(event.url);
  const known = key ? fallback.get(key) ?? fallback.get(event.url) : fallback.get(event.url);
  if (known === "okkin" && key && triage) return { ...event, classification: "okkin" };
  const rule = ruleTriage(event.title, event.outlet);
  return { ...event, classification: "rules", geo: rule.geo, category: rule.category, summary: rule.summary };
}

function emptySlot(): FeedSlot {
  return { items: [], fetchedAt: null, nextAt: 0, error: null, etag: null, modified: null };
}

/**
 * t2417 test hook: fetches one feed through the real refreshFeed path with a
 * clean slot, then returns what the slot held and what the request sent.
 */
export async function testRefreshFeed(feed: Feed, now: number, keepSlot = false): Promise<FeedSlot> {
  const state = bag();
  if (!keepSlot) state.slots.set(feed.id, emptySlot());
  state.hosts.clear();
  state.inflight.clear();
  // t2469: a test hook must not keep the host gate a real poll left behind
  // (the hook returns before releaseHost runs), or the next fetch is skipped.
  await refreshFeed(feed, now);
  return state.slots.get(feed.id) ?? emptySlot();
}

/**
 * R08 test hook: the per-feed content revision. A failure must never bump it
 * (no new content arrived); a 200 with a different item set must.
 */
export function testFeedRev(feedId: string): number {
  return bag().revs.get(feedId) ?? 0;
}

/** Fixture bench: every feed is due, and GDELT stays out of this pass. */
export function testForceDue(now: number): void {
  const state = bag();
  for (const feed of FEEDS) {
    const slot = state.slots.get(feed.id) ?? emptySlot();
    state.slots.set(feed.id, { ...slot, nextAt: now });
  }
  state.gdeltNextAt = now + 24 * 60 * 60_000;
  state.inflight.clear();
}

/** One production poll of the feeds that are due. */
export async function testRefreshDue(now: number): Promise<void> {
  await refreshDue(now);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

interface Upstream {
  status: number;
  bytes: Uint8Array;
  etag: string | null;
  modified: string | null;
  retryAt: number | null;
}

async function fetchUpstream(
  url: string,
  headers: Record<string, string>,
  limit: number,
  now: number,
  userAgent: string = USER_AGENT,
  timeoutMs: number = 12_000,
): Promise<Upstream> {
  const host = hostOf(url);
  const gates = bag().hosts;
  const opened = beginHostFetch(gates, host, now, bag().inflight);
  if (!opened.proceed) {
    return { status: 0, bytes: new Uint8Array(), etag: null, modified: null, retryAt: opened.retryAt };
  }
  try {
    const response = await fetch(url, {
      headers: { "user-agent": userAgent, accept: "*/*", ...headers },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
      redirect: "follow",
    });
    const retryAfter = parseRetryAfter(response.headers.get("retry-after"), now);
    const blocked = finishHostFetch(gates, host, response.status, now, retryAfter);
    const etag = response.headers.get("etag");
    const modified = response.headers.get("last-modified");
    if (blocked.retryAt != null) {
      await response.body?.cancel().catch(() => undefined);
      return { status: response.status, bytes: new Uint8Array(), etag, modified, retryAt: blocked.retryAt };
    }
    if (response.status === 304) return { status: 304, bytes: new Uint8Array(), etag, modified, retryAt: null };
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > limit) throw new Error("oversized");
    return { status: response.status, bytes: buffer, etag, modified, retryAt: null };
  } finally {
    releaseHost(bag().inflight, host);
  }
}

function hostRetry(url: string, now: number, fallback: number): number {
  const delay = hostDelayMs(bag().hosts.get(hostOf(url)), now);
  return now + Math.max(fallback, delay);
}

/** t2469: true when two polls returned the same items in the same shape. */
function sameItems(left: RawItem[], right: RawItem[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];
    if (!a || !b) return false;
    if (a.url !== b.url || a.seenAt !== b.seenAt) return false;
  }
  return true;
}

/** t2469: marks new feed content. deskKey() folds the sum in, so a quiet cycle
 *  keeps serving the warm snapshot instead of rebuilding it. */
function bumpRev(feedId: string): void {
  const revs = bag().revs;
  const next = (revs.get(feedId) ?? 0) + 1;
  revs.set(feedId, next);
  markDirty(!bag().synthetic);
}
/** t2417: a per-feed counter that lets the jitter move between polls. */
function stateCycle(feedId: string): number {
  const state = bag();
  const cycle = (state.polls.get(feedId) ?? 0) + 1;
  state.polls.set(feedId, cycle);
  return cycle;
}

/**
 * t2417: records publishedAt (the feed's own stamp, or null) and fetchedAt for
 * every item a fetch returned, so the lag metric has both ends of the chain.
 */
function recordFresh(feed: Feed, items: RawItem[], now: number): void {
  if (bag().synthetic) return;
  const slot = bag().slots.get(feed.id);
  const prevAt = slot?.fetchedAt ?? null;
  const seen = new Set((slot?.items ?? []).map((item) => item.url));
  const fresh = freshStore();
  // t2469: triage annotations are keyed by canonical URL, so learn every alias
  // here; the annotate pass used to run canonicalUrl over the whole desk on
  // every build, which was most of the 1.7 s build cost.
  const aliases = fresh.aliases ?? (fresh.aliases = new Map());
  for (const item of items) {
    const canonical = canonicalUrl(item.url);
    if (canonical && !aliases.has(canonical)) aliases.set(canonical, item.url);
  }
  recordFreshRows(items, now, prevAt, seen);
}

function recordFreshRows(items: RawItem[], now: number, prevAt: number | null, seen: ReadonlySet<string>): void {
  const store = freshStore();
  for (const item of items) {
    const parsed = Date.parse(item.seenAt);
    const published = Number.isFinite(parsed) && parsed > 0 && parsed <= now + 1_000 ? parsed : null;
    const known = store.items.get(item.url) != null;
    const canonical = canonicalUrl(item.url) ?? item.url;
    const aliasKnown = canonical === item.url || store.items.get(canonical) != null;
    // geo-p95: a row (or its alias) the buffer does not hold was first fetched
    // since the desk last published: if the desk shows it, it was waiting.
    const cold = (bag().coldFetched ??= new Set());
    if (!known) cold.add(item.url);
    if (!aliasKnown) cold.add(canonical);
    if (cold.size > 5_000) cold.clear();
    // A url still on the previous page is not newly available, even if the
    // sample was evicted and this poll inserts it again. A url that was
    // absent became available after the previous poll (or is census, when
    // this is the first page). The publish stamp is often hours older than
    // that and is not our lag.
    const available = seen.has(item.url) ? null : availabilityAt(published, now, prevAt);
    // geo-p95: this fetch IS our poll of the feed that publishes the row, so a
    // new id here arrived on our cadence: its wait is desk latency (see lag-math).
    recordPublished(store, item.url, published, now, false, true, available);
    if (!aliasKnown) recordPublished(store, canonical, published, now, false, true, available);
    // t2468 (iter 1): a stamp that moved means the feed re-renders one time on
    // several rows; the row itself was seen earlier than its latest stamp.
    if (published != null) {
      const marks = (bag().stamped ??= new Map());
      const first = marks.get(item.url);
      if (first == null) {
        marks.set(item.url, published);
        boundMap(marks);
      } else if (first !== published) noteUnstableStamp(store, item.url, canonical);
    }
  }
}

/** t2468 (iter 1): counts rows whose feed stamp moved between two polls. */
function noteUnstableStamp(store: ReturnType<typeof freshStore>, url: string, canonical: string | null): void {
  const known = store.unstableIds ?? (store.unstableIds = new Set());
  if (known.has(url)) return;
  known.add(url);
  if (canonical) known.add(canonical);
  store.unstable = (store.unstable ?? 0) + 1;
}

/** G19 metrics: one rolling window, reset when the line is printed. */
function metricsState(): { at: number; polls: number; refreshes: number; errors: number; latencies: number[] } {
  const state = bag();
  return (state.logMetrics ??= { at: Date.now(), polls: 0, refreshes: 0, errors: 0, latencies: [] });
}

function maybeLogMetrics(now: number): void {
  if (!metricsEnabled()) return;
  const metrics = metricsState();
  const windowMs = now - metrics.at;
  if (windowMs < METRICS_WINDOW_MS) return;
  console.log(JSON.stringify(metricsLine({
    polls: metrics.polls,
    refreshes: metrics.refreshes,
    errors: metrics.errors,
    latencies: metrics.latencies,
    windowMs,
    now,
  })));
  metrics.at = now;
  metrics.polls = 0;
  metrics.refreshes = 0;
  metrics.errors = 0;
  metrics.latencies = [];
}

/** What one refresh did, so the poll line can count a cycle without guessing. */
interface RefreshLogResult {
  outcome: LogOutcome;
  rows: number;
  error: string | null;
}

async function refreshFeed(feed: Feed, now: number): Promise<RefreshLogResult> {
  const state = bag();
  const slot = state.slots.get(feed.id) ?? emptySlot();
  const started = Date.now();
  // G19: every exit from this function leaves exactly one structured line.
  const done = (outcome: LogOutcome, rows: number, error: unknown = null): RefreshLogResult => {
    const line = logEvent({ kind: "refresh", feedId: feed.id, outcome, latencyMs: Date.now() - started, rows, error });
    const metrics = metricsState();
    metrics.refreshes += 1;
    if (outcome === "error") metrics.errors += 1;
    metrics.latencies.push(line.latencyMs ?? 0);
    if (metrics.latencies.length > 2_000) metrics.latencies.splice(0, metrics.latencies.length - 2_000);
    return { outcome, rows, error: line.error };
  };
  // A feed that just timed out or returned 5xx waits out its own clock.
  // Sibling feeds on the same host are not held for that.
  state.feedBackoff ??= new Map();
  const feedWait = feedDelayMs(state.feedBackoff.get(feed.id), now);
  if (feedWait > 0) {
    state.slots.set(feed.id, { ...slot, nextAt: now + feedWait });
    return done("held", slot.items.length);
  }
  // B11/40: one feed cannot be polled more than FETCH_BUDGET_PER_HOUR times an
  // hour, whatever pulled it into the due list; the desk reports a line and
  // the other feeds are unaffected.
  state.fetchBudget ??= newFetchBudget(now);
  if (!mayFetch(state.fetchBudget, feed.id, now)) {
    if (!state.fetchBudgetLogged?.has(feed.id)) {
      (state.fetchBudgetLogged ??= new Set()).add(feed.id);
      console.error(`datum feed ${feed.id} fetching too often; held for the rest of the hour`);
    }
    return done("held", slot.items.length);
  }
  recordFetch(state.fetchBudget, feed.id, now);
  // t2397: the fuller agent fixes Arab News' 403; the Accept-Language header
  // asks the edge for the English edition (first hop only, never forwarded).
  const headers: Record<string, string> =
    feed.agent === "browser" ? { "accept-language": "en-US,en;q=0.9" } : {};
  if (slot.etag) headers["if-none-match"] = slot.etag;
  if (slot.modified) headers["if-modified-since"] = slot.modified;
  try {
    const response = await fetchUpstream(
      feed.url,
      headers,
      2_000_000,
      now,
      feed.agent === "browser" ? BROWSER_AGENT : USER_AGENT,
      feedTimeoutMs(feed),
    );
    if (response.retryAt != null && (response.status === 0 || response.status === 429 || response.status === 403)) {
      // R08: health is part of the snapshot revision (W08-4), so a poll that
      // starts failing (or changes how it fails) is a desk change even when no
      // row moved. Without this the poller sees a clean key and never
      // republishes, so an open tab keeps the pre-outage copy until some other
      // feed brings a headline or the 15 min stale refresh fires.
      const error = response.status === 0 ? slot.error : String(response.status);
      if (error !== slot.error) markDirty(!bag().synthetic);
      bag().slots.set(feed.id, {
        ...slot,
        nextAt: response.retryAt,
        error,
      });
      const reason = response.status === 0 ? (slot.error ?? "network") : String(response.status);
      return done("error", slot.items.length, reason);
    }
    if (response.status === 304) {
      // t2469: unchanged body; the validator that matters is the one we sent.
      // X02-3: a 304 carrying a different ETag must not be adopted, or the next
      // poll sends a validator for a body we never received and wedges stale.
      // R08: a 304 that clears a previous error is still a health change.
      if (slot.error != null) markDirty(!bag().synthetic);
      bag().feedBackoff?.delete(feed.id);
      bag().slots.set(feed.id, { ...slot, fetchedAt: now, nextAt: nextPollAt(feed, now, stateCycle(feed.id), true), error: null, etag: slot.etag ?? response.etag, modified: slot.modified ?? response.modified });
      return done("unchanged", slot.items.length);
    }
    if (response.status < 200 || response.status >= 300) throw new Error(String(response.status));
    const body = new TextDecoder().decode(response.bytes);
    // X02-2: an empty or cut 200 is a failed poll, not a feed that went quiet.
    // Throwing keeps slot.items, names the error and lets the catch below count
    // the failure; a well-formed empty channel still falls through to zero rows.
    const bodyProblem = feedBodyProblem(feed, body);
    if (bodyProblem) throw new Error(bodyProblem);
    const items = parseFeedDocument(feed, body, now);
    // T01r2-1: a well-formed channel with zero items is not news, and it is
    // not a quiet feed either — it is the same data-loss event as a zero-byte
    // body. If this feed already holds rows, keep them and name the empty
    // channel as the failure; otherwise a transient upstream stub wipes the
    // source off the rail with no failure line anywhere.
    if (items.length === 0 && slot.items.length > 0) throw new Error("empty channel");
    recordFresh(feed, items, now);
    // t2469: a 200 whose item set is identical (a feed that rewrites an empty
    // channel or resends the same page without a validator) is not new work.
    const changed = slot.fetchedAt == null || !sameItems(slot.items, items);
    if (changed) bumpRev(feed.id);
    // R08: identical rows that clear an error are still a health change.
    else if (slot.error != null) markDirty(!bag().synthetic);
    // B12/7: what the poll changed, so a re-render (0/0) reads differently from
    // new news (n/0) and from a scroll-off (0/m) in the one line per poll.
    if (changed) {
      const before = new Set(slot.items.map((row) => row.url));
      const after = new Set(items.map((row) => row.url));
      const added = items.filter((row) => !before.has(row.url)).length;
      const removed = slot.items.filter((row) => !after.has(row.url)).length;
      const count = (bag().pollChanges ??= new Map<string, { added: number; removed: number }>());
      count.set(feed.id, { added, removed });
      if (count.size > 200) count.clear();
      if (added > 0 || removed > 0) console.error(`datum feed ${feed.id} +${added} -${removed} rows=${items.length}`);
    }
    bag().feedBackoff?.delete(feed.id);
    bag().slots.set(feed.id, {
      items,
      fetchedAt: now,
      nextAt: nextPollAt(feed, now, stateCycle(feed.id), true),
      error: null,
      etag: response.etag ?? slot.etag,
      modified: response.modified ?? slot.modified,
    });
    return done("ok", items.length);
  } catch (error) {
    // Item 176: an upstream error can quote the request URL (and its query).
    // B12/4: a network error used to collapse to the word "failed", losing
    // DNS vs reset vs TLS; keep the class and the first words of the cause,
    // redacted like every other upstream message.
    const message = error instanceof Error ? error.name === "TimeoutError" ? "timeout" : redactText(error.message).slice(0, 120) : "failed";
    const stateNow = bag();
    stateNow.feedBackoff ??= new Map();
    const failed = noteFeedFailure(stateNow.feedBackoff.get(feed.id), now);
    stateNow.feedBackoff.set(feed.id, failed);
    // R08: the error text is part of the snapshot revision (W08-4). Dirty the
    // desk when it changes so the poller republishes the health state; the
    // feed's content revision is untouched (this is not new content).
    if (slot.error !== message) markDirty(!stateNow.synthetic);
    // Host 429/403 delay still wins when it is longer. The flat 15 min floor
    // is gone: this feed's own exponential clock is the wait.
    const nextAt = Math.max(hostRetry(feed.url, now, 0), failed.until);
    stateNow.slots.set(feed.id, { ...slot, nextAt, error: message });
    console.error(`datum feed ${feed.id} ${message}`);
    return done("error", slot.items.length, message);
  }
}

function unzipText(bytes: Uint8Array): string {
  const files = unzipSync(bytes);
  const name = Object.keys(files)[0];
  if (!name) throw new Error("empty zip");
  return strFromU8(files[name]);
}

const PIN_KEEP = 36 * 60 * 60 * 1000;
/** A snapshot build slower than this is logged; requests no longer rebuild. */
const COLD_SLOW_MS = 1_500;

function rememberPins(pins: PlacePin[], now: number) {
  const state = bag();
  for (const pin of pins) {
    if (pin.geoType !== 3 && pin.geoType !== 4) continue;
    const key = canonicalUrl(pin.url);
    if (!key) continue;
    const addedAt = pin.addedAt ?? now;
    if (now - addedAt > PIN_KEEP) continue;
    const prev = state.pinKeys.get(key);
    if (!prev || addedAt >= (prev.addedAt ?? 0)) state.pinKeys.set(key, { ...pin, url: key, addedAt });
  }
  for (const [key, pin] of state.pinKeys) {
    if (pin.addedAt != null && now - pin.addedAt > PIN_KEEP) state.pinKeys.delete(key);
  }
  state.pins = [...state.pinKeys.values()];
}

function fileStamp(url: string): number | null {
  const match = url.match(/(\d{14})\.export/);
  const raw = match?.[1];
  if (!raw) return null;
  return Date.UTC(
    Number(raw.slice(0, 4)),
    Number(raw.slice(4, 6)) - 1,
    Number(raw.slice(6, 8)),
    Number(raw.slice(8, 10)),
    Number(raw.slice(10, 12)),
    Number(raw.slice(12, 14)),
  );
}

function exportName(ms: number): string {
  const date = new Date(ms);
  const part = (value: number) => String(value).padStart(2, "0");
  const stamp = `${date.getUTCFullYear()}${part(date.getUTCMonth() + 1)}${part(date.getUTCDate())}${part(date.getUTCHours())}${part(date.getUTCMinutes())}${part(date.getUTCSeconds())}`;
  return `https://data.gdeltproject.org/gdeltv2/${stamp}.export.CSV.zip`;
}

async function ingestExport(url: string, now: number, mentionUrl?: string) {
  const state = bag();
  if (state.gdeltSeen.has(url)) return;
  const events = await fetchUpstream(url.replace(/^http:/, "https:"), {}, 5_000_000, now);
  if (events.retryAt != null && (events.status === 0 || events.status === 429 || events.status === 403)) {
    throw new Error(events.status === 0 ? "backoff" : String(events.status));
  }
  if (events.status === 404) {
    state.gdeltSeen.add(url);
    return;
  }
  if (events.status < 200 || events.status >= 300) throw new Error(`export ${events.status}`);
  let pins = pinsFromExport(unzipText(events.bytes));
  if (mentionUrl) {
    const mentions = await fetchUpstream(mentionUrl.replace(/^http:/, "https:"), {}, 8_000_000, now);
    if (mentions.retryAt == null && mentions.status >= 200 && mentions.status < 300) {
      pins = expandPins(pins, mentionUrls(unzipText(mentions.bytes)));
    }
  }
  rememberPins(pins, now);
  state.gdeltSeen.add(url);
}

function startBackfill(latest: string) {
  const state = bag();
  if (state.backfill) return;
  const start = fileStamp(latest);
  if (start == null) return;
  state.backfill = (async () => {
    for (let step = 1; step <= 16; step += 1) {
      const url = exportName(start - step * 15 * 60 * 1000);
      try {
        await ingestExport(url, Date.now());
      } catch {
        /* a missing quarter-hour file is skipped */
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  })().finally(() => {
    bag().backfill = null;
  });
}

async function refreshGdelt(now: number): Promise<void> {
  const state = bag();
  const started = Date.now();
  const done = (outcome: LogOutcome, error: unknown = null): void => {
    logEvent({ kind: "refresh", feedId: "gdelt", outcome, latencyMs: Date.now() - started, rows: 0, error });
  };
  try {
    const index = await fetchUpstream(GDELT_INDEX, {}, 20_000, now);
    if (index.retryAt != null && (index.status === 0 || index.status === 429 || index.status === 403)) {
      if (index.status !== 0) state.gdeltError = String(index.status);
      state.gdeltNextAt = index.retryAt;
      done("error", index.status === 0 ? "network" : String(index.status));
      return;
    }
    if (index.status < 200 || index.status >= 300) throw new Error(String(index.status));
    const lines = new TextDecoder().decode(index.bytes).trim().split(/\r?\n/);
    const exportUrl = lines[0]?.trim().split(/\s+/).pop();
    const mentionUrl = lines[1]?.trim().split(/\s+/).pop();
    if (!exportUrl || !mentionUrl) throw new Error("index");
    if (!state.gdeltSeen.has(exportUrl)) await ingestExport(exportUrl, now, mentionUrl);
    state.gdeltFile = exportUrl;
    startBackfill(exportUrl);
    state.gdeltFetchedAt = now;
    state.gdeltNextAt = now + 15 * 60_000;
    state.gdeltError = null;
    done("ok");
  } catch (error) {
    state.gdeltError = error instanceof Error ? redactText(error.message).slice(0, 120) : "failed";
    state.gdeltNextAt = hostRetry(GDELT_INDEX, now, 15 * 60_000);
    done("error", state.gdeltError);
  }
}

/**
 * t2469: lanes are independent. The old 4 lanes queued 120+ feeds behind one
 * slow host, and the 400 ms pause after every feed inside a lane (500 ms cycles
 * x 4 = the whole cycle idle time once many feeds were due at the same second).
 */
export const POLL_LANES = 24;
export const LANE_PAUSE_MS = 25;

async function pool(hosts: string[][], worker: (feed: Feed) => Promise<unknown>): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(POLL_LANES, hosts.length) }, async () => {
    while (cursor < hosts.length) {
      const group = hosts[cursor];
      cursor += 1;
      if (!group) continue;
      for (const feedId of group) {
        const feed = FEEDS.find((item) => item.id === feedId);
        if (!feed) continue;
        await worker(feed);
        if (LANE_PAUSE_MS > 0) await new Promise((resolve) => setTimeout(resolve, LANE_PAUSE_MS));
      }
    }
  });
  await Promise.all(runners);
}

async function refreshDue(now: number): Promise<void> {
  const state = bag();
  // t2469: hot feeds first. Every host keeps its per-host lock, so grouping
  // them into the pool unchanged is safe; ordering only decides which host
  // starts first, and wires/broadcasters (fast lane) carry the breaking rows.
  const due = FEEDS.filter((feed) => (state.slots.get(feed.id)?.nextAt ?? 0) <= now)
    .sort((a, b) => hotRank(a) - hotRank(b) || (state.slots.get(a.id)?.nextAt ?? 0) - (state.slots.get(b.id)?.nextAt ?? 0));
  const order = new Map(due.map((feed, index) => [feed.id, index]));
  const groups = new Map<string, { ids: string[]; rank: number }>();
  for (const feed of due) {
    const host = hostOf(feed.url);
    const slot = groups.get(host) ?? { ids: [], rank: order.get(feed.id) ?? 0 };
    slot.ids.push(feed.id);
    groups.set(host, slot);
  }
  const hosts = [...groups.entries()].sort((a, b) => a[1].rank - b[1].rank).map(([, slot]) => slot.ids);
  const started = Date.now();
  const results: RefreshLogResult[] = [];
  const tasks: Promise<void>[] = [
    pool(hosts, async (feed) => {
      results.push(await refreshFeed(feed, now));
    }),
  ];
  if (state.gdeltNextAt <= now) tasks.push(refreshGdelt(now));
  await Promise.all(tasks);
  // G19: the poll line closes the cycle. `rows` is what the feeds now hold,
  // not what this cycle added; `partial` means at least one refresh errored.
  const failed = results.find((result) => result.outcome === "error") ?? null;
  logEvent({
    kind: "poll",
    feedId: null,
    outcome: due.length === 0 ? "skipped" : failed ? "partial" : "ok",
    latencyMs: Date.now() - started,
    rows: results.reduce((sum, result) => sum + result.rows, 0),
    error: failed?.error ?? null,
  });
  metricsState().polls += 1;
}

/** t2469: fast lane (wires, broadcasters, physical alerts) starts first. */
function hotRank(feed: Feed): number {
  if (feed.layer === "physical") return 0;
  if (feed.outletClass === "wire" || feed.outletClass === "broadcaster") return 1;
  return 2;
}


/**
 * Item 175: a timeout on the latest attempt does not erase content that is
 * still fresh. Health used to call a feed failed the moment one attempt
 * errored, so 10 good items fetched two minutes ago counted as zero coverage.
 */
export function feedHealthOk(
  slot: { fetchedAt?: number | null; error?: string | null } | undefined,
  feed: Pick<Feed, "intervalMs">,
  now = Date.now(),
): boolean {
  if (!slot?.fetchedAt) return false;
  if (!slot.error) return true;
  return now - slot.fetchedAt < Math.max(15 * 60_000, feed.intervalMs * 2);
}

function health(): FeedHealth[] {
  const state = bag();
  const now = Date.now();
  const feeds = FEEDS.map((feed) => {
    const slot = state.slots.get(feed.id);
    return {
      id: feed.id,
      label: feed.label,
      ok: feedHealthOk(slot, feed, now),
      error: slot?.error ?? null,
      fetchedAt: slot?.fetchedAt ?? null,
      count: slot?.items.length ?? 0,
    };
  });
  feeds.push({
    id: "gdelt",
    label: "GDELT places",
    ok: Boolean(state.gdeltFetchedAt && !state.gdeltError),
    error: state.gdeltError,
    fetchedAt: state.gdeltFetchedAt,
    count: state.pins.length,
  });
  return feeds;
}

/**
 * t2397: the ledger is also written to the server log, one line per build, so
 * a drop is never silent even if nobody opens the rail's accounting line. A
 * changed ledger (new reasons or totals) is logged immediately; an unchanged
 * one at most every ten minutes.
 */
let lastLedgerLine = "";
let lastLedgerAt = 0;

export function ledgerLine(ledger: DropLedger): string {
  const reasons = Object.entries(ledger.byReason)
    .sort((a, b) => b[1] - a[1])
    .map(([reason, count]) => `${reason}=${count}`)
    .join(" ");
  const unlisted = ledger.byReasonRowsUnlisted ? ` unlisted=${ledger.byReasonRowsUnlisted}` : "";
  return `datum ledger ingested=${ledger.ingested} shown=${ledger.shown} duplicates=${ledger.duplicates} rejected=${ledger.rejected} reconciled=${ledger.reconciled} reasons[${reasons}]${unlisted}`;
}

function logLedger(ledger: DropLedger, now = Date.now()): void {
  const line = ledgerLine(ledger);
  if (line === lastLedgerLine && now - lastLedgerAt < 10 * 60_000) return;
  lastLedgerLine = line;
  lastLedgerAt = now;
  console.error(line);
}

/**
 * t2397: the classifier's verdict per desk key. Okkin's last annotation wins;
 * a row the model has not reached gets the rule fallback, which the build
 * records as `classified: false` (shown as `rules`). Nothing is left without
 * a call, so a model outage costs tags, not items.
 */
function triageMap(state: Bag, cache?: TrieMapMemo): Map<string, Classification> {
  const calls = new Map<string, Classification>();
  const base = state.okkinAnnotations ?? {};
  const keys = Object.keys(base);
  if (keys.length === 0) return calls;
  // t2469: annotations are keyed by canonical url; reuse the alias map the
  // poller keeps instead of re-canonicalising every url on every build.
  // B9/53: one build asked for this map twice (the build and the annotate
  // pass); when a build passes its memo the second call reuses the first map.
  const memo = cache?.triage;
  if (memo && memo.entries === keys.length && memo.at === state.okkinAnnotationsAt) return memo.map;
  const aliases = freshStore().aliases;
  for (const [key, triage] of Object.entries(base)) {
    calls.set(key, triage.classified ? "okkin" : "rules");
    const raw = aliases?.get(key);
    if (raw) calls.set(raw, triage.classified ? "okkin" : "rules");
  }
  if (cache) cache.triage = { entries: keys.length, at: state.okkinAnnotationsAt, map: calls };
  return calls;
}

/**
 * B9/53: per-build memo for derived maps. A build is one `snapshot()` call,
 * so the object lives that long; nothing survives into the next build.
 */
export interface TrieMapMemo {
  triage?: { entries: number; at: number | undefined; map: Map<string, Classification> };
}

/** B9/53: the memo returns the same map while the annotation object is unchanged. */
export function triageMapForTest(
  state: { okkinAnnotations: Record<string, unknown>; okkinAnnotationsAt?: number },
  memo?: TrieMapMemo,
): Map<string, Classification> {
  return triageMap(state as unknown as Bag, memo);
}

/** Item 1: yields to the event loop every CHUNK rows (see assemble.ts). */
const SNAPSHOT_CHUNK = 64;
/** Item 1: one time-gated ticker for every phase, so ticks track CPU not rows. */
const yieldToLoop = makeTicker(() => new Promise<void>((resolve) => setImmediate(resolve)));

export async function snapshot(now = Date.now()): Promise<Snapshot> {
  const state = bag();
  const raw = FEEDS.flatMap((feed) => state.slots.get(feed.id)?.items ?? []);
  // Read every mutable input before the first await: the poller can write
  // `state` while this build is yielding, and half of one poll's annotations
  // mixed into half of another's is exactly the kind of drift the ledger
  // reconcile would catch one build late.
  const annotations = state.okkinAnnotations ?? {};
  const summaries = state.okkinSummaries ?? {};
  const aliases = freshStore().aliases ?? new Map<string, string>();
  const buildMemo: TrieMapMemo = {};
  const fallback = triageMap(state, buildMemo);
  const tBuild = Date.now();
  const built = await buildDesk(raw, state.pins, now, state.seen, undefined, fallback, yieldToLoop);
  if (process.env.DATUM_TIMING) console.error(`    snapshot buildDesk ${Date.now() - tBuild}ms rows=${raw.length}`);
  // SPEC.md:8,35: buildDesk already capped the political rail at 100 after the
  // window filter, must-see ahead of ordinary. Take that list as-is: re-slicing
  // or re-sorting here would split the ceiling from the ledger's rail split.
  // There is no per-outlet cap (SPEC.md:18), so a prolific outlet keeps every
  // row inside the 100-row volume ceiling; nothing is hidden by class.
  const events = built.rail;
  const depth = built.depth;
  const seen = new Map<string, number>();
  for (const event of built.rail) seen.set(event.id, event.firstSeen);
  for (const event of built.depth) if (!seen.has(event.id)) seen.set(event.id, event.firstSeen);
  state.seen = seen;
  state.deskOf = built.deskOf;
  state.ledger = built.ledger;
  logLedger(built.ledger);
  const feeds = health();
  const anyOk = feeds.some((feed) => feed.ok);
  const anyFail = feeds.some((feed) => feed.error);
  // W08-4: this revision is also the /api/events ETag, and the client's 304
  // branch never touches `feeds`. Hash feed health beside the rows, or a feed
  // that starts failing with unchanged content (429/403/timeout keeps its last
  // items and stays "ok" for its freshness window) is never renamed in an open
  // tab, so a dead source keeps looking healthy until some headline moves.
  const feedState = feeds
    .map((feed) => `${feed.id}:${feed.ok ? 1 : 0}:${feed.error ?? "-"}:${feed.count}`)
    .join("|");
  const revision = createHash("sha256")
    .update(`${events.map((event) => `${event.id}:${event.mustSee ? 1 : 0}:${event.lat ?? ""}`).join("|")}|feeds|${feedState}`)
    .digest("hex")
    .slice(0, 16);
  const fetchedAt = feeds.reduce<number | null>((latest, feed) => {
    if (!feed.fetchedAt) return latest;
    return latest == null ? feed.fetchedAt : Math.max(latest, feed.fetchedAt);
  }, null);
  // Item 1: the annotation pass was 160-230 ms of pure synchronous map; it
  // yields like the rest of the build.
  const annotateAll = async (list: GeoEvent[]): Promise<GeoEvent[]> => {
    const out: GeoEvent[] = [];
    for (let i = 0; i < list.length; i += 1) {
      if (i % SNAPSHOT_CHUNK === 0) await yieldToLoop();
      const event = list[i]!;
      out.push(classifyEvent(event, annotations[event.id], summaries[event.id], aliases, fallback));
    }
    return out;
  };

  const pending = state.synthetic ? [] : pendingLabels(state);
  const phase = state.synthetic || (!state.flight && pending.length === 0) ? "settled" : "fetching";
  const tAnnotate = Date.now();
  const annotatedEvents = await annotateAll(events);
  const annotatedDepth = await annotateAll(depth);
  const annotatedDesk = await annotateAll(built.deskOf);
  if (process.env.DATUM_TIMING) console.error(`    snapshot annotate ${Date.now() - tAnnotate}ms events=${events.length} depth=${depth.length}`);
  return {
    events: annotatedEvents,
    depth: annotatedDepth,
    fetchedAt,
    stale: !anyOk,
    partial: anyFail && anyOk,
    revision,
    feeds,
    generatedAt: now,
    phase,
    parsed: raw.length,
    pending,
    synthetic: state.synthetic,
    ledger: built.ledger,
    deskOf: annotatedDesk,
    summaries,
    okkinSplit: splitWindow(splitBag(), Date.now()),
    okkin: state.okkin
      ? {
          ran: state.okkin.ran,
          model: state.okkin.model,
          error: state.okkin.error,
          classified: state.okkin.classified,
          unclassified: state.okkin.unclassified,
          itemsPerMinute: state.okkin.itemsPerMinute,
          tookMs: state.okkin.tookMs,
          updatedAt: state.okkin.updatedAt,
        }
      : null,
  };
}

function pendingLabels(state: Bag): string[] {
  const pending = FEEDS.filter((feed) => {
    const slot = state.slots.get(feed.id);
    return !slot?.fetchedAt && !slot?.error;
  }).map((feed) => feed.label);
  if (!state.gdeltFetchedAt && !state.gdeltError) pending.push("GDELT places");
  return pending;
}

/** geo-p95: the first snapshot after a restart is a cold start, not lag. */
function shownOptions(state: Bag): { coldStart: boolean; firstFetched: ReadonlySet<string> } {
  return { coldStart: !state.warmOnce, firstFetched: state.coldFetched ?? EMPTY_SET };
}

const EMPTY_SET: ReadonlySet<string> = new Set();

/** t2469: one publish per quiet window. The stored row set is reused and only
 * the stamp moves, so a quiet desk keeps a truthful "updated" time without a
 * 1.7 s rebuild every 15 min. */
async function ensureFresh(now: number): Promise<Snapshot> {
  const state = bag();
  const built = await snapshot(now);
  markDirty(!state.synthetic);
  const shown: string[] = [];
  for (const event of [...built.events, ...built.depth]) {
    for (const source of event.sources) {
      shown.push(source.url);
      const canonical = canonicalUrl(source.url);
      if (canonical) shown.push(canonical);
    }
  }
  markShown(freshStore(), shown, now, shownOptions(state));
  publishDesk(deskKey(), built);
  publishedVersion = deskKeyState().version;
  return built;
}

/** t2469: a stale mark that only says the feeds are quiet, not that the desk broke. */
function markQuiet(snap: Snapshot): Snapshot {
  return { ...snap, stale: false };
}

function loadSeed(now: number): void {
  const state = bag();
  const items = seedRawItems(now);
  const used = new Set<string>();
  for (const feed of FEEDS) {
    const mine = used.has(feed.outlet) ? [] : items.filter((item) => item.outlet === feed.outlet);
    used.add(feed.outlet);
    state.slots.set(feed.id, {
      items: mine,
      fetchedAt: now,
      nextAt: now + feed.intervalMs,
      error: null,
      etag: null,
      modified: null,
    });
  }
  state.synthetic = true;
  state.gdeltFetchedAt = now;
  state.gdeltError = null;
  state.gdeltNextAt = now + 15 * 60_000;
  state.pins = [];
}

/**
 * t2411: one split pass per change set, now Okkin-only (t2560): every row the
 * ledger does not hold goes to the free local Okkin lane; nothing is sent to
 * DeepSeek. Okkin that is down or paused only leaves items queued (no rule
 * fallback, no drop): the next pass retries them. The production wiring
 * (startSlice) reaches this only with ENSEMBLE_TRIAGE unset.
 */
export function startOkkinPass(
  items: { id: string; title: string; outlet: string }[],
  run?: (batch: typeof items) => Promise<SplitPassResult>,
  budgetMs: number = OKKIN_PASS_BUDGET_MS,
  /** t2560: false clears the desk's tried-set instead of banking it done (ENSEMBLE_TRIAGE off). */
  bankTried = true,
): Promise<void> | null {
  const state = bag();
  if (bankTried) state.triage?.markDoneAll(state.okkinTried.keys(), Date.now());
  // t2468: on the first pass after boot, bank anything this process's store
  // already answered before the pass (a warm restart keeps callsById).
  if (!state.triageSeeded) {
    state.triageSeeded = true;
    const answered = [...splitBag().callsById.values()].map((call) => call.id);
    const banked = state.triage?.markDoneAll(answered, Date.now()) ?? 0;
    if (banked > 0) console.error(`datum triage ledger seeded ${banked} answered ids from the live store`);
  }
  if (state.okkinFlight) return state.okkinFlight;
  const started = Date.now();
  const deadline = started + Math.max(0, budgetMs);
  run ??= (batch) => splitClassifyPass(batch, { now: () => Date.now(), deadlineMs: deadline });
  // geo-p95: a pass is still a bounded slice, but the slice is now big enough
  // to matter (1500). Order: queued retries first (oldest first, so the
  // backlog drains), then fresh rows. Only fresh rows that do not fit are
  // held for the next pass -- they are in no queue yet and are re-derived from
  // the desk, so nothing is lost. A queued row is never pushed out of a slice.
  const tried = state.okkinTried;
  const known = new Set(items.map((item) => item.id));
  // geo6: an id the desk no longer holds cannot be offered again; forget it
  // from the retry queue here, so a dead desk cannot re-fill the drain loop.
  for (const id of [...splitBag().queue.keys()]) if (!known.has(id)) splitBag().queue.delete(id);
  // t2468: rows the ledger already answered (or spent their retries on) are
  // never re-offered; rows backing off from an empty/errored try wait.
  const triage = state.triage;
  const passNow = started;
  const eligible = triage ? items.filter((item) => !triage.holdOff(item.id, passNow)) : items;
  const openQueue = [...splitBag().queue.keys()].filter((id) => known.has(id) && !triage?.holdOff(id, passNow));
  const retry = queuedItems().filter((item) => known.has(item.id) && !tried.has(item.id) && !triage?.holdOff(item.id, passNow));
  const retryIds = new Set(retry.map((item) => item.id));
  const freshIds = eligible.filter((item) => !retryIds.has(item.id) && !tried.has(item.id));
  // Everything not yet in the store (answered by an earlier pass) is new work.
  // t2468: rows the ledger holds are never "new work", so an idle desk does not
  // build an all-skip pass on every kick.
  const fresh = freshIds.filter((item) => !splitBag().queue.has(item.id) && !splitBag().callsById.has(item.id));
  const oldestFirst = [...retry, ...fresh];
  // t2468: the backlog slice is the open queue specifically (rows with no
  // answer yet, oldest first), capped so one pass stays bounded. A fixed 1500
  // used to re-offer rows that came straight back as `fallback`.
  const wanted = Math.min(OKKIN_BACKLOG_CAP, Math.max(OKKIN_BATCH_LIMIT, openQueue.length));
  const offered = oldestFirst.slice(0, wanted);
  // t2468 bug fix: a pass that offers nothing must clear the drain flag,
  // otherwise `maybeDrain` starts a fresh (empty) pass on every pass.
  if (offered.length === 0) {
    state.okkinDrain = false;
    state.okkinIdle = true;
    return null;
  }
  // Rows that drop out here (t2468) stay in the retry queue (splitClassifyPass
  // does that) and are retried next pass.
  const attemptedIds = new Set(offered.map((item) => item.id));
  for (const id of attemptedIds) tried.add(id);
  // t2429: the cap used to trim to `slice(-10000)` -- the *newest* half -- which
  // forgot the rows most likely to be re-offered and kept the stale ones, so a
  // long-lived desk churned. First forget ids that left the desk (they cannot be
  // offered anyway); only after that trim, and from the oldest end.
  if (state.okkinTried.size > OKKIN_TRIED_MAX) {
    for (const id of state.okkinTried) if (!known.has(id)) state.okkinTried.delete(id);
  }
  if (state.okkinTried.size > OKKIN_TRIED_MAX) {
    const drop = state.okkinTried.size - Math.floor(OKKIN_TRIED_MAX / 2);
    let n = 0;
    for (const id of state.okkinTried) {
      if (n++ >= drop) break;
      state.okkinTried.delete(id);
    }
  }
  state.okkinFlight = run(offered)
    .then((result) => {
      const summaries = { ...state.okkinSummaries };
      const annotations = { ...state.okkinAnnotations };
      const calls = { ...state.okkinCalls };
      const queue: Record<string, "private" | "controversial" | "ds-fallback"> = { ...state.okkinQueue };
      for (const [id, triage] of result.byId) {
        annotations[id] = triage;
        if (triage.classified && triage.summary) summaries[id] = triage.summary;
        else delete summaries[id];
      }
      for (const verdict of result.verdicts) {
        calls[verdict.id] = { classifiedBy: verdict.classifiedBy, reason: verdict.reason };
      }
      // t2409: only what a model actually settled leaves the queue. Anything
      // offered but unanswered -- Okkin down, budget spent, DeepSeek refusal --
      // is still an item: it stays/joins the queue and is asked again next pass.
      const settled = new Set([...result.byId.keys(), ...result.verdicts.map((verdict) => verdict.id)]);
      // t2468: a row offered to a structured lane (DeepSeek) got its call and
      // is never re-offered, answered or not -- that is what re-ran the desk.
      const announced = new Set(result.asked ?? []);
      // geo6: an offered row past its capped retry budget (exhausted) stays
      // queued -- it is shown untriaged, never dropped from the queue.
      const dormant = (id: string) => triage?.get(id)?.state === "exhausted";
      for (const item of offered) {
        if (dormant(item.id)) {
          tried.delete(item.id);
          delete calls[item.id];
          const waiting = splitBag().queue.get(item.id);
          queue[item.id] = waiting?.reason ?? "controversial";
          continue;
        }
        if (settled.has(item.id) || announced.has(item.id)) {
          tried.add(item.id);
          continue;
        }
        // not offered to any model here: forget it for the tried-set and keep it
        // queued, so nothing is skipped.
        tried.delete(item.id);
        delete calls[item.id];
        const waiting = splitBag().queue.get(item.id);
        queue[item.id] = waiting?.reason ?? "controversial";
      }
      const leftovers = offered.filter((item) => !settled.has(item.id)).length;
      state.okkinSummaries = boundRecord(summaries);
      state.okkinAnnotations = boundRecord(annotations);
      state.okkinAnnotationsAt = (state.okkinAnnotationsAt ?? 0) + 1;
      state.okkinCalls = boundRecord(calls);
      // Items a model answered leave the queue; the rest stay for a retry.
      for (const id of result.byId.keys()) delete queue[id];
      state.okkinQueue = queue;
      state.okkin = {
        ran: result.ran,
        model: result.model,
        error: result.error ? redactText(result.error) : null,
        classified: result.classified,
        unclassified: result.unclassified,
        itemsPerMinute: Math.round(((result.classified / Math.max(1, result.tookMs)) * 60_000) * 10) / 10,
        tookMs: result.tookMs,
        updatedAt: Date.now(),
      };
      if (!result.ran) console.error("datum okkin " + (result.error ?? "down"));
      // geo-p95: a pass that left newly offered work behind (more than the
      // slice held, or offered rows it did not reach) starts the next pass at
      // once. t2468: rows already answered, exhausted, or backing off are not
      // "work" -- the old `tried.size < known.size` test kept the drain (and
      // the 1 ms passes) spinning forever on the paused-Okkin queue.
      const held = fresh.length > offered.length - retry.length;
      // geo6: an empty offer is idle, not a drain. It used to leave okkinDrain
      // true (a row backing off was "held"), so the drain loop re-ran a 1 ms
      // all-skip pass every tick.
      state.okkinDrain = offered.length > 0 && (leftovers > 0 || held);
      state.okkinIdle = !state.okkinDrain;
      // t2409: one log line per pass: lane split, fallbacks, queue depth and
      // the items this pass left for the next one (never dropped, only later).
      // t2468: skip= rows the ledger holds (never asked again).
      const bank = state.triage?.counts(passNow);
      console.error(`datum okkin pass model=${result.model ?? "none"} deepseek=${result.deepseek} okkin=${result.okkin} fallback=${result.fallback} queued=${result.queued} offered=${offered.length} leftover=${leftovers} of=${items.length} skip=${items.length - eligible.length} empty=${result.empty ?? 0} bank=${bank ? `${bank.done}/${bank.trying}/${bank.awaiting}/${bank.exhausted}` : "none"} took=${result.tookMs}ms`);
      // geo6: answers banked in memory are written over the ledger file every
      // minute, so a restart resumes with them instead of re-offering the desk.
      if (state.triage && Date.now() - (state.triageCompactAt ?? 0) >= 60_000) {
        state.triageCompactAt = Date.now();
        void state.triage.compactAsync().catch(() => undefined);
      }
      markDirty(!state.synthetic);
      void publish();
      journal("pass", { offered: offered.length, deepseek: result.deepseek, okkin: result.okkin, fallback: result.fallback, retry: retry.length, fresh: fresh.length, leftover: leftovers, skip: items.length - eligible.length, took: result.tookMs, asked: result.asked?.length ?? 0, askedAt: result.askedAt ?? null });
    })
    .catch((error: unknown) => {
      console.error(redactError(error));
    })
    .finally(() => {
      bag().okkinFlight = null;
    });
  return state.okkinFlight;
}

/**
 * geo-p95: one slice of the queue, shared by the timer and the drain loop.
 * t2548: with ENSEMBLE_TRIAGE=on this is the cheap pass instead.
 */
/**
 * The operator's pause marker was only read when the process started, so a
 * marker written during a stall did nothing until the next restart. Check it on
 * every pass instead: the file is one stat, and pausing must take effect now.
 */
export function triagePaused(env: Record<string, string | undefined> = process.env): boolean {
  const dir = (env.DATUM_DIR ?? process.cwd()).trim() || process.cwd();
  return existsSync(join(dir, "data", "OKKIN_PAUSE")) || diskLow(dir);
}

/** Item 187: check free space at most every five minutes, from the poll loop. */
let lastDiskCheck = 0;
function maybeGuardDisk(now: number): void {
  if (now - lastDiskCheck < DISK_CHECK_MS) return;
  lastDiskCheck = now;
  guardDisk((process.env.DATUM_DIR ?? process.cwd()).trim() || process.cwd());
}

function startSlice(state: Bag): Promise<void> | null {
  if (triagePaused()) return null;
  try {
    const items = state.deskOf.map((event) => ({ id: event.id, title: event.title, outlet: event.outlet }));
    // t2560: the ENSEMBLE_TRIAGE cheap pass is the only triage path in the
    // desk. It is the only path that can reach DeepSeek, and only for the
    // escalate/important/ambiguous/duplicate rows it reserves against the
    // daily budget. Unset: an Okkin-only pass, which never calls DeepSeek,
    // and no bank of the tried-set (a row is retried, never marked "done").
    if (ensembleTriageOn()) return cheapPass(state, items);
    return startOkkinPass(items, undefined, undefined, false) ?? null;
  } catch (error) {
    console.error("datum okkin pass failed to start", redactError(error));
    return null;
  }
}

/**
 * geo-p95: drain the queue back-to-back. While the last pass still had work
 * (leftovers or rows it never reached) the next slice starts immediately; when
 * a pass settles everything it offered the loop stops and the timer takes
 * over. Nothing is skipped: unsettled rows stay queued for the next slice.
 */
function maybeDrain(state: Bag): void {
  if (state.okkinDrain) drain(state);
  else state.okkinIdle = true;
}

function drain(state: Bag): void {
  // t2548: a drain is still one pass per interval; work left over waits for the
  // next one instead of starting a fresh 1,500-row pass every minute.
  if (state.okkinFlight || state.synthetic || !triagePassDue(state, Date.now())) return;
  state.okkinDrain = false;
  state.okkinIdle = false;
  markTriagePass(state, Date.now());
  const flight = startSlice(state);
  if (!flight) {
    state.okkinIdle = true;
    return;
  }
  state.okkinFlight = flight
    .catch((error: unknown) => console.error(redactError(error)))
    .finally(() => {
      bag().okkinFlight = null;
      // Another slice only if the pass left work; otherwise idle.
      maybeDrain(bag());
    });
}

/** geo-p95: continue after a slice kick() started, if it left work behind. */
function followDrain(state: Bag): void {
  const flight = state.okkinFlight;
  if (!flight) return;
  void flight
    .catch(() => undefined)
    .finally(() => {
      if (bag().okkinFlight === null) maybeDrain(bag());
    });
}

/** t2468: is there any row an idle pass could still ask a model about? */
export function hasTriageWork(state: Bag, now = Date.now()): boolean {
  if (triagePaused()) return false;
  const triage = state.triage;
  for (const event of state.deskOf) {
    if (state.okkinTried.has(event.id)) continue;
    if (triage?.holdOff(event.id, now)) continue;
    return true;
  }
  return false;
}

/**
 * t2548: is a triage pass due? Once per TRIAGE_PASS_INTERVAL_MS (15 min), with
 * the 1 min slack of nextPassAt. A process that never ran one is due at once.
 */
export function triagePassDue(state: Bag, now: number, env: Record<string, string | undefined> = process.env): boolean {
  return passDue(state.triagePassAt ?? persistedPassAt(env) ?? null, passIntervalMs(env), now);
}

/**
 * t2799u: a restart (crash loop, deploy, reboot) must not count as "never ran a
 * pass" and light the GPU again. The start time of the last pass is kept in
 * data/triage-pass-at, in the production process only (tests keep it in memory).
 */
let persistedPassCache: number | null | undefined;
function passAtPath(env: Record<string, string | undefined>): string {
  return join((env.DATUM_DIR ?? process.cwd()).trim() || process.cwd(), "data", "triage-pass-at");
}
function persistedPassAt(env: Record<string, string | undefined> = process.env): number | null {
  if (env.NODE_ENV !== "production") return null;
  if (persistedPassCache !== undefined) return persistedPassCache;
  try {
    const value = Number(readFileSync(passAtPath(env), "utf8").trim());
    persistedPassCache = Number.isFinite(value) && value > 0 && value <= Date.now() ? value : null;
  } catch {
    persistedPassCache = null;
  }
  return persistedPassCache;
}
function markTriagePass(state: Bag, now: number): void {
  state.triagePassAt = now;
  if (process.env.NODE_ENV !== "production") return;
  persistedPassCache = now;
  try {
    writeFileSync(passAtPath(process.env), String(now));
  } catch {
    // Best effort: the in-memory stamp still paces this process.
  }
}

/**
 * t2548: one cheap pass (ENSEMBLE_TRIAGE=on): every new desk row through the
 * free local sort, escalations batched to DeepSeek, the ledger as the dedupe.
 * The answers land in the same annotation maps the split pass fills, so the
 * desk renders them unchanged; nothing a lane cannot take is marked, so those
 * rows are offered again next pass.
 */
function cheapPass(state: Bag, items: { id: string; title: string; outlet: string }[]): Promise<void> | null {
  const ledger = state.triage;
  if (!ledger) return null;
  return runCheapPass(items, ledger)
    .then(({ run }) => {
      const annotations = { ...state.okkinAnnotations };
      const summaries = { ...state.okkinSummaries };
      for (const [id, triage] of run.answers) {
        annotations[id] = triage;
        if (triage.summary) summaries[id] = triage.summary;
      }
      state.okkinAnnotations = boundRecord(annotations);
      state.okkinAnnotationsAt = (state.okkinAnnotationsAt ?? 0) + 1;
      state.okkinSummaries = boundRecord(summaries);
      state.okkin = {
        ran: run.okkin.ran || run.deepseek.ran,
        model: run.okkin.model ?? (run.deepseek.ran ? "deepseek (cloud via Jev)" : null),
        error: redactText(run.okkin.error ?? run.deepseek.reason ?? "") || null,
        classified: run.sortedLocally + run.deepseekAnswered,
        unclassified: run.waiting,
        itemsPerMinute: itemsPerMinute(run.sortedLocally, run.tookMs),
        tookMs: run.tookMs,
        updatedAt: Date.now(),
      };
      state.okkinDrain = false;
      state.okkinIdle = true;
      console.error(passLine(run));
      // B8: the pass just published a desk; anything keyed by a row it no
      // longer holds is history (see pruneSideTables).
      const pruned = pruneSideTables(state);
      if (pruned > 0) console.error(`datum side tables pruned ${pruned} entries; desk rows kept ${state.deskOf.length}`);
      // t2548: free sources are added, so coverage is reported, not capped.
      journal("pass", {
        feeds: FEEDS.length,
        offered: run.newRows,
        deepseek: run.deepseekAnswered,
        okkin: run.sortedLocally,
        fallback: 0,
        retry: 0,
        fresh: run.newRows,
        leftover: run.waiting,
        skip: run.heldByLedger,
        took: run.tookMs,
        asked: run.deepseekAnswered,
      });
      if (run.answers.size > 0) {
        markDirty(!state.synthetic);
        void publish();
        void state.triage?.compactAsync().catch(() => undefined);
      }
    })
    .catch((error: unknown) => {
      console.error("datum cheap pass failed", redactError(error));
    })
    .finally(() => {
      bag().okkinFlight = null;
    });
}

function kick(now: number): void {
  maybeGuardDisk(now);
  maybeLogMetrics(now);
  const state = bag();
  if (state.synthetic) return;
  const due = FEEDS.some((feed) => (state.slots.get(feed.id)?.nextAt ?? 0) <= now) || state.gdeltNextAt <= now;
  // t2548: a pass runs once per triage interval, not once per kick. Feed polls
  // keep their own cadence; a pass only starts when triagePassDue says so, and
  // a drain no longer chains passes back-to-back every minute.
  if (!due && !state.okkinFlight && hasTriageWork(state, now) && triagePassDue(state, now)) {
    markTriagePass(state, now);
    state.okkinFlight = startSlice(state);
    followDrain(state);
  }
  if (!due || state.flight) return;
  state.flight = refreshDue(now)
    .then(() => {
      // t2469: publish only when a poll brought new content. A cycle of 304s
      // (or unchanged bodies) left the desk identical, and rebuilding it cost
      // ~1.7 s every cycle while serving the same rows.
      if (!deskKeyDirty()) return;
      void publish();
    })
    .then(() => {
      if (!triagePassDue(bag(), Date.now())) return;
      // The pass re-publishes when annotations land; its promise is kept for tests.
      markTriagePass(bag(), Date.now());
      // t2560: the ENSEMBLE_TRIAGE cheap pass is the only triage path; with it
      // unset no triage pass runs at all (the old DeepSeek split pass is gone).
      state.okkinFlight = startSlice(state) ?? state.okkinFlight;
      followDrain(state);
    })
    .catch((error) => console.error(redactError(error)))
    .finally(() => {
      bag().flight = null;
    });
}

export function warmDesk(reason: "boot" | "request" = "request"): void {
  const state = bag();
  if (isSeedMode() && !state.synthetic) {
    loadSeed(Date.now());
    void publish();
  }
  if (!state.timer) {
    const timer = setInterval(() => kick(Date.now()), OKKIN_KICK_MS);
    timer.unref?.();
    state.timer = timer;
  }
  if (!state.logged) {
    state.logged = true;
    console.error(`datum poller ${reason} ${state.synthetic ? "seed" : "live"} unref`);
  }
  kick(Date.now());
}

export async function readSnapshot(now = Date.now()): Promise<Snapshot> {
  warmDesk("request");
  const state = bag();
  // Warm reads never rebuild: the poller publishes a new snapshot after each
  // refresh. A cold read builds once and concurrent readers share it.
  // t2469: when no feed body changed for 15 min, re-publish the same desk with
  // a new stamp instead of rebuilding it (the row set cannot have changed).
  if (staleRefresh()) return markQuiet(await ensureFresh(now));
  // W05d (T01-1): a cold request that arrives while the boot publish is still
  // building must paint the fetching view. The poller's publish flight resolves
  // `void` (not a Snapshot), so joining it and spreading the result left a bare
  // `freshness` stamp with no events/phase/pending. Serve the complete
  // placeholder instead; the next poll reads the published desk.
  const desk = deskState();
  if (!desk.warm && desk.inflight) return fetchingSnapshot(now);
  // t2469: a cold request during a boot refresh never builds a second desk;
  // it shares the boot build's snapshot (or paints the fetching view).
  const warm = await readDesk(deskKey(), () => snapshot(now));
  // W05d: a flight can take the slot between the check above and readDesk, and
  // that flight may be a publish (it resolves void). readDesk's type says
  // `snapshot` can be null for exactly that join, so this read cannot spread a
  // partial value into a page.
  const snap = warm.snapshot ?? fetchingSnapshot(now);
  const coldMs = warm.coldMs;
  // Item 1: tag the path. A request-path build is the one that delays a page;
  // the poller's own build is invisible to a reader that serves the old desk.
  if (coldMs > COLD_SLOW_MS && !state.synthetic) console.error(`datum snapshot build ${coldMs}ms path=request`);
  // t2469: page renders read the desk once a minute; the line said "14m 02s"
  // for ten polls because it was stamped once in 2021-era seconds. Stamp now,
  // and show the slowest source's publish->fetch leg underneath so a stale
  // desk can be told apart from a feed that publishes late.
  return { ...snap, freshness: freshnessNow(now) };
}

/**
 * t2469: can this request skip a rebuild? Only when the warm desk is old, no
 * feed changed since it was published, AND the boot build is not in flight.
 * The boot build holds little memory; a cold request that built a full desk
 * alongside it doubled peak memory and the process died at the first OOM.
 */
function staleRefresh(): boolean {
  return !bag().flight && staleRefreshSkipped();
}

/**
 * Page loader: never waits on a full assemble. A warm snapshot is served at
 * once; a cold live start gets a short budget, then an empty fetching snapshot
 * paints and the client poll takes over.
 */
export async function readPageSnapshot(budgetMs = 2_500): Promise<Snapshot> {
  warmDesk("request");
  if (deskState().warm) return readSnapshot();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const budget = new Promise<Snapshot | null>((resolve) => {
    timer = setTimeout(() => resolve(null), budgetMs);
    timer.unref?.();
  });
  const snap = await Promise.race([readSnapshot(), budget]);
  if (timer) clearTimeout(timer);
  if (snap) return snap;
  return { ...emptySnapshot(Date.now()), pending: pendingLabels(bag()) };
}

/** Placeholder used only while a cold start is still fetching. */
function emptySnapshot(now: number): Snapshot {
  return {
    events: [],
    depth: [],
    fetchedAt: null,
    stale: true,
    partial: false,
    revision: "cold",
    feeds: health(),
    generatedAt: now,
    phase: "fetching",
    parsed: 0,
    pending: [],
    synthetic: false,
    ledger: bag().ledger,
    deskOf: bag().deskOf,
    okkin: null,
    okkinSplit: splitWindow(splitBag(), now),
    summaries: bag().okkinSummaries ?? {},
  };
}

/**
 * W05d: the complete cold-start view. Every field a renderer reads is present,
 * so a first page load can paint the fetching state instead of an object that
 * only carries `freshness` (T01-1).
 */
function fetchingSnapshot(now: number): Snapshot {
  return { ...emptySnapshot(now), pending: pendingLabels(bag()) };
}

/** B5/71: the published drop ledger, without rebuilding the desk. */
/**
 * B12/7: the last poll's row churn per feed (added/removed), so "/api/health"
 * shows which feeds actually carried news instead of only ok/error.
 */
export function feedPollChanges(): Record<string, { added: number; removed: number }> {
  const out: Record<string, { added: number; removed: number }> = {};
  for (const [id, entry] of bag().pollChanges ?? []) out[id] = entry;
  return out;
}

export function ledgerNow(): DropLedger {
  return bag().ledger;
}/** t2469: epoch ms of the last desk change (see deskKey). */
let changedAt = 0;

/** Key the walker uses to spot a quiet cycle. */
export function deskChangedAt(): number {
  return changedAt;
}

/** Key the warm snapshot was built for: seed flag plus poller changes. */
function deskKey(): string {
  return deskKeyFor(deskKeyState().version);
}

/** The key a build started at `version` publishes under (item 1). */
function deskKeyFor(version: number): string {
  const state = bag();
  return `${state.synthetic ? "seed" : "live"}:${version}:${changedAt}`;
}

/**
 * t2469: true when the published warm snapshot is stalenessSeconds old but no
 * feed body changed since. Rebuilding then is wasted work: the row set would
 * be identical. A dirty key always rebuilds (retries, GDELT, triage).
 */
const STALE_REFRESH_MS = 15 * 60_000;
/** True when the warm snapshot is old and no feed has changed since it was published. */
function staleRefreshSkipped(): boolean {
  const published = lastPublishedAt();
  if (published == null || !deskState().warm) return false;
  if (Date.now() - published <= STALE_REFRESH_MS) return false;
  // t2469/211: the last desk change at or before this snapshot means the row
  // set would be identical. Read the stamp directly; parsing it back out of
  // the desk key broke whenever the key format changed and read one build late.
  const changed = deskChangedAt();
  return changed > 0 && changed <= published;
}
let publishedVersion = -1;
function deskKeyDirty(): boolean {
  return deskKeyState().version !== publishedVersion;
}
/** Rebuilds and publishes the warm snapshot after the poller changed the desk. */
function publish(): Promise<void> {
  // One publish at a time: a request arriving mid-build serves the previous
  // snapshot (readDesk) rather than starting a second build.
  return trackFlight(() => buildAndPublish());
}

async function buildAndPublish(): Promise<void> {
  const state = bag();
  // t2469/211: stamp before deskKey() so the key and the module stamp describe
  // the same build (the old order embedded the previous build's time).
  const started = Date.now();
  changedAt = started;
  markDirty(!state.synthetic);
  // Item 1: capture the version after this publish's own markDirty, before the
  // first await. The build's content is the desk as of this version. Reading
  // deskKeyState() at the end would label it with a version that arrived
  // mid-build -- a stale desk would then be marked clean, and every reader
  // would see a key mismatch.
  const versionAtStart = deskKeyState().version;
  // Item 1: the build yields now, so these laps are diagnostic only
  // (DATUM_TIMING=1); the stall evidence is in the perf bench, not here.
  const lap = (name: string, from: number) => {
    if (process.env.DATUM_TIMING) console.error(`  publish ${name} ${Date.now() - from}ms`);
  };
  try {
    const tSnapshot = Date.now();
    const built = await snapshot(Date.now());
    lap("snapshot", tSnapshot);
    const shown: string[] = [];
    for (const event of [...built.events, ...built.depth]) {
      for (const source of event.sources) {
        shown.push(source.url);
        const canonical = canonicalUrl(source.url);
        if (canonical) shown.push(canonical);
      }
    }
    const tShown = Date.now();
    markShown(freshStore(), shown, Date.now(), shownOptions(bag()));
    lap("markShown", tShown);
    const tPublish = Date.now();
    publishDesk(deskKeyFor(versionAtStart), built);
    lap("publishDesk", tPublish);
    publishedVersion = versionAtStart;
    // geo-p95: the cold-start census ends with the first published snapshot.
    bag().warmOnce = true;
    const coldMs = Date.now() - started;
    if (coldMs > COLD_SLOW_MS) console.error(`datum snapshot build ${coldMs}ms path=poller`);
  } catch (error) {
    console.error(redactError(error));
  }
}

/**
 * Item: the triage lane failed silently for 27 h. This returns the exact
 * decision inputs of the scheduler so /api/triage/status can say why no pass
 * ran (no work, not due, lane in flight, or ledger unreadable) instead of
 * leaving an operator to infer it from a stale journal.
 */
export function triageStatus(now = Date.now()): {
  deskRows: number;
  tried: number;
  hasWork: boolean;
  due: boolean;
  intervalMs: number;
  /** t2800u: cloud (DeepSeek via Jev) unless data/OKKIN_TAKEOVER or TRIAGE_PRIMARY_LANE=okkin. */
  mode: "cloud" | "okkin-emergency";
  /** Wall-clock caps (ms) of one cloud pass and one local Okkin pass, and the row cap. */
  passBudgetMs: number;
  okkinPassBudgetMs: number;
  maxRows: number;
  nextPassAt: number | null;
  passAt: number | null;
  inFlight: boolean;
  ledger: ReturnType<TriageLedger["counts"]> | null;
  /**
   * The lane's own last-pass record, live from memory. The published snapshot
   * only carries the pass that was current when it was built, so right after a
   * restart /api/triage/status used to read model null / classified 0 even
   * though the lane had answered -- the same shape as the 27 h silent stall.
   */
  lastPass: OkkinStatus | null;
} {
  const state = bag();
  state.triage ??= new TriageLedger(triageLedgerPath());
  return {
    deskRows: state.deskOf.length,
    tried: state.okkinTried.size,
    hasWork: hasTriageWork(state, now),
    due: triagePassDue(state, now),
    intervalMs: passIntervalMs(process.env),
    mode: triageMode(process.env),
    passBudgetMs: triagePassBudgetMs(process.env),
    okkinPassBudgetMs: okkinPassBudgetMs(process.env),
    maxRows: triagePassMaxRows(process.env),
    nextPassAt: nextPassAt(state.triagePassAt ?? persistedPassAt(process.env) ?? null, passIntervalMs(process.env), now),
    passAt: state.triagePassAt ?? persistedPassAt(process.env) ?? null,
    inFlight: Boolean(state.okkinFlight),
    ledger: state.triage ? state.triage.counts(now) : null,
    lastPass: state.okkin,
  };
}
