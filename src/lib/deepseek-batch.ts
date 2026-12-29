/**
 * geo6 batch triage. One model call answers up to TRIAGE_BATCH_MAX rows; one
 * ~10 s call per headline is a hard ceiling that cannot clear a 4k backlog in
 * 20 min. A row the reply skips is a lane failure for that row only (backoff,
 * retry); no row is dropped and no verdict is guessed.
 */
import { chatRequest, deepseekModel } from "@/lib/deepseek";
import { failureFromStatus, type LaneFailure } from "@/lib/lane-health";
import { parseTriage, type Triage } from "@/lib/okkin";

type Env = Record<string, string | undefined>;

export const TRIAGE_BATCH_MAX = 20;
export const BATCH_TIMEOUT_MS = 60_000;

export function triageBatchMax(env: Env = process.env): number {
  const raw = Number((env.TRIAGE_BATCH_MAX ?? "").trim());
  if (!Number.isFinite(raw) || raw < 1) return TRIAGE_BATCH_MAX;
  return Math.min(40, Math.floor(raw));
}

export interface BatchRow {
  id: string;
  title: string;
  outlet: string;
}

export function batchPrompt(rows: BatchRow[]): string {
  const list = rows.map((row) => `${row.id} | ${row.outlet} | ${row.title}`).join("\n");
  return [
    'Triage news headlines. Reply ONE JSON object: {"rows":[{"id":"...","geo":"yes|no","category":"...","countries":["ISO3"],"summary":"short sentence"}]}',
    "One entry per id below, same ids, JSON only, no prose, no refusal.",
    "id | outlet | title",
    list,
  ].join("\n");
}

export function batchBody(request: ReturnType<typeof chatRequest>, rows: BatchRow[]): string {
  const body = JSON.parse(request.body) as Record<string, unknown>;
  body.max_tokens = Math.min(8_192, Math.max(250, 120 * rows.length));
  return JSON.stringify(body);
}

/** Splits a JSON reply into per-id triages; ids the reply skips are absent. */
export function parseBatchReply(content: string, ids: string[]): Map<string, Triage> {
  const out = new Map<string, Triage>();
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start < 0 || end <= start) return out;
  let rows: unknown = null;
  try {
    rows = (JSON.parse(content.slice(start, end + 1)) as { rows?: unknown }).rows;
  } catch {
    return out;
  }
  if (!Array.isArray(rows)) return out;
  const wanted = new Set(ids);
  for (const row of rows) {
    const id = String((row as { id?: unknown } | null)?.id ?? "");
    if (!wanted.has(id) || out.has(id)) continue;
    const triage = parseTriage(JSON.stringify(row));
    if (triage) out.set(id, triage);
  }
  return out;
}

export interface BatchCall {
  ok: boolean;
  error?: string;
  /** Set when the lane itself is down, not one row's answer. */
  failure?: LaneFailure;
  byId: Map<string, Triage>;
}

/** One batch request. Never throws; a non-OK reply is `ok: false`. */
export async function deepseekBatch(
  rows: BatchRow[],
  env: Env = process.env,
  doFetch: typeof fetch = fetch,
): Promise<BatchCall> {
  if (rows.length === 0) return { ok: true, byId: new Map() };
  let request: ReturnType<typeof chatRequest>;
  try {
    request = chatRequest(batchPrompt(rows), env);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "bad crew-lite host", failure: { kind: "rejected", detail: "bad address" }, byId: new Map() };
  }
  let response: Response;
  try {
    response = await doFetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: batchBody(request, rows),
      redirect: "error",
      signal: AbortSignal.timeout(BATCH_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    return { ok: false, error: timedOut ? "timeout" : "crew-lite unreachable", failure: { kind: timedOut ? "timeout" : "unreachable" }, byId: new Map() };
  }
  if (!response.ok) return { ok: false, error: `crew-lite ${response.status}`, failure: failureFromStatus(response.status), byId: new Map() };
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  const content = (payload as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) return { ok: false, error: "empty reply", failure: { kind: "bad-reply" }, byId: new Map() };
  const byId = parseBatchReply(content, rows.map((row) => row.id));
  if (byId.size === 0) return { ok: false, error: `unparsable batch (${deepseekModel(env)})`, failure: { kind: "bad-reply" }, byId };
  return { ok: true, byId };
}
