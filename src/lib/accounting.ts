/**
 * t2397 row accounting. The ledger identity is
 *
 *   ingested = shown + duplicates + rejected
 *
 * A URL is not a row: the parser keeps the raw URL (often with
 * `?utm_source=...`), the desk stores the canonical URL, the same story can
 * arrive from two feeds, and two raw URLs can canonicalise to one key. So one
 * identity per ingested row (outlet + raw URL) lands in exactly one bucket,
 * and a row only counts as shown when the desk can still point at the event
 * it became:
 *
 *   shown       its raw URL is on a surviving event (its own or a source),
 *   rejected    the reject pass logged that same identity, with a reason,
 *   duplicates  every further row sharing an identity that was shown/rejected,
 *   lost        nothing claimed it. Listed with outlet and URL, never a count.
 *
 * The desk build calls `accountRows` (src/lib/assemble.ts) for its census, so
 * the identity below is the one that runs, not only the one the unit test
 * describes. `rejected` is checked before `shown`: a row the reject pass named
 * is rejected even when another outlet's copy put the same URL on the desk.
 */
export interface RowKey {
  outlet: string;
  url: string;
}

const SEP = "|t2397|";

export function rowKey(outlet: string, url: string): string {
  return `${(outlet ?? "").trim()}${SEP}${(url ?? "").trim()}`;
}

export interface Accounting {
  ingested: number;
  shown: number;
  duplicates: number;
  rejected: number;
  /** Rows no bucket claimed: the ledger gap, one entry per row. */
  lost: RowKey[];
  reconciled: boolean;
}

/** `surviving`: raw URLs on the desk (event URL plus every source URL). */
export function accountRows(input: { ingested: RowKey[]; surviving: string[]; rejected: string[] }): Accounting {
  const surviving = new Set(input.surviving.map((url) => (url ?? "").trim()));
  const rejectedKeys = new Set(input.rejected);
  const seen = new Map<string, number>();
  for (const row of input.ingested) {
    const key = rowKey(row.outlet, row.url);
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  let shown = 0;
  let duplicates = 0;
  let rejected = 0;
  const lost: RowKey[] = [];
  for (const [key, amount] of seen) {
    const [outlet, url] = key.split(SEP);
    if (rejectedKeys.has(key)) {
      rejected += 1;
      duplicates += amount - 1;
    } else if (surviving.has((url ?? "").trim())) {
      shown += 1;
      duplicates += amount - 1;
    } else {
      lost.push({ outlet: outlet ?? "", url: url ?? "" });
      duplicates += amount - 1;
    }
  }
  return {
    ingested: input.ingested.length,
    shown,
    duplicates,
    rejected,
    lost,
    reconciled: input.ingested.length === shown + duplicates + rejected,
  };
}
