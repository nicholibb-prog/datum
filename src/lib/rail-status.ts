export interface FeedFailure {
  label: string;
  error: string | null;
}

export function sourceStatus(input: {
  phase: "fetching" | "settled";
  parsed: number;
  pending: string[];
  failed: FeedFailure[];
}): string {
  if (input.phase === "fetching") {
    const names = input.pending.slice(0, 4);
    if (names.length === 0) return "Fetching the listed sources. The rail stays empty until one answers.";
    const extra = input.pending.length > names.length ? `, and ${input.pending.length - names.length} more` : "";
    return `Fetching ${names.join(", ")}${extra}.`;
  }
  if (input.parsed === 0) {
    if (input.failed.length === 0) return "No listed source has answered yet. The desk will try again.";
    const named = input.failed
      .slice(0, 4)
      .map((feed) => `${feed.label} (${feed.error ?? "failed"})`)
      .join("; ");
    return `No headlines arrived. ${named}. The desk will try those sources again.`;
  }
  return "";
}

export function emptyPanelReason(input: {
  windowCount: number;
  visibleCount: number;
  filtered: boolean;
  phase: "fetching" | "settled";
  parsed: number;
  pending: string[];
  failed: FeedFailure[];
}): string | null {
  if (input.visibleCount > 0) return null;
  if (input.filtered && input.windowCount > 0) {
    return "Zero rows match this desk, title, or must-see filter. The window itself is not empty.";
  }
  const status = sourceStatus(input);
  if (status) return status;
  const failedNote =
    input.failed.length > 0 ? ` ${input.failed.length} sources failed, including ${input.failed[0]?.label}.` : "";
  return `${input.parsed} headlines arrived. None matched a desk or a material rule.${failedNote} The desk will try again.`;
}

export function globeNote(input: { political: number; marked: number; phase: "fetching" | "settled" }): string | null {
  if (input.marked > 0) return null;
  if (input.phase === "fetching" && input.political === 0) {
    return "No country is highlighted yet. The desk is still fetching, and a highlight is a country named in a headline.";
  }
  if (input.political === 0) {
    return "No country is highlighted. The rail has no headline that names a country.";
  }
  return "No country is highlighted. The headlines on the rail do not name a country.";
}

export function failureLine(failed: FeedFailure[]): string | null {
  if (failed.length === 0) return null;
  const named = failed
    .slice(0, 3)
    .map((feed) => `${feed.label} (${feed.error ?? "failed"})`)
    .join("; ");
  return `${failed.length} sources failed: ${named}. Rows below are from sources that answered.`;
}

/**
 * One line that accounts for every parsed item (geo-t2397u). Shows totals even
 * when the record list is capped, so a drop can never go unnoticed.
 */
export function ledgerLine(input: {
  ingested: number;
  shown: number;
  duplicates: number;
  rejected: number;
  reconciled: boolean;
  byReason?: Record<string, number>;
}): string {
  if (input.ingested === 0) return "No item has arrived yet.";
  const reasons = Object.entries(input.byReason ?? {})
    .filter(([reason]) => reason !== "not_geopolitical")
    .map(([reason, count]) => `${reason} ${count}`)
    .join(", ");
  const tail = reasons ? ` (${reasons})` : "";
  const balanced = input.reconciled ? "" : " Account totals do not balance.";
  return `${input.ingested} arrived: ${input.shown} shown, ${input.duplicates} duplicates, ${input.rejected} non-geopolitical${tail}.${balanced}`;
}
