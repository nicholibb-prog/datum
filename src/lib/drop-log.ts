import { createHash } from "node:crypto";

import { redactUrl } from "@/lib/redact";

import type { RawItem } from "@/lib/types";

/**
 * Drop ledger (geo-t2397u). "Nothing skipped": every item the feed parser
 * produced is accounted for in exactly one bucket per build —
 *
 *   shown    an event still in the built desk (rail or depth window),
 *   duplicate an item collapsed into an earlier event (carries that id),
 *   rejected  an item with no geopolitical anchor (carries a reason).
 *
 * The lists are capped for memory, the totals never are. Invariant:
 * ingested = shown + duplicates + rejected (see reconcile).
 */

export type RejectReason =
  | "not_geopolitical"
  | "classified_not_geopolitical"
  | "no_title_or_url"
  | "unparsable_date"
  | "outside_window"
  /** t2397: near-title row on a different named country; shown as its own row. */
  | "kept_split_country";

export type DuplicateKind = "same_url" | "near_title";

export interface DuplicateRecord {
  detail: "duplicate";
  itemId: string;
  duplicates: string;
  title: string;
  url: string;
  outlet: string;
  kind: DuplicateKind;
}

export interface RejectedRecord {
  detail: "rejected";
  itemId: string;
  reason: RejectReason;
  title: string;
  url: string;
  outlet: string;
  /** t2397: canonical key of the URL, so a row can be traced to its event. */
  canonical?: string;
}

export type DropRecord = DuplicateRecord | RejectedRecord;

export interface DropLedger {
  ingested: number;
  shown: number;
  duplicates: number;
  rejected: number;
  /** True when ingested = shown + duplicates + rejected. */
  reconciled: boolean;
  byReason: Record<string, number>;
  /** Rejected rows with no record in `records` (the list is capped). */
  byReasonRowsUnlisted: number;
  records: DropRecord[];
}

export const LEDGER_CAPACITY = 2_000;

/**
 * Id for the *row as ingested* (raw URL, only trimmed), so a duplicate row has
 * a distinct id from the event it collapsed into. The ids a duplicate points
 * at (DuplicateRecord.duplicates) are event ids — see eventId().
 */
export function itemId(item: Pick<RawItem, "url">): string {
  return createHash("sha256").update(item.url.trim()).digest("hex").slice(0, 16);
}

/** Event id for a canonical URL: sha256, first 16 hex chars. */
export function eventId(canonical: string): string {
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

/** True only when every ingested item was accounted for exactly once. */
export function reconcile(ingested: number, shown: number, duplicates: number, rejected: number): boolean {
  return ingested === shown + duplicates + rejected;
}

export class Ledger {
  private readonly records: DropRecord[] = [];

  private counts = { duplicate: 0, rejected: 0 };

  private readonly reasons = new Map<string, number>();

  private shown = 0;

  private ingested = 0;

  start(count: number): void {
    this.ingested = count;
  }

  duplicate(record: Omit<DuplicateRecord, "detail">): void {
    this.push({ detail: "duplicate", ...record });
    this.counts.duplicate += 1;
  }

  reject(record: Omit<RejectedRecord, "detail">): void {
    this.push({ detail: "rejected", ...record });
    this.counts.rejected += 1;
    this.reasons.set(record.reason, (this.reasons.get(record.reason) ?? 0) + 1);
  }

  keep(shown: number): void {
    this.shown = shown;
  }

  /**
   * t2397: an anchored row that lost a near-title merge only because the two
   * rows named different countries. It stays on the desk as its own row, so it
   * counts as shown and is recorded with its reason, never as a silent drop.
   */
  keptSplit(records: Omit<DuplicateRecord, "detail" | "kind">[]): void {
    for (const record of records) this.push({ detail: "duplicate", ...record, kind: "same_url" });
    this.reasons.set("kept_split_country", records.length);
  }

  /** Merged rows that were kept as separate rows (different named country). */
  splitKept(count: number): void {
    this.splitRows = count;
  }

  private splitRows = 0;

  /**
   * Sets the exact duplicate count. The record list is capped for memory, but
   * the totals must always reconcile, so the build supplies the real count.
   */
  duplicateTotal(count: number): void {
    this.counts.duplicate = count;
  }

  /** Same contract as duplicateTotal, for the reject bucket. */
  rejectedTotal(count: number): void {
    this.counts.rejected = count;
  }
  /**
   * t2397: the reject pass runs per canonical row while `rejected` counts
   * ingested rows. The record list is capped and holds fewer entries than the
   * total, so each reason's row count is listed here and the difference is
   * reported as `byReasonRowsUnlisted` rather than being hidden.
   */
  rejectedRows(count: number): void {
    this.rejectedRowTotal = count;
  }

  private rejectedRowTotal = 0;

  private push(record: DropRecord): void {
    // Item 176: every recorded row goes through here, so this is the one place
    // that has to strip credentials out of a stored URL. Counts are untouched.
    const safe = record.url ? { ...record, url: redactUrl(record.url) } : record;
    if (this.records.length < LEDGER_CAPACITY) this.records.push(safe);
  }

  finish(): DropLedger {
    return {
      ingested: this.ingested,
      shown: this.shown + this.splitRows,
      duplicates: this.counts.duplicate,
      rejected: this.counts.rejected,
      reconciled: reconcile(this.ingested, this.shown, this.counts.duplicate, this.counts.rejected),
      byReason: Object.fromEntries([...this.reasons].sort((a, b) => a[0].localeCompare(b[0]))),
      byReasonRowsUnlisted: Math.max(0, this.counts.rejected - this.rejectedRowTotal),
      records: [...this.records],
    };
  }
}
