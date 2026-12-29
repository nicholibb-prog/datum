import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { unzipSync, strFromU8 } from "fflate";

import { buildDesk, makeTicker } from "@/lib/assemble";
import { deskKeyState, deskState, markDirty, publishDesk, readDesk, lastPublishedAt, trackFlight } from "@/lib/desk-store";
import { BROWSER_AGENT, FEEDS, GDELT_INDEX, USER_AGENT, feedTimeoutMs, type Feed } from "@/lib/feeds";
import { beginHostFetch, finishHostFetch, hostDelayMs, parseRetryAfter, releaseHost, type HostBackoff } from "@/lib/host-backoff";
import { feedDelayMs, noteFeedFailure, type FeedBackoff } from "@/lib/feed-backoff";
import { ruleTriage } from "@/lib/classify";
import type { Triage } from "@/lib/types";
import { DISK_CHECK_MS, diskLow, guardDisk } from "@/lib/disk-guard";
import { LaneHealth, type LaneName } from "@/lib/lane-health";
import { triageView, type TriageView } from "@/lib/lane-message";
import { TriageLedger } from "@/lib/triage-ledger";
import { journal } from "@/lib/journal";
import { METRICS_WINDOW_MS, logEvent, metricsEnabled, metricsLine, type LogOutcome } from "@/lib/log-line";
import { redactError, redactText } from "@/lib/redact";
import type { BudgetGuard } from "@/lib/triage-budget";
import { nextPassAt, passDue } from "@/lib/triage-schedule";
import { claudeBatchSize, claudeModel, claudeOff, oldNamesInUse, okkinFallbackOn, okkinPassBudgetMs, passIntervalMs, triagePassBudgetMs, triagePassMaxRows } from "@/lib/triage-lane-config";
import { defaultBudget, runTriageLane, triageMode } from "@/lib/triage-lane-run";
import { itemsPerMinute, passLine } from "@/lib/triage-pass";
import { mayFetch, newFetchBudget, recordFetch, type FetchBudget } from "@/lib/fetch-budget";
import { canonicalUrl } from "@/lib/url";
import type { Classification } from "@/lib/types";
import { feedBodyProblem, parseFeedDocument } from "@/lib/parse-feed";
import { expandPins, mentionUrls, pinsFromExport, type PlacePin } from "@/lib/pins";
import { isSeedMode, seedRawItems } from "@/lib/seed-fixture";
import type { DropLedger } from "@/lib/drop-log";
import { markShown, recordPublished, freshStore, freshnessNow } from "@/lib/freshness-store";
import { holdsPrivateDetail } from "@/lib/privacy-gate";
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
  /** t2468: the persistent triage ledger (data/triage-ledger.jsonl). */
  triage?: TriageLedger;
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
  /** Ids on the rail of the last build: what a reader sees first. */
  railIds?: Set<string>;
  /** Which model lanes are resting after a failure, and why. */
  lanes: LaneHealth;
  /** Today's cloud spend against the daily cap. */
  budget?: BudgetGuard;
  /** Epoch ms of the last triage pass; the next one is due per passIntervalMs. */
  triagePassAt?: number;
  /** Epoch ms of the last pass that was allowed to use the local model. */
  localPassAt?: number;
}

/** How often the desk checks whether a feed or a triage pass is due. */
const OKKIN_TIMER_MS = 5_000;
export const OKKIN_KICK_MS = OKKIN_TIMER_MS;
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
export function triageLedgerPath(env: Record<string, string | undefined> = process.env): string {
  const raw = (env.TRIAGE_LEDGER_FILE ?? "").trim();
  if (raw) return raw;
  const dir = (env.DATUM_DIR ?? process.cwd()).trim() || process.cwd();
  return `${dir}/data/triage-ledger.jsonl`;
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
      okkinFlight: null,
      okkinSummaries: {},
      okkinAnnotations: {},
      lanes: new LaneHealth(),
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
  state.triage ??= new TriageLedger(triageLedgerPath());
  state.okkinFlight ??= null;
  state.okkinSummaries ??= {};
  state.okkinAnnotations ??= {};
  state.lanes ??= new LaneHealth();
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
    return { ...event, classification: triage.classifiedBy ?? "local", geo: triage.geo, category: triage.category, summary: summary ?? triage.summary };
  }
  const key = canonical.get(event.url) ?? canonicalUrl(event.url);
  const known = key ? fallback.get(key) ?? fallback.get(event.url) : fallback.get(event.url);
  if (known && known !== "rules" && key && triage) return { ...event, classification: known };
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
    calls.set(key, triage.classified ? (triage.classifiedBy ?? "local") : "rules");
    const raw = aliases?.get(key);
    if (raw) calls.set(raw, triage.classified ? (triage.classifiedBy ?? "local") : "rules");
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
  state.railIds = new Set(built.rail.map((event) => event.id));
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
    .update(`${triageNow(state).message}|${events.map((event) => `${event.id}:${event.mustSee ? 1 : 0}:${event.lat ?? ""}`).join("|")}|feeds|${feedState}`)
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
    triage: triageNow(state),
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

/**
 * The headlines worth asking a model about, best first. The word rules have
 * already dropped soft news and labelled the plain cases, so what is left for a
 * model is what a reader is looking at (the rail), what is sealed must-see, and
 * what the rules could not place. Only the last day counts: an old row that
 * was never sorted is history.
 */
export function rowsToAsk(state: Bag, now: number): { id: string; title: string; outlet: string }[] {
  const cloud = triageMode(process.env) === "cloud";
  const rail = state.railIds;
  const rows = state.deskOf.filter((event) => {
    if (!rail?.has(event.id) && !event.mustSee && !(event.category === "other" && now - Date.parse(event.seenAt) < DAY_MS)) return false;
    return !state.triage?.holdOff(event.id, now) && !(cloud && isPrivate(event));
  });
  const first = (event: GeoEvent): number => (event.mustSee ? 0 : rail?.has(event.id) ? 1 : 2);
  return rows
    .sort((a, b) => first(a) - first(b) || (b.seenAt > a.seenAt ? 1 : b.seenAt < a.seenAt ? -1 : 0))
    .map((event) => ({ id: event.id, title: event.title, outlet: event.outlet }));
}
const DAY_MS = 24 * 60 * 60_000;

/** The gate is several patterns; the desk is asked about its rows every few seconds. */
const privateMemo = new WeakMap<GeoEvent, boolean>();
function isPrivate(event: GeoEvent): boolean {
  const known = privateMemo.get(event);
  if (known !== undefined) return known;
  const answer = holdsPrivateDetail(event.title, event.outlet);
  privateMemo.set(event, answer);
  return answer;
}

/** Full batches may follow each other this closely, so a busy hour is many small bills, not one burst. */
export const FULL_BATCH_GAP_MS = 5 * 60_000;

/**
 * Why a triage pass should start now, or null.
 *
 *   batch      Claude is in use and a full batch is waiting
 *   interval   something is waiting and the longest wait is up
 *   recovered  the lane in use failed, has rested, and is worth one test
 *
 * With nothing new there is no reason, so there is no call.
 */
export function passReason(state: Bag, now: number, waiting: number, env: Record<string, string | undefined> = process.env): "batch" | "interval" | "recovered" | null {
  if (waiting === 0) return null;
  const last = state.triagePassAt ?? persistedPassAt(env) ?? null;
  if (passDue(last, passIntervalMs(env), now)) return "interval";
  const primary: LaneName = triageMode(env) === "cloud" ? "cloud" : "local";
  if (state.lanes.get(primary).failure !== null) return state.lanes.resting(primary, now) ? null : "recovered";
  if (primary !== "cloud" || waiting < claudeBatchSize(env) || budgetOf(state).snapshot(now).paused) return null;
  return last === null || now - last >= FULL_BATCH_GAP_MS ? "batch" : null;
}

function budgetOf(state: Bag): BudgetGuard {
  return (state.budget ??= defaultBudget());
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
 * Start a triage pass (triage-lane-run.ts) if there is a reason to, and put its
 * answers on the rows. A row no lane could take stays as it is and is offered
 * again by a later pass.
 */
function maybeTriage(state: Bag, now: number): void {
  const ledger = state.triage;
  if (!ledger || state.okkinFlight || state.synthetic) return;
  const rows = rowsToAsk(state, now);
  const reason = passReason(state, now, rows.length);
  if (!reason || triagePaused()) return;
  // A pass in between intervals leaves the graphics card alone.
  const localAllowed = passDue(state.localPassAt ?? null, passIntervalMs(process.env), now);
  const before = laneSignature(state);
  markTriagePass(state, now);
  state.okkinFlight = runTriageLane(rows, { ledger, health: state.lanes, budget: budgetOf(state), localAllowed, flush: reason !== "batch" })
    .then((run) => {
      if (run.local.ran) state.localPassAt = now;
      const annotations = { ...state.okkinAnnotations };
      const summaries = { ...state.okkinSummaries };
      for (const [id, triage] of run.answers) {
        annotations[id] = triage;
        if (triage.summary) summaries[id] = triage.summary;
      }
      state.okkinAnnotations = boundRecord(annotations);
      state.okkinAnnotationsAt = (state.okkinAnnotationsAt ?? 0) + 1;
      state.okkinSummaries = boundRecord(summaries);
      const answered = run.sortedLocally + run.cloudAnswered;
      state.okkin = {
        ran: run.local.ran || run.cloud.ran,
        model: run.cloudAnswered > 0 ? claudeModel(process.env) : run.local.model,
        error: triageNow(state).state === "down" ? triageNow(state).message : null,
        classified: answered,
        unclassified: run.waiting,
        itemsPerMinute: itemsPerMinute(answered, run.tookMs),
        tookMs: run.tookMs,
        updatedAt: Date.now(),
      };
      console.error(redactText(passLine(run)));
      // B8: anything keyed by a row the desk no longer holds is history.
      const pruned = pruneSideTables(state);
      if (pruned > 0) console.error(`datum side tables pruned ${pruned} entries; desk rows kept ${state.deskOf.length}`);
      journal("pass", {
        feeds: FEEDS.length,
        offered: run.newRows,
        cloud: run.cloudAnswered,
        local: run.sortedLocally,
        calls: run.cloud.calls + run.local.calls,
        waiting: run.waiting,
        skip: run.heldByLedger,
        took: run.tookMs,
      });
      // Publish new answers, and also a lane that went down or came back.
      if (run.answers.size > 0 || laneSignature(state) !== before) {
        markDirty(!state.synthetic);
        void publish();
      }
      void state.triage?.compactAsync().catch(() => undefined);
    })
    .catch((error: unknown) => {
      console.error("datum triage pass failed", redactError(error));
    })
    .finally(() => {
      bag().okkinFlight = null;
    });
}

/** Changes when a lane goes down or comes back, so the page is published again. */
function laneSignature(state: Bag): string {
  return triageNow(state).message;
}

/** The state of headline sorting in plain words: page, status routes and alert all read this. */
function triageNow(state: Bag): TriageView {
  const budget = budgetOf(state).snapshot();
  return triageView({
    health: state.lanes,
    primary: triageMode(process.env) === "cloud" ? "cloud" : "local",
    fallback: okkinFallbackOn(process.env),
    paused: triagePaused(),
    synthetic: state.synthetic,
    budgetSpent: budget.paused,
    budgetUsd: budget.budgetUsd,
    claudeOff: claudeOff(process.env),
  });
}

function kick(now: number): void {
  maybeGuardDisk(now);
  maybeLogMetrics(now);
  const state = bag();
  if (state.synthetic) return;
  const due = FEEDS.some((feed) => (state.slots.get(feed.id)?.nextAt ?? 0) <= now) || state.gdeltNextAt <= now;
  // A pass runs when passReason says so, not once per kick. Feed polls keep
  // their own cadence and never wait for a model.
  if (!due) maybeTriage(state, now);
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
      maybeTriage(bag(), Date.now());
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
    for (const line of oldNamesInUse(process.env)) console.error(`datum setting ${line}; the old name stops working in the next release`);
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
  /** Rows a model has not sorted yet and could be asked about now. */
  waiting: number;
  /** Why a pass would start right now, or null. */
  due: "batch" | "interval" | "recovered" | null;
  intervalMs: number;
  /** Which lane does the work: see triageMode. */
  mode: "cloud" | "local";
  /** What the page says about sorting, and the state of each lane. */
  view: TriageView;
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
  const waiting = rowsToAsk(state, now).length;
  return {
    deskRows: state.deskOf.length,
    waiting,
    due: triagePaused() ? null : passReason(state, now, waiting),
    intervalMs: passIntervalMs(process.env),
    mode: triageMode(process.env),
    view: triageNow(state),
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
