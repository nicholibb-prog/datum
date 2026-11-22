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
  const list = rows.map((row) => `${row.id} | ${row.outlet} | ${row.title.slice(0, 160)}`).join("\n");
  return [
    'Sort geopolitical news headlines. Reply one JSON object: {"lanes":{"<id>":"<label>"},"sum":{"<id>":"<5 words>"}}.',
    "Labels: escalate (war, attack, sanctions, coup, treaty, election result, disaster with many dead),",
    "important (named country government/military/diplomacy), ambiguous (cannot tell from the headline),",
    "other (geopolitical but routine), local (not geopolitical: sport, culture, celebrity, crime, lifestyle),",
    "duplicate (same story as another id in this list).",
    "No prose. Every id gets a label.",
    "id | outlet | title",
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
  lanes?: Record<string, unknown>;
  sum?: Record<string, unknown>;
  rows?: { id?: unknown; lane?: unknown; summary?: unknown }[];
}

/**
 * Parses a lane reply into one decision per row, in input order. Ids the reply
 * skipped are "other" (the model did not call them out). An empty row list
 * yields an empty map.
 */
export function parseLaneReply(content: string, rows: LaneRow[]): Map<string, LaneDecision> {
  const out = new Map<string, LaneDecision>();
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start < 0 || end <= start) return out;
  let reply: LaneReply | null = null;
  try {
    reply = JSON.parse(content.slice(start, end + 1)) as LaneReply;
  } catch {
    return out;
  }
  const wanted = new Map(rows.map((row) => [row.id, row]));
  const lanes = new Map<string, OkkinLane>();
  const sums = new Map<string, string>();
  if (reply?.lanes && typeof reply.lanes === "object") {
    for (const [id, value] of Object.entries(reply.lanes)) {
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
  for (const row of rows) {
    const lane = lanes.get(row.id) ?? "other";
    out.set(row.id, {
      id: row.id,
      lane,
      escalate: isEscalation(lane),
      summary: (sums.get(row.id) ?? "").replace(/\s+/g, " ").trim().slice(0, 160),
    });
  }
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
