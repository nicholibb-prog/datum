import type { EventSource } from "@/lib/types";
import { listedDomain } from "@/lib/url";

/**
 * One entry per listed outlet. The key folds case and surrounding space: two
 * rows for the same publisher ("Reuters" and "Reuters ") are one outlet, not
 * two, or the card claims more corroboration than the item has.
 */
export function listedOutlets(sources: EventSource[]): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    if (!listedDomain(source.url, source.outlet)) continue;
    const name = source.outlet.trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

export function reportedByLabel(sources: EventSource[]): string {
  const outlets = listedOutlets(sources);
  if (outlets.length >= 2) return `Reported by ${outlets.length} outlets`;
  return "Single listed source";
}
