/**
 * Rejection rules (geo-t2397u). An item is "non-geopolitical" only when nothing
 * in the desk anchors it to a country, a named desk or a material rule. The
 * reason string is always recorded in the drop ledger; nothing is dropped
 * without a reason.
 */
export type RejectReason = "not_geopolitical" | "classified_not_geopolitical";

/**
 * Subject matter that never clears the bar on its own, even when a country is
 * named ("Sri Lanka cricket team wins", "Sourdough recipe"). Kept deliberately
 * narrow: a politics-word anywhere in the title keeps the row.
 */
const NON_GEOPOLITICAL_SUBJECT =
  /\b(cricket|football|soccer|rugby|tennis|golf|baseball|basketball|olympic|formula one|f1)\b(?!.*\b(sanction|military|strike|war|protest|coup|border)\b)|\brecipe\b/i;

export function anchorReason(input: {
  layer: string;
  mentioned: string[];
  country: string | null;
  themes: string[];
  reasons: string[];
  datasetAlert: boolean;
  title?: string;
}): RejectReason | null {
  if (input.layer === "physical") return null;
  if (input.datasetAlert) return null;
  if (input.title && NON_GEOPOLITICAL_SUBJECT.test(input.title)) return "not_geopolitical";
  if (input.themes.length > 0) return null;
  if (input.reasons.length > 0) return null;
  if (input.mentioned.length > 0 || input.country) return null;
  return "not_geopolitical";
}
