import { matchDesks } from "@/lib/desks";
import { titleMatchesMaterial } from "@/lib/must-see";
import { mentionCountries } from "@/lib/places";

/**
 * t2397 rule fallback for Okkin. When the local model is down, slow, or
 * answers unparsably, every item still gets a geo tag, a category and a
 * one-line summary from its own headline. Nothing is dropped because a model
 * is missing; the event only carries `classification: "rules"`.
 */
export type RuleCategory =
  | "conflict"
  | "sanctions"
  | "diplomacy"
  | "elections"
  | "government"
  | "economy"
  | "energy"
  | "disaster"
  | "crime"
  | "sport"
  | "culture"
  | "other";

export interface RuleTriage {
  geo: "yes" | "no" | "unknown";
  category: RuleCategory | "unclassified";
  countries: string[];
  summary: string;
  classified: boolean;
}

const RULES: [RuleCategory, RegExp][] = [
  ["conflict", /\b(war|strikes?|airstrikes?|shelling|missiles?|drones?|troops|offensive|ceasefire|battle|militants?|insurgen\w*|kill(ed|s|ing)?|casualt\w*|attacks?|bomb\w*|clashes?|front line)\b/i],
  ["sanctions", /\b(sanction|sanctions|ofac|blacklist|asset freeze|export control|entity list)\b/i],
  ["elections", /\b(election|elections|ballot|poll|polls|vote|votes|voters|referendum|runoff)\b/i],
  ["diplomacy", /\b(talks|summit|diplomat|treaty|accord|relations|mediat|envoy|negotiat|visit|bilateral)\b/i],
  ["energy", /\b(oil|gas|opec|pipeline|refinery|nuclear plant|grid|power plant|barrel)\b/i],
  ["economy", /\b(trade|tariff|economy|inflation|currency|budget|gdp|market|debt|imf|exports|imports)\b/i],
  ["disaster", /\b(earthquake|flood|cyclone|hurricane|typhoon|wildfire|volcano|tsunami|drought|landslide)\b/i],
  ["crime", /\b(arrest|arrested|charged|court|trial|police|fraud|smuggl|suspect)\b/i],
  ["sport", /\b(cricket|football|soccer|tennis|olympic|rugby|basketball|FIFA|World Cup)\b/i],
  ["culture", /\b(film|movie|music|festival|exhibition|artist|novel|award)\b/i],
  ["government", /\b(parliament|cabinet|minister|president|prime minister|court ruling|decree|appoint)\b/i],
];

const GEO_WIDE =
  /\b(war|strike|airstrike|missile|sanction|election|ceasefire|coup|embassy|treaty|border|troops|refugee|military|diplomat|summit|parliament|president|prime minister)\b/i;

/**
 * Classifies one headline with no model call. Countries come from the same
 * place matcher the desk uses, so a rule tag names the same country the rail
 * would; `geo` is "yes" only when the item has an anchor (country, desk or
 * material rule) or the headline uses plainly political words.
 */
export function ruleTriage(title: string, outlet: string): RuleTriage {
  const countries = mentionCountries(title);
  const themes = matchDesks(title);
  const material = titleMatchesMaterial(title);
  let category: RuleCategory = "other";
  for (const [name, pattern] of RULES) {
    if (pattern.test(title)) {
      category = name;
      break;
    }
  }
  const politicalWords = GEO_WIDE.test(title);
  const anchored = countries.length > 0 || themes.length > 0 || material;
  const geo: RuleTriage["geo"] = countries.length > 0 || politicalWords || themes.length > 0 ? "yes" : anchored ? "yes" : "unknown";
  const where = countries.length > 0 ? countries.join(", ") : themes.length > 0 ? themes.join(", ") : "no named country";
  const summary = `${title.replace(/\s+/g, " ").trim().slice(0, 200)} (${outlet}; ${category}; ${where})`;
  return { geo, category, countries, summary, classified: true };
}
