/**
 * t2548: register the free feeds (feeds-free.ts) in the desk's registry. They
 * are appended to ENLARGED, so every consumer (polling, layers, accounting)
 * sees them with the same shape as the widened entries. A test pins that no id
 * or URL repeats.
 */
import type { Feed } from "@/lib/feeds";
import { FREE_FEEDS } from "@/lib/feeds-free";

const MIN = 60_000;

export function freeFeeds(): Feed[] {
  return FREE_FEEDS.map((entry) => ({
    id: entry.id,
    label: entry.label,
    url: entry.url,
    outlet: entry.outlet,
    outletCountry: entry.outletCountry,
    outletClass: entry.outletClass,
    language: entry.language ?? "en",
    layer: entry.layer ?? "political",
    intervalMs: entry.minutes * MIN,
    kind: entry.kind ?? "rss",
  }));
}
