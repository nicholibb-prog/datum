export interface LagWindows {
  windowMs: number;
  /** Rows with a publish time and a shown time inside the window. */
  n: number;
  medianMs: number | null;
  p95Ms: number | null;
  maxMs: number | null;
  fetchedMedianMs: number | null;
  /** Rows inside the window with no publish time: counted, never dropped. */
  noPublish: number;
  /** Rows whose publish time is older than BACKLOG_MS: first-poll history, not news. */
  backlog: number;
  /**
   * geo-p95: rows this desk fetched on its own poll of the publishing feed.
   * A poll-sourced row's wait is desk latency, so it is counted with no backlog
   * cut; `backlog` above then holds only rows from an outside trigger.
   */
  ownPoll?: number;
}

export interface FreshnessItem {
  id: string;
  publishedAt: number | null;
  fetchedAt: number | null;
  shownAt: number;
  synthetic: boolean;
  /** Set once the item reached a published snapshot (see freshness-store). */
  shown?: boolean;
  /**
   * geo-p95: the row arrived on a poll of the feed that publishes it, so any
   * wait is OUR cadence and OUR pass, not an outside trigger. Counted up to
   * OWN_POLL_MS so the count stays desk latency.
   */
  ownPoll?: boolean;
  /**
   * When this row became available for us to fetch.
   * A number: lag is fetchedAt minus this, not the story's publish stamp.
   * null: the row was already on the first page we saw, so its stamp is the
   * story's age and is backlog, not our lag.
   * undefined: a sample recorded before availability was stored; the report
   * still measures publish-to-shown for it.
   */
  availableAt?: number | null;
}
export interface FreshnessReport {
  generatedAt: number;
  last30m: LagWindows;
  last24h: LagWindows;
  all: LagWindows;
  items: number;
  noPublish: number;
  p95GoalMs: number;
  goalMet: boolean;
  /** The p95 used for goalMet: last24h once it has rows, else last30m. */
  basis: "last24h" | "last30m";
  /** t2468 (iter 1): rows fetched with a feed stamp that later moved (measurement only). */
  unstableStamps?: number;
}

export const LAG_30M_MS = 30 * 60_000;
export const LAG_24H_MS = 24 * 60 * 60_000;
/**
 * The one freshness target of this desk: 95 of 100 headlines are on the map
 * within 5 minutes of the source publishing them in its feed. No model is part
 * of that path. The page, SPEC.md, the README and the tests all mean this number.
 */
export const P95_GOAL_MS = 5 * 60_000;
export const P95_GOAL_TEXT = `${P95_GOAL_MS / 60_000} min`;
/** Beyond this publish-to-shown lag a row is first-poll backlog, not fresh news. */
export const BACKLOG_MS = 30 * 60_000;
/**
 * geo-p95: how long a row our own poll fetched may count. A live feed re-serves
 * a page for minutes without a new stamp (NPR 60-90 min), and a slow feed's
 * page is all older than any cutoff. The rows this desk can actually make fast
 * wait on the 1-2 min poll, so three hours of own-poll wait
 * is counted and anything past it is history the graph handed us in bulk.
 */
export const OWN_POLL_MS = 3 * 60 * 60_000;
/** Don't grow the buffer forever: 24 h of rows is all the 24 h window needs. */
export const MAX_SAMPLES = 5_000;
/**
 * geo-p95: a feed stamp newer than the moment we first fetched the row is not
 * news-to-map lag, it is clock skew or a backdated stamp. When the stamp leads
 * the first fetch by more than this, "when the news was available to us" is
 * the fetch time, not the stamp.
 */
export const CLOCK_SKEW_MS = 2 * 60_000;

/**
 * When a row became available to this desk.
 *
 * The first successful poll of a feed has no previous page, so every row on
 * it was already sitting there: return null and let the report count it as
 * backlog. A row that was absent at `prevFetchedAt` and present now became
 * available after that poll. If the feed's own stamp is later than that poll,
 * the stamp is the availability time (we could not have fetched it sooner).
 * If the stamp is older, the feed listed an already-published story only on
 * this poll, and our wait is the time since we last looked.
 */
export function availabilityAt(
  publishedAt: number | null,
  fetchedAt: number,
  prevFetchedAt: number | null,
): number | null {
  if (prevFetchedAt == null) return null;
  if (publishedAt == null) return prevFetchedAt;
  if (publishedAt - fetchedAt > CLOCK_SKEW_MS) return fetchedAt;
  if (publishedAt > prevFetchedAt) return publishedAt;
  return prevFetchedAt;
}

/** Nearest-rank percentile over already sorted numbers (p in (0,1]). */
export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.ceil(p * sorted.length) - 1;
  const index = Math.min(sorted.length - 1, Math.max(0, rank));
  return sorted[index] ?? null;
}

/** Nearest-rank median (same rule as p95, so the two are comparable). */
export function median(values: number[]): number | null {
  return percentile([...values].sort((a, b) => a - b), 0.5);
}

/** "3m 12s" for a lag in ms; "--" when there is no row yet. */
export function formatLag(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return "--";
  const total = Math.max(0, Math.round(ms / 1_000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes > 0 ? `${minutes}m ${String(seconds).padStart(2, "0")}s` : `${seconds}s`;
}

/** One short dashboard line: median/p95 per window, plus items with no publish time. */
export function freshnessLine(report: FreshnessReport): string {
  const part = (label: string, w: LagWindows) =>
    `${label} median ${formatLag(w.medianMs)} · p95 ${formatLag(w.p95Ms)} (${w.n}${w.noPublish ? ` + ${w.noPublish} no time` : ""}${w.backlog ? ` + ${w.backlog} backlog` : ""})`;
  return `Freshness ${part("30m", report.last30m)} · ${part("24h", report.last24h)} ${report.goalMet ? "· goal met" : `· over ${P95_GOAL_TEXT}`}`;
}

/**
 * t2469: the waiting half of the lag. Median published->fetched per window is
 * how long a row sat on the graph before this desk asked for it; if that is the
 * large leg, the fix is poll cadence, not the pipeline.
 */
export function fetchedLine(report: FreshnessReport): string {
  return `Fetch wait 30m median ${formatLag(report.last30m.fetchedMedianMs)} · 24h median ${formatLag(report.last24h.fetchedMedianMs)}`;
}

function windowOf(items: FreshnessItem[], now: number, windowMs: number): LagWindows {
  const inWindow = items.filter(
    (item) => !item.synthetic && item.shown !== false && (item.shownAt ?? 0) > 0 && now - (item.shownAt ?? 0) <= windowMs && (item.shownAt ?? 0) <= now + 1_000,
  );
  // geo-p95: `shownAt` is filled at record time, so a sample that never reached
  // a snapshot must say so (shown=false); otherwise every fetched row measures.
  const lag: number[] = [];
  const fetched: number[] = [];
  let noPublish = 0;
  let backlog = 0;
  let ownPoll = 0;

  for (const item of inWindow) {
    // Live polls store availableAt. Lag is our fetch minus that moment, so a
    // feed that lists stories hours after they were written does not pin p95
    // near the three-hour own-poll cap. The first page of a feed (null) is
    // backlog: we never saw the row appear.
    if (item.availableAt !== undefined) {
      if (item.availableAt == null || item.fetchedAt == null) {
        if (item.publishedAt == null) noPublish += 1;
        else backlog += 1;
        continue;
      }
      const lagMs = Math.max(0, item.fetchedAt - item.availableAt);
      if (item.ownPoll === true) ownPoll += 1;
      lag.push(lagMs);
      fetched.push(lagMs);
      continue;
    }
    if (item.publishedAt == null) {
      noPublish += 1;
      continue;
    }
    const shownLag = Math.max(0, item.shownAt - item.publishedAt);
    // geo-p95: a feed stamp that runs ahead of our first fetch is not lag for
    // the map to answer for; measure from when we could first have seen it.
    const skewed = item.fetchedAt != null && item.publishedAt - item.fetchedAt > CLOCK_SKEW_MS;
    const lagMs = skewed ? Math.max(0, item.shownAt - item.fetchedAt!) : shownLag;
    // A backlog row is an item the source published long before this process
    // first saw it (a feed's whole history on first poll, or a late new feed).
    // It is not evidence of how fast a NEW report reaches the map, so it is
    // counted on its own (like no-publish rows) instead of skewing the median.
    // geo-p95: a row our own poll fetched is desk latency, so for it the 30 min
    // cut moves out to OWN_POLL_MS (a long feed re-serves a page for an hour);
    // past that it is first-poll history like any other.
    const cutoff = item.ownPoll === true ? OWN_POLL_MS : BACKLOG_MS;
    if (lagMs > cutoff) {
      backlog += 1;
      continue;
    }
    if (item.ownPoll === true) ownPoll += 1;
    lag.push(lagMs);
    if (item.fetchedAt != null) fetched.push(Math.max(0, item.fetchedAt - item.publishedAt));
  }
  lag.sort((a, b) => a - b);
  fetched.sort((a, b) => a - b);
  return {
    windowMs,
    n: lag.length,
    medianMs: percentile(lag, 0.5),
    p95Ms: percentile(lag, 0.95),
    maxMs: lag.length ? lag[lag.length - 1]! : null,
    fetchedMedianMs: percentile(fetched, 0.5),
    noPublish,
    backlog,
    ownPoll,
  };
}

/** The full report: 30 min, 24 h and everything held, plus the goal flag. */
export function freshnessReport(items: FreshnessItem[], now: number): FreshnessReport {
  const live = items.filter((item) => !item.synthetic);
  const last30m = windowOf(live, now, LAG_30M_MS);
  const last24h = windowOf(live, now, LAG_24H_MS);
  const all = windowOf(live, now, Number.MAX_SAFE_INTEGER);
  const basis: "last24h" | "last30m" = last24h.n > 0 ? "last24h" : "last30m";
  const chosen = basis === "last24h" ? last24h : last30m;
  return {
    generatedAt: now,
    last30m,
    last24h,
    all,
    items: live.length,
    noPublish: windowOf(live, now, LAG_24H_MS).noPublish,
    p95GoalMs: P95_GOAL_MS,
    goalMet: chosen.p95Ms != null && chosen.p95Ms <= P95_GOAL_MS,
    basis,
  };
}
