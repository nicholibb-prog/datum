import type { EventSource } from "@/lib/types";
import { listedDomain } from "@/lib/url";

export function listedOutlets(sources: EventSource[]): string[] {
  const names: string[] = [];
  for (const source of sources) {
    if (!listedDomain(source.url, source.outlet)) continue;
    if (!names.includes(source.outlet)) names.push(source.outlet);
  }
  return names;
}

export function reportedByLabel(sources: EventSource[]): string {
  const outlets = listedOutlets(sources);
  if (outlets.length >= 2) return `Reported by ${outlets.length} outlets`;
  return "Single listed source";
}
