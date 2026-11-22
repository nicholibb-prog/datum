/**
 * t2548: the ledger bound. The t2468 ledger answers "sorted once, never asked
 * again" but used to grow without limit: one line per id ever offered, kept
 * forever. This keeps it bounded by age AND by count, and only forgets rows so
 * old that the desk no longer shows them, so a row kept is never asked again.
 *
 *   TRIAGE_LEDGER_MAX_DAYS    30     older entries are removed
 *   TRIAGE_LEDGER_MAX_ENTRIES 20000  over the cap, the oldest are removed
 */
import type { TriageEntry } from "@/lib/triage-ledger";

export interface LedgerBound {
  maxDays: number;
  maxEntries: number;
}

export interface TrimResult {
  removedByAge: number;
  removedByCap: number;
  kept: number;
}

/**
 * Trims a ledger map in place (a TriageLedger's `entries` or a bare map). It
 * only returns the counts: the caller writes the file (TriageLedger's own
 * compaction does, right after).
 */
export function trimEntries(entries: Map<string, TriageEntry>, bound: LedgerBound, now: number): TrimResult {
  const maxAge = Math.max(1, bound.maxDays) * 86_400_000;
  let removedByAge = 0;
  for (const [id, entry] of entries) {
    if (now - entry.at > maxAge) {
      entries.delete(id);
      removedByAge += 1;
    }
  }
  let removedByCap = 0;
  const over = entries.size - Math.max(1, bound.maxEntries);
  if (over > 0) {
    const oldest = [...entries.entries()].sort((a, b) => a[1].at - b[1].at);
    for (let index = 0; index < over; index += 1) {
      entries.delete(oldest[index]![0]);
      removedByCap += 1;
    }
  }
  return { removedByAge, removedByCap, kept: entries.size };
}
