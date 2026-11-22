import type { GeoEvent } from "@/lib/types";

/**
 * The card component reads flat keys off a rail entry. Nest's record shell reads
 * a GeoEvent. Keeping both on one object avoids a find() over ~100 rows per card
 * per render, and avoids the record losing its layering when a row is opened.
 */
export interface RailEntry extends GeoEvent {
  when: string;
  by: string;
}

export function toRailEntry(event: GeoEvent, zone: string, format: (iso: string, zone: string) => { utc: string }): RailEntry {
  return { ...event, when: format(event.seenAt, zone).utc, by: event.outlet };
}

/** Every entry's own GeoEvent, flattened once, so nesting never falls back to []. */
export function railPool(entries: RailEntry[], depth: GeoEvent[]): GeoEvent[] {
  const seen = new Set<string>();
  const pool: GeoEvent[] = [];
  for (const entry of [...entries, ...depth]) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    pool.push(entry);
  }
  return pool;
}
