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
  // A failure is a reason the rail is empty, so it is named in every phase:
  // during a first fetch the pending list used to be the whole story.
  const failedNote =
    input.failed.length > 0
      ? ` ${input.failed.length} ${input.failed.length === 1 ? "source has" : "sources have"} already failed.`
      : "";
  if (input.phase === "fetching") {
    const names = input.pending.slice(0, 4);
    if (names.length === 0) {
      return `Fetching the listed sources. The rail stays empty until one answers.${failedNote}`;
    }
    const extra = input.pending.length > names.length ? `, and ${input.pending.length - names.length} more` : "";
    return `Fetching ${names.join(", ")}${extra}.${failedNote}`;
  }
  if (input.parsed === 0) {
    if (input.failed.length === 0) {
      // Settled with no failures means every listed source answered; saying
      // "no source has answered yet" here was false, and it hid the real
      // reason the rail is empty (they answered with nothing).
      return "Every listed source answered, and none carried an item for this window. The desk will try again.";
    }
    const named = input.failed
      .slice(0, 4)
      .map((feed) => `${feed.label} (${feed.error ?? "failed"})`)
      .join("; ");
    // Four names is the whole visible list only when there are four failures;
    // with more, say how many went unnamed instead of stopping mid-list.
    const rest = input.failed.length > 4 ? `; and ${input.failed.length - 4} more` : "";
    return `No headlines arrived. ${named}${rest}. The desk will try those sources again.`;
  }
  return "";
}

export function emptyPanelReason(input: {
  windowCount: number;
  visibleCount: number;
  /** Rows rendered in the physical section. A rail with physical rows is not empty. */
  visiblePhysical?: number;
  filtered: boolean;
  phase: "fetching" | "settled";
  parsed: number;
  pending: string[];
  failed: FeedFailure[];
}): string | null {
  if (input.visibleCount > 0) return null;
  // The political list is the only one this reason explains. When physical
  // rows are on screen, "no headlines arrived" contradicted what was below it.
  if ((input.visiblePhysical ?? 0) > 0) {
    return "No political item matches this view. Physical items are listed below.";
  }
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
  return `${failed.length} source${failed.length === 1 ? "" : "s"} failed: ${named}. Rows on the rail are from sources that answered.`;
}

/**
 * SPEC.md:8,35: political rows kept on the rail vs held back by the 100-item
 * ceiling. `shown` in the ledger counts the desk (rail + depth), so without
 * this split a capped rail would look like it was showing every row. There is
 * no per-outlet ceiling (SPEC.md:18); the only ceiling is volume.
 */
export interface RailCapInfo {
  cap: number;
  kept: number;
  /** Rows held back by the 100-item volume ceiling. */
  held: number;
  /** Titles of the held rows (bounded), so the ledger names what it cut. */
  heldTitles?: string[];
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
  /** Present when the build applied the rail cap (SPEC.md:8,35). */
  rail?: RailCapInfo;
}): string {
  if (input.ingested === 0) return "No item has arrived yet.";
  const reasons = Object.entries(input.byReason ?? {})
    .filter(([reason]) => reason !== "not_geopolitical")
    .map(([reason, count]) => `${reason} ${count}`)
    .join(", ");
  const tail = reasons ? ` (${reasons})` : "";
  const balanced = input.reconciled ? "" : " Account totals do not balance.";
  const capNote = input.rail ? capNoteFor(input.rail) : "";
  return `${input.ingested} arrived: ${input.shown} shown, ${input.duplicates} duplicates, ${input.rejected} non-geopolitical${tail}.${balanced}${capNote}`;
}

/** Names what the rail ceiling held back, so a cut is never silent. */
function capNoteFor(rail: RailCapInfo): string {
  if (rail.held <= 0) return "";
  return ` ${rail.kept} on the rail; ${rail.held} held by the ${rail.cap}-item cap.`;
}
