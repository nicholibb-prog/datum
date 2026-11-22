export const OUTLET_CAP = 8;

export function capPerOutlet<T extends { outlet: string }>(items: T[], cap = OUTLET_CAP): T[] {
  const counts = new Map<string, number>();
  const kept: T[] = [];
  for (const item of items) {
    const outlet = item.outlet || "unknown";
    const seen = counts.get(outlet) ?? 0;
    if (seen >= cap) continue;
    counts.set(outlet, seen + 1);
    kept.push(item);
  }
  return kept;
}
