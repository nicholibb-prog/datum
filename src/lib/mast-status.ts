/**
 * The masthead clock and status lines are pure text builders, so the copy can be
 * tested without a browser (same split as `offline.ts`). SPEC: "Times show UTC
 * and the viewer's zone, each labeled."
 */
import { failureLine, type FeedFailure } from "@/lib/rail-status";

export interface MastCounts {
  political: number;
  mustSee: number;
  countries: number;
}

/** "3 political · 1 must see · 2 countries named · updated 14:32 UTC" */
export function countsLine(counts: MastCounts, updated: string): string {
  const countries = `${counts.countries} ${counts.countries === 1 ? "country" : "countries"} named`;
  return `${counts.political} political · ${counts.mustSee} must see · ${countries} · updated ${updated}`;
}

/** Item 85: one formatter per zone, built once, not one per tick. */
const utcClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const zoneClocks = new Map<string, Intl.DateTimeFormat>();

function zoneClock(zone: string): Intl.DateTimeFormat {
  let format = zoneClocks.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      timeZoneName: "short",
    });
    zoneClocks.set(zone, format);
  }
  return format;
}

/**
 * Both clocks, each labelled: "14:32:07 UTC · 07:32:07 GMT-7". The UTC reading
 * comes first because the desk is read against UTC; the viewer's zone follows.
 * A zone the runtime rejects (or one that is already UTC) leaves the single
 * labelled UTC reading rather than throwing on every tick.
 */
export function clockLine(date: Date, zone: string): string {
  const utc = `${utcClock.format(date)} UTC`;
  if (zone === "UTC") return utc;
  let local = "";
  try {
    local = zoneClock(zone).format(date);
  } catch {
    local = "";
  }
  if (!local || local === utc || local.endsWith(" UTC")) return utc;
  return `${utc} · ${local}`;
}

export interface HealthStatus {
  text: string;
  /** True only when the line reports something the operator must hear. */
  live: boolean;
}

/**
 * The health line. A routine poll ("Fetching …", "Listed sources answered.")
 * changes every 15 s, so it is plain text: a live region on it re-announces the
 * whole status bar all day. Failures are announced once, politely. While the
 * tab cannot reach its own API the line must not claim the sources answered —
 * the offline notice carries that fact, so this line stays quiet and truthful.
 */
export function healthStatus(input: {
  offline: boolean;
  phase: "fetching" | "settled";
  pending: string[];
  failed: FeedFailure[];
}): HealthStatus {
  if (input.offline) {
    return {
      text: "The desk cannot reach its own API. Rows on the rail are the last snapshot this tab received.",
      live: false,
    };
  }
  const failed = failureLine(input.failed);
  if (failed) return { text: failed, live: true };
  if (input.phase === "fetching") {
    return { text: `Fetching ${input.pending.slice(0, 3).join(", ") || "listed sources"}.`, live: false };
  }
  return { text: "Listed sources answered.", live: false };
}
