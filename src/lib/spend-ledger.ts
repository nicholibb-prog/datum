/**
 * geo-t2560: a reusable spend ledger. Same file format and same MT-day
 * arithmetic as the triage budget (reserve before a call, settle after), so
 * one reader can answer "what did DeepSeek cost today" for every lane.
 *
 * The live file is `data/triage-budget.jsonl`: the cheap triage lane opens a
 * reservation on it. A lane cannot open a reservation of its own it already
 * holds, so `BudgetGuard.reserve` takes an `owner` and a second lane's
 * reservation is allowed inside the same guard and charged to the same cap.
 */
export const RESERVE_SLACK_USD = 1e-9;

/** The MT calendar day a moment falls on, "YYYY-MM-DD". */
export function mountainDay(now: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Denver",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(now));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export interface SpendEvent {
  ev: "reserve" | "settle";
  id: string;
  day: string;
  usd: number;
  /** Which lane spent it (absent on lines written before geo-t2560). */
  lane?: string;
}

/** Sum one MT day's spend from parsed ledger lines: settles, plus open reserves. */
export function spendOnDay(lines: SpendEvent[], day: string): { settledUsd: number; openUsd: number; calls: number } {
  let settledUsd = 0;
  let openUsd = 0;
  let calls = 0;
  const settled = new Set<string>();
  for (const line of lines) if (line.ev === "settle" && line.day === day) settled.add(line.id);
  for (const line of lines) {
    if (line.day !== day) continue;
    if (line.ev === "settle") settledUsd += line.usd;
    else if (!settled.has(line.id)) openUsd += line.usd;
  }
  for (const line of lines) if (line.ev === "reserve" && line.day === day) calls += 1;
  return { settledUsd: Math.round(settledUsd * 1e6) / 1e6, openUsd: Math.round(openUsd * 1e6) / 1e6, calls };
}
