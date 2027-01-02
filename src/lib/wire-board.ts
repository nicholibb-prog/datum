import { mentionCountries } from "@/lib/places";
import type { GeoEvent } from "@/lib/types";

/**
 * One story, the same fixed set of wires, one equal slot each. A wire that has
 * no matching headline is shown as silent. Names are feed outlets (feeds.ts), in
 * alphabetical order, so no wire is ranked.
 */
export const WIRES = [
  "AFP",
  "Al Jazeera",
  "Anadolu Agency",
  "Associated Press",
  "BBC News",
  "Deutsche Welle",
  "Reuters",
  "TASS",
  "Yonhap",
] as const;

/** A denial has to be this close in time to what it denies (the cluster window). */
const WINDOW_MS = 12 * 60 * 60 * 1000;

export interface WireLine {
  title: string;
  url: string;
  seenAt: string;
  /** This headline denies what another wire's headline on the board reports. */
  denies: boolean;
}

export interface WireSlot {
  outlet: string;
  lines: WireLine[];
}

export interface WireBoard {
  slots: WireSlot[];
  /** Wires that carry the story itself; a denial found elsewhere is not counted. */
  carrying: number;
  /** Set only when one wire's headline denies what another wire's reports. */
  disputed: { denier: string; reporter: string } | null;
}

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];

/** Folds "strikes", "striking" and "struck" together. Both sides go through it. */
function stem(word: string): string {
  if (word === "struck") return "strik";
  if (word.length <= 3) return word;
  return word
    .replace(/(?:ing|ed|es|(?<!s)s|e)$/, "")
    .replace(/([bdgmnprt])\1$/, "$1");
}

const SMALL = new Set(
  "the an of in on to and or for with at by from its it be is are was were that this over into near against inside any own his her their he she they has have had been".split(" "),
);
const DIRECTION = new Set("the an its central northern southern eastern western downtown".split(" "));
const BEFORE_TARGET = new Set("on in at near against inside".split(" "));
/** Physical acts that either happened or did not. Talks and deals are left out: both sides can be half right. */
const ACTS = new Set(
  "strike airstrike attack cyberattack bomb shell raid kill launch fire hit invade seize capture sink shoot torture abduct kidnap assassinate poison breach violate"
    .split(" ")
    .map(stem),
);
/** Words in front of an act that blame nobody. */
const NEUTRAL = new Set("drone missile rocket air suicide car overnight deadly major massive fresh new".split(" "));
/** "Denies entry", "denies bail": something is withheld, nothing is contradicted. */
const WITHHELD = /\b(?:access|entry|visas?|bail|parole|appeals?|asylum|permission|permits?|requests?|bid|aid|food|water|fuel|funds|funding|rights?|to)\b/i;
/** A verb of denial in the present tense; "was denied" and "to deny" are other things. */
const DENIAL =
  /^(.*?)\b(?:den(?:ies|y)(?:\s+(?:claims?|reports?|allegations?|accusations?)\s+(?:of|that))?|(?:rejects?|refutes?|dismiss(?:es)?)\s+(?:claims?|reports?|allegations?|accusations?)\s+(?:of|that))\s+(.+)$/i;
const NOT_A_DENIAL = /(?:\b(?:to|not|never|can|cannot|could|would|may|might|must|will|should)|n['’]t)\s*$/i;
/** Headlines that do not plainly say the act happened, and happened now. */
const NOT_A_REPORT =
  /\?|n['’]t\b|\b(?:no|not|never|nor|without|den(?:y|ies|ied|ying|ials?)|reject\w*|refut\w*|dismiss\w*|false|fake|hoax|fact.?check|could|may|might|would|will|if|plan\w*|threat\w*|warn\w*|fear\w*|brac(?:es?|ing)|vow\w*|prepar\w*|ready|avert\w*|foil\w*|thwart\w*|prevent\w*|halt\w*|stops?|ends?|paus\w*|suspend\w*|calls? for|urg\w*|risk\w*|drills?|exercises?|simulat\w*|anniversary|years?|months?|weeks?|decades?|ago)\b/i;

/** Words that come straight after the act or a preposition: who or what it was done to. */
function targets(text: string): Set<string> {
  const list = words(text);
  const found = new Set<string>();
  let open = false;
  for (const word of list) {
    if (BEFORE_TARGET.has(word) || ACTS.has(stem(word))) open = true;
    else if (open && !DIRECTION.has(word)) {
      if (!SMALL.has(word)) found.add(stem(word));
      open = false;
    }
  }
  return found;
}

/** What a headline denies, or null when it denies nothing the board can check. */
function denied(title: string): { denier: string; content: string[]; on: Set<string> } | null {
  const hit = title.includes("?") ? null : DENIAL.exec(title);
  if (!hit || NOT_A_DENIAL.test(hit[1]!)) return null;
  const clause = hit[2]!.split(/[,;:|–—]|\s-\s/)[0]!;
  const all = words(clause);
  const aboutAnAct = /^(?:it|that|any)$|ing$/.test(all[0] ?? "");
  if (!aboutAnAct && WITHHELD.test(clause)) return null;
  const content = [...new Set(all.filter((word) => !SMALL.has(word)).map(stem))];
  if (content.length < 2 || !content.some((word) => ACTS.has(word))) return null;
  const on = targets(clause);
  // "Denies Gaza hospital strike": the target stands before the act.
  if (on.size === 0) for (const word of content) if (!ACTS.has(word)) on.add(word);
  return { denier: hit[1]!, content, on };
}

/**
 * True only when `denial` denies the very act that `report` says happened: every
 * word of what is denied is in the report, the act was done to the same target,
 * whoever the report blames is the one denying, and both headlines name a country
 * in common. Anything less says nothing.
 */
export function contradicts(denial: string, report: string): boolean {
  const claim = denied(denial);
  if (!claim || NOT_A_REPORT.test(report)) return false;
  const list = words(report);
  // "Russia to strike Kyiv" is still to come.
  if (list.some((word, at) => word === "to" && ACTS.has(stem(list[at + 1] ?? "")))) return false;
  const said = new Set(list.map(stem));
  if (!claim.content.every((word) => said.has(word))) return false;
  const on = targets(report);
  if (![...claim.on].some((word) => on.has(word))) return false;
  // "Iran denies the attack" and "Houthis claim the attack" are both true at once.
  const sayer = { words: new Set(words(claim.denier).map(stem)), named: mentionCountries(claim.denier) };
  const blames = (text: string) => {
    const who = words(text).filter((word) => !SMALL.has(word) && !NEUTRAL.has(word) && !claim.content.includes(stem(word)));
    return who.length === 0 || who.some((word) => sayer.words.has(stem(word))) || mentionCountries(text).some((iso) => sayer.named.includes(iso));
  };
  const act = list.find((word) => ACTS.has(stem(word)) && claim.content.includes(stem(word)))!;
  const [before = "", ...after] = report.toLowerCase().split(new RegExp(`\\b${act}\\b`, "u"));
  const by = /\bby\s+(.+)/u.exec(after.join(" "));
  if (!blames(before) || (by && !blames(by[1]!.split(/[,;:|–—]/)[0]!))) return false;
  const named = mentionCountries(report);
  return mentionCountries(denial).some((iso) => named.includes(iso));
}

interface Filed {
  outlet: string;
  line: WireLine;
}

/** The wires' own headlines on one desk row. A source without a title has the row's. */
function filed(event: Pick<GeoEvent, "title" | "sources">): Filed[] {
  const out: Filed[] = [];
  for (const source of event.sources) {
    const outlet = WIRES.find((name) => name === source.outlet.trim());
    if (outlet) out.push({ outlet, line: { title: source.title ?? event.title, url: source.url, seenAt: source.seenAt, denies: false } });
  }
  return out;
}

/** The side-by-side view of one story. `pool` is every row the page already holds. */
export function wireBoard(event: GeoEvent, pool: GeoEvent[]): WireBoard {
  const slots = WIRES.map((outlet): WireSlot => ({ outlet, lines: [] }));
  const add = (item: Filed): WireLine => {
    const { lines } = slots.find((slot) => slot.outlet === item.outlet)!;
    const have = lines.find((line) => line.title === item.line.title);
    if (!have) lines.push(item.line);
    return have ?? item.line;
  };
  const own = filed(event);
  for (const item of own) add(item);
  const carrying = slots.filter((slot) => slot.lines.length > 0).length;

  let disputed: WireBoard["disputed"] = null;
  const compare = (mine: Filed, other: Filed) => {
    if (mine.outlet === other.outlet) return;
    if (!(Math.abs(Date.parse(mine.line.seenAt) - Date.parse(other.line.seenAt)) <= WINDOW_MS)) return;
    for (const [denier, reporter] of [[mine, other], [other, mine]] as const) {
      if (!contradicts(denier.line.title, reporter.line.title)) continue;
      add(reporter);
      add(denier).denies = true;
      disputed ??= { denier: denier.outlet, reporter: reporter.outlet };
    }
  };
  const ownDenies = own.some((item) => DENIAL.test(item.line.title));
  for (const row of own.length > 0 ? pool : []) {
    for (const other of filed(row)) {
      if (!ownDenies && !DENIAL.test(other.line.title)) continue;
      for (const mine of own) compare(mine, other);
    }
  }
  return { slots, carrying, disputed };
}

/** The dispute in one sentence, or null. It says who carries which side, never who is right. */
export function disputeLine(board: WireBoard): string | null {
  if (!board.disputed) return null;
  return `Disputed: ${board.disputed.denier} carries a denial of what ${board.disputed.reporter} reports.`;
}
