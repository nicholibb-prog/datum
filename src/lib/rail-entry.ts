import type { GeoEvent } from "@/lib/types";

/**
 * The card component reads flat keys off a rail entry. Nest's record shell reads
 * a GeoEvent. Keeping both on one object avoids a find() over ~100 rows per card
 * per render, and avoids the record losing its layering when a row is opened.
 */
export interface RailEntry extends GeoEvent {
  when: string;
  /**
   * The viewer's own zone, alongside the UTC stamp (item 88). Empty until the
   * zone has settled on the client, so the server render and the first client
   * render agree and no text flips.
   */
  whenLocal: string;
  by: string;
}

export function toRailEntry(
  event: GeoEvent,
  zone: string,
  format: (iso: string, zone: string) => { utc: string; local: string },
): RailEntry {
  const stamp = format(event.seenAt, zone);
  return { ...event, when: stamp.utc, whenLocal: stamp.local, by: event.outlet };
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
