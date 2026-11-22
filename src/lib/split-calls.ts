/**
 * t2411 split: process-wide store for the DeepSeek/Okkin split (module state
 * is per-route in Next, so it lives on globalThis like the desk bag).
 *
 * t2548: also the map key for a queue/entry id. An id that is a prefix with an
 * ordinal collapses into an ordered bucket; any other id keys by itself, so
 * two different rows can never share a key.
 */
import { emptySplit, type SplitStoreShape } from "@/lib/split-store";

const KEY = "__datumSplit";

type Global = typeof globalThis & { [KEY]?: SplitStoreShape };

export function entryKey(id: string): string {
  let text = id.toLowerCase();
  let scale = 0;
  while (scale < 2) {
    const match = /^(.*?)(\d+)$/.exec(text);
    if (!match || match[1].length === 0) break;
    text = match[1];
    scale += 1;
  }
  return scale > 0 ? `s:${text}#${scale}` : id;
}

/** Retry list: every waiting id, oldest first, none dropped. */
export function queuedItems(): { id: string; title: string; outlet: string }[] {
  const queue = splitBag().queue;
  return [...queue.entries()]
    .sort((a, b) => a[1].since - b[1].since)
    .map(([id, entry]) => ({ id, title: entry.title, outlet: entry.outlet }));
}

export function splitBag(): SplitStoreShape {
  const global = globalThis as Global;
  global[KEY] ??= emptySplit();
  return global[KEY];
}
