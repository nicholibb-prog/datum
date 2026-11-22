/**
 * t2548: the first-pass sort. Every new row is sorted once by the free local
 * Ollama model ("Okkin") and gets exactly one lane verdict:
 *
 *   drop       not geopolitical, or not new (same story as an earlier row)
 *   deepseek   escalate | important | ambiguous -> DeepSeek Flash (batched)
 *   done       anything else: sorted locally, the desk is done with it
 *
 * The model is asked for ONE short token per row so one small call sorts many
 * rows at once (batches of OKKIN_BATCH_SIZE with a cool-down between them,
 * think off, num_ctx 2048, short keep_alive). Parsing is tolerant: a reply
 * that only names the interesting ids still sorts every other row "other".
 */
import type { Triage } from "@/lib/okkin";

export type OkkinLane = "escalate" | "important" | "ambiguous" | "other" | "local" | "duplicate";

export interface LaneRow {
  id: string;
  title: string;
  outlet: string;
}

export interface LaneDecision {
  id: string;
  lane: OkkinLane;
  /** True when the row goes to DeepSeek Flash. */
  escalate: boolean;
  summary: string;
}

export const LANES: OkkinLane[] = ["escalate", "important", "ambiguous", "other", "local", "duplicate"];

export function isEscalation(lane: OkkinLane): boolean {
  return lane === "escalate" || lane === "important" || lane === "ambiguous";
}

export function lanePrompt(rows: LaneRow[]): string {
  // A 16-hex row id costs ~20 output tokens at 4 chars/token, and a 6-row
  // batch then hit num_predict=96 and truncated mid-JSON -> "unparsable lane
  // reply" for every batch. Rows are numbered here and mapped back on parse.
  const list = rows.map((row, index) => `${index + 1} | ${row.outlet} | ${row.title.slice(0, 160)}`).join("\n");
  return [
    'Sort geopolitical news headlines. Reply one JSON object: {"lanes":{"<row number>":"<label>"},"sum":{"<row number>":"<5 words>"}}.',
    "Labels: escalate (war, attack, sanctions, coup, treaty, election result, disaster with many dead),",
    "important (named country government/military/diplomacy), ambiguous (cannot tell from the headline),",
    "other (geopolitical but routine), local (not geopolitical: sport, culture, celebrity, crime, lifestyle),",
    "duplicate (same story as another row in this list).",
    "No prose. Use the row number, not its headline. Every row gets a label.",
    "row | outlet | title",
    list,
  ].join("\n");
}

/** The one label a model answer maps to, or null when it names none. */
export function laneOf(raw: unknown): OkkinLane | null {
  const text = String(raw ?? "").toLowerCase();
  if (!text) return null;
  if (/esc/.test(text)) return "escalate";
  if (/imp/.test(text)) return "important";
  if (/amb|unc|unk/.test(text)) return "ambiguous";
  if (/dup/.test(text)) return "duplicate";
  if (/local|no[n_]?geo|\bno\b/.test(text)) return "local";
  if (/other|rou|low/.test(text)) return "other";
  return null;
}

interface LaneReply {
  lanes?: Record<string, unknown> | { id?: unknown; row?: unknown; lane?: unknown; label?: unknown }[];
  sum?: Record<string, unknown>;
  rows?: { id?: unknown; lane?: unknown; summary?: unknown }[];
}

/**
 * Last-resort read of a reply that JSON.parse rejected because the model ran
 * out of output tokens (`done_reason: "length"`). Only the `"lanes"` object is
 * scanned, so the `"sum"` summaries cannot be mistaken for labels. Complete
 * `"key":"label"` pairs count; the cut pair is ignored and its row defaults to
 * "other" like any unnamed row.
 */
function salvageLanes(text: string): Record<string, unknown> | null {
  const marker = text.search(/"lanes"\s*:\s*\{/);
  if (marker < 0) return null;
  const open = text.indexOf("{", marker);
  const sumAt = text.indexOf('"sum"', open + 1);
  const chunk = text.slice(open + 1, sumAt > 0 ? sumAt : undefined);
  const lanes: Record<string, unknown> = {};
  let found = false;
  for (const match of chunk.matchAll(/"([^"\\]{1,64})"\s*:\s*"([^"\\]{0,40})"/g)) {
    lanes[match[1]!] = match[2];
    found = true;
  }
  return found ? lanes : null;
}

/**
 * Parses a lane reply into one decision per row, in input order. Ids the reply
 * skipped are "other" (the model did not call them out). An empty row list
 * yields an empty map.
 */
export function parseLaneReply(content: string, rows: LaneRow[]): Map<string, LaneDecision> {
  const out = new Map<string, LaneDecision>();
  const start = content.indexOf("{");
  if (start < 0) return out;
  const end = content.lastIndexOf("}");
  let reply: LaneReply | null = null;
  if (end > start) {
    try {
      reply = JSON.parse(content.slice(start, end + 1)) as LaneReply;
    } catch {
      reply = null;
    }
  }
  if (!reply) {
    // Truncated output has no closing brace; recover the complete lane pairs
    // so one cut batch still sorts most of its rows instead of none.
    const salvaged = salvageLanes(content.slice(start));
    if (!salvaged) return out;
    reply = { lanes: salvaged };
  }
  // The prompt numbers rows (1-based) so ids stay out of the output budget.
  // Real ids are still accepted, so older replies and hand-written tests parse.
  const wanted = new Map<string, LaneRow>();
  rows.forEach((row, index) => {
    wanted.set(row.id, row);
    wanted.set(String(index + 1), row);
  });
  const lanes = new Map<string, OkkinLane>();
  const sums = new Map<string, string>();
  if (reply?.lanes && typeof reply.lanes === "object") {
    const pairs: [string, unknown][] = Array.isArray(reply.lanes)
      ? reply.lanes.map((item) => [String(item?.id ?? item?.row ?? ""), item?.lane ?? item?.label])
      : Object.entries(reply.lanes);
    for (const [id, value] of pairs) {
      const lane = laneOf(value);
      if (wanted.has(id) && lane) lanes.set(id, lane);
    }
  }
  if (Array.isArray(reply?.rows)) {
    for (const row of reply.rows) {
      const id = String(row?.id ?? "");
      if (!wanted.has(id)) continue;
      const lane = laneOf(row?.lane);
      if (lane) lanes.set(id, lane);
      if (typeof row?.summary === "string") sums.set(id, row.summary);
    }
  }
  if (reply?.sum && typeof reply.sum === "object") {
    for (const [id, value] of Object.entries(reply.sum)) {
      if (wanted.has(id) && typeof value === "string") sums.set(id, value);
    }
  }
  if (lanes.size === 0) return out;
  rows.forEach((row, index) => {
    const slot = String(index + 1);
    const lane = lanes.get(row.id) ?? lanes.get(slot) ?? "other";
    const summary = sums.get(row.id) ?? sums.get(slot) ?? "";
    out.set(row.id, {
      id: row.id,
      lane,
      escalate: isEscalation(lane),
      summary: summary.replace(/\s+/g, " ").trim().slice(0, 160),
    });
  });
  return out;
}

/** A lane decision as the desk's Triage shape (kept: nothing is dropped). */
export function laneAsTriage(decision: LaneDecision): Triage {
  return {
    geo: decision.lane === "local" ? "no" : "yes",
    category: decision.lane,
    countries: [],
    summary: decision.summary || decision.lane,
    classified: true,
  };
}
