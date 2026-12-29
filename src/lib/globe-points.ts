import type { GeoEvent } from "@/lib/types";

export interface GlobePointIn {
  id: string;
  lat: number;
  lng: number;
  mustSee: boolean;
}

export interface StackedPoint<T extends GlobePointIn> {
  x: T;
  count: number;
  /** True when at least one member of the stack is a must-see item. */
  mustSee: boolean;
  ids: string[];
}

/**
 * t2469: a pin that is not a real coordinate. GDELT place rows with no fix
 * arrive as null -> Number(null) = 0, so (0,0) in the Gulf of Guinea drew as
 * an ordinary stack and read as a broken globe. 0,0 is not a dateline point:
 * nothing on this desk sits in the Atlantic there.
 */
export function isBlankCoordinate(lat: number, lng: number): boolean {
  return lat === 0 && lng === 0;
}

/** True when a row can be drawn: finite, on the sphere, not the 0,0 null fix. */
export function usablePoint(lat: unknown, lon: unknown): boolean {
  const a = typeof lat === "number" ? lat : Number.NaN;
  const b = typeof lon === "number" ? lon : Number.NaN;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (Math.abs(a) > 90 || Math.abs(b) > 180) return false;
  return !isBlankCoordinate(a, b);
}

const CELL = 0.75;

/**
 * Collapses coincident pins into one marker. GDELT places tens of stories at the
 * same city point; drawing every one costs draw calls and paints an unreadable
 * blob. t2469: pins that share a cell are collapsed to their mean fix instead
 * of all being drawn at the first member (the latter pulled a whole stack to
 * one country's edge and made clicks open the wrong place).
 */
export function stackPoints<T extends GlobePointIn>(points: T[], cell = CELL): StackedPoint<T>[] {
  const groups = new Map<string, StackedPoint<T> & { sumLat: number; sumLng: number }>();
  for (const point of points) {
    if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) continue;
    if (Math.abs(point.lat) > 90 || Math.abs(point.lng) > 180) continue;
    if (isBlankCoordinate(point.lat, point.lng)) continue;
    const key = cell <= 0 ? `${point.lat},${point.lng}` : `${Math.floor(point.lat / cell)},${Math.floor(point.lng / cell)}`;
    const prev = groups.get(key);
    if (prev) {
      prev.count += 1;
      prev.mustSee = prev.mustSee || point.mustSee;
      prev.ids.push(point.id);
      prev.sumLat += point.lat;
      prev.sumLng += point.lng;
      continue;
    }
    groups.set(key, { x: point, count: 1, mustSee: point.mustSee, ids: [point.id], sumLat: point.lat, sumLng: point.lng });
  }
  const out: StackedPoint<T>[] = [];
  for (const group of groups.values()) {
    const mean = group.count > 1
      ? { ...group.x, lat: group.sumLat / group.count, lng: group.sumLng / group.count }
      : group.x;
    out.push({ x: mean, count: group.count, mustSee: group.mustSee, ids: group.ids });
  }
  return out;
}

/**
 * The keyboard/touch chips are the only pointer-free path to a plotted place,
 * so the shortlist may not be the first ten stacks in arrival order: that let
 * ten ordinary city clusters hide every must-see one. Must-see first, then the
 * busiest cluster, then id for a stable order across renders.
 */
export function pinShortlist<T extends GlobePointIn>(stacks: StackedPoint<T>[], limit: number): StackedPoint<T>[] {
  const room = Number.isFinite(limit) ? Math.floor(limit) : 0;
  if (room <= 0) return [];
  return [...stacks]
    .sort((a, b) => {
      if (a.mustSee !== b.mustSee) return a.mustSee ? -1 : 1;
      if (a.count !== b.count) return b.count - a.count;
      return a.x.id.localeCompare(b.x.id);
    })
    .slice(0, room);
}

/** Repeated polygon lookups are linear scans; a Map keeps hover/click O(1). */
export function indexByFeature<T extends { feature: unknown }>(shapes: T[]): Map<unknown, T> {
  const map = new Map<unknown, T>();
  for (const shape of shapes) map.set(shape.feature, shape);
  return map;
}

/** Clicking a stack opens the must-see member first, then the newest pin. */
export function stackPick<T extends GlobePointIn>(stack: StackedPoint<T>, events: GeoEvent[]): GeoEvent | null {
  if (stack.mustSee) {
    const sealed = stack.ids
      .map((id) => events.find((event) => event.id === id))
      .find((event) => event?.mustSee);
    if (sealed) return sealed;
  }
  return events.find((event) => event.id === stack.ids[0]) ?? null;
}

/** Country highlight: must-see wins over a plain event mention. */
export function mergeMark(marked: Record<string, "event" | "must">, iso3: string, mustSee: boolean): void {
  if (mustSee) marked[iso3] = "must";
  else if (marked[iso3] !== "must") marked[iso3] = "event";
}

/** Opening a pin always yields a nested stack: region, country, event. */
export function pinStackFor(
  event: Pick<GeoEvent, "countryIso3" | "mentionedIso3"> | undefined,
  regionOf: (iso3: string | null) => string | null | undefined,
  countryName: (iso3: string) => string,
): { region: string; country: { iso3: string; name: string } | null } | null {
  if (!event) return null;
  const iso = event.countryIso3 ?? event.mentionedIso3[0] ?? null;
  return {
    region: regionOf(iso) ?? "Unlisted",
    country: iso ? { iso3: iso, name: countryName(iso) } : null,
  };
}
