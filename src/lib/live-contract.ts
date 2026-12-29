import type { GeoEvent, Snapshot } from "@/lib/types";

/**
 * The rail target: at least 100 verified items per day. A floor,
 * not a cap: the rail carries every anchored 24 h row above this number.
 */
export const RAIL_TARGET_PER_DAY = 100;
export const RAIL_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface RailProgress {
  political: number;
  physical: number;
  /** Political rows seen inside the last 24 hours. This is the per-day number. */
  perDay: number;
  /** Same measure, counted over the 7-day depth window. */
  overWeek: number;
  target: number;
  /** Political rows are the population that counts toward the target. */
  met: boolean;
}

function stampOf(iso: string): number {
  const value = Date.parse(iso);
  return Number.isNaN(value) ? 0 : value;
}

/**
 * Counts political rows inside a window. The rail is the only place live items
 * are shown, so this is measured on `events`, not on health counters that
 * include sources which answered 304 or were throttled.
 */
export function railProgress(events: GeoEvent[], now: number, windowMs = RAIL_WINDOW_MS): RailProgress {
  let political = 0;
  let physical = 0;
  let perDay = 0;
  let overWeek = 0;
  const week = 7 * RAIL_WINDOW_MS;
  for (const event of events) {
    const seen = stampOf(event.seenAt);
    const age = seen === 0 ? Infinity : now - seen;
    if (age < 0) continue;
    if (event.layer === "physical") {
      physical += 1;
      continue;
    }
    // t2397: `political` used to count every row older than the window too.
    // It is bounded to the depth week (what the rail can carry); `perDay` is
    // the number the 100/day target is measured on. A row with an unreadable
    // date is not "inside the last 24 hours", so it counts toward neither.
    if (age <= week) political += 1;
    if (age <= windowMs) perDay += 1;
    if (age <= week) overWeek += 1;
  }
  return {
    political,
    physical,
    perDay,
    overWeek,
    target: RAIL_TARGET_PER_DAY,
    met: perDay >= RAIL_TARGET_PER_DAY,
  };
}

/**
 * Every headline of the last day the page holds: the listed rows, then the ones
 * past the list's limit. A desk or a title filter searches these, or it would say
 * "zero rows" about rows that are there.
 */
export function lastDayRows(events: GeoEvent[], depth: GeoEvent[], now: number): GeoEvent[] {
  const listed = new Set(events.map((event) => event.id));
  return [...events, ...depth.filter((event) => event.layer === "political" && !listed.has(event.id) && stampOf(event.seenAt) >= now - RAIL_WINDOW_MS)];
}

/** One line for the rail head. Short enough for a 375 px column. */
export function railProgressLine(progress: RailProgress, held = progress.perDay): string {
  const tail = progress.met ? "target met" : `${progress.target - progress.perDay} short of ${progress.target}/day`;
  const count = held > progress.perDay ? `${progress.perDay} of ${held}` : `${progress.perDay}`;
  return `${count} last 24h · ${tail}`;
}

/** True when the API answered with a shaped snapshot a client can render. */
export function looksLikeSnapshot(value: unknown): value is Snapshot {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<Snapshot>;
  return (
    Array.isArray(candidate.events) &&
    Array.isArray(candidate.depth) &&
    Array.isArray(candidate.feeds) &&
    typeof candidate.revision === "string" &&
    // The rail renders these two as stale/partial copy, so a truthy string or
    // a missing flag must not pass as a shaped snapshot.
    typeof candidate.stale === "boolean" &&
    typeof candidate.partial === "boolean" &&
    (candidate.phase === "fetching" || candidate.phase === "settled")
  );
}
