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
 *
 * W04: the old veto was a lookahead *after* the sport word, so it only saw the
 * tail of the title — "Rocket attack kills three at a football stadium" was
 * dropped as not_geopolitical even though the hard news is in front. The whole
 * title is now checked for a hard-news word, and the veto runs after the desk
 * and material-rule anchors instead of before them.
 */
const SPORT_OR_RECIPE =
  /\b(cricket|football|soccer|rugby|tennis|golf|baseball|basketball|olympic|formula one|f1)\b|\brecipe\b/i;
const HARD_NEWS =
  /\b(sanction\w*|military|strike\w*|war|protest\w*|coup|border|kill\w*|dead|death\w*|attack\w*|bomb\w*|missile\w*|rocket\w*|explosion\w*|troops|ceasefire|hostage\w*|refugee\w*|election\w*|invasion|drone\w*)\b/i;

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
  // A named desk or a material rule is an anchor of its own; the sport/recipe
  // veto only settles a row whose sole anchor would be a country name.
  if (input.themes.length > 0) return null;
  if (input.reasons.length > 0) return null;
  if (input.title && SPORT_OR_RECIPE.test(input.title) && !HARD_NEWS.test(input.title)) return "not_geopolitical";
  if (input.mentioned.length > 0 || input.country) return null;
  return "not_geopolitical";
}
