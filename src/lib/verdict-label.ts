import type { GeoEvent } from "@/lib/types";

/** The six labels a model may give, in the words the page uses. */
const LABEL: Record<string, string> = {
  escalate: "Major",
  important: "Important",
  other: "Routine",
  ambiguous: "Unclear",
  duplicate: "Repeat story",
  local: "Not world news",
};
const WHO: Record<string, string> = { deepseek: "DeepSeek", local: "Local model" };

type Labelled = Pick<GeoEvent, "classification" | "category" | "summary">;

/** "DeepSeek: Major", or null when no model has sorted the row. */
export function verdictLabel(event: Labelled): string | null {
  const who = WHO[event.classification ?? ""];
  const label = LABEL[event.category ?? ""];
  return who && label ? `${who}: ${label}` : null;
}

/** The same with the model's reason, for the item's own page. */
export function verdictSentence(event: Labelled): string {
  const label = verdictLabel(event);
  if (!label) return "Sorted by word rules. No model has labelled this headline.";
  const why = event.summary && event.summary !== event.category ? ` Reason given: ${event.summary.replace(/[.\s]+$/, "")}.` : "";
  return `${label}.${why} A label never hides a headline or makes it must see.`;
}
