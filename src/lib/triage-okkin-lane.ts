/**
 * t2548: the Okkin lane client. Free local Ollama on 127.0.0.1:11434.
 *
 *   - the smallest suitable installed model is picked from /api/tags
 *     (okkin-lite first, then any small qwen/coder build, then a 4b);
 *   - every request is one batched sort: think off, num_ctx small,
 *     num_predict small, keep_alive short, temperature 0;
 *   - batches run one at a time with a cool-down between them;
 *   - no request leaves the loopback.
 */
import type { LaneFailure } from "@/lib/lane-health";
import { isLocalRequest, resolveOllamaOrigin } from "@/lib/okkin";
import { lanePrompt, parseLaneReply, type LaneDecision, type LaneRow } from "@/lib/triage-lane";
import { geoBatchTimeoutMs, okkinLaneBatchSize, okkinLaneCooldownMs, okkinKeepAlive, okkinNumCtx, okkinNumPredict } from "@/lib/triage-lane-config";

type Env = Record<string, string | undefined>;
type Sleeper = (ms: number) => Promise<void>;

export interface TaggedModel {
  name: string;
  size?: number;
  parameter_size?: string;
}

/** Preference: an explicit name, then the small Okkin builds, then a 4b. */
const PREFERRED = [/^okkin-lite/i, /^okkin-gpu/i, /^okkin:/i, /qwen.*:[0-9.]+b/i, /:e4b$/i, /:4b$/i];
/** Above this parameter count a model is "not small" on a 6 GB host. */
const SMALL_PARAM_MAX = 12;

function paramsBillion(model: TaggedModel): number | null {
  const text = model.parameter_size ?? "";
  const match = /([0-9.]+)\s*([BMT])/i.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  const unit = match[2].toUpperCase();
  if (!Number.isFinite(value)) return null;
  return unit === "B" ? value : unit === "M" ? value / 1000 : value * 1000;
}

/**
 * The smallest suitable model among the installed ones. An explicit
 * OKKIN_LANE_MODEL wins if installed; otherwise the first preferred pattern
 * whose models are small, taking the smallest of that pattern; an unknown list
 * falls back to the first small model, and a list with no small model to its
 * smallest entry.
 */
export function pickLaneModel(installed: TaggedModel[], env: Env = process.env): string | null {
  if (installed.length === 0) return null;
  const explicit = (env.OKKIN_LANE_MODEL ?? "").trim();
  if (explicit && installed.some((model) => model.name === explicit)) return explicit;
  const small = installed.filter((model) => {
    const params = paramsBillion(model);
    return params !== null && params <= SMALL_PARAM_MAX;
  });
  const pool = small.length > 0 ? small : installed;
  for (const pattern of PREFERRED) {
    const hits = pool.filter((model) => pattern.test(model.name));
    if (hits.length === 0) continue;
    return hits.sort((a, b) => (paramsBillion(a) ?? 99) - (paramsBillion(b) ?? 99))[0]!.name;
  }
  return pool.sort((a, b) => (paramsBillion(a) ?? 99) - (paramsBillion(b) ?? 99))[0]!.name;
}

export function laneRequest(model: string, prompt: string, env: Env = process.env): { url: string; headers: Record<string, string>; body: string } {
  return {
    url: `${resolveOllamaOrigin(env)}/api/generate`,
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      model,
      prompt,
      stream: false,
      think: false,
      keep_alive: okkinKeepAlive(env),
      format: "json",
      options: {
        num_ctx: okkinNumCtx(env),
        num_predict: okkinNumPredict(env),
        temperature: 0,
      },
    }),
  };
}

export interface InstalledResult {
  up: boolean;
  models: TaggedModel[];
}

export async function laneModels(env: Env = process.env, doFetch: typeof fetch = fetch): Promise<InstalledResult> {
  let origin: string;
  try {
    origin = resolveOllamaOrigin(env);
  } catch {
    return { up: false, models: [] };
  }
  const url = `${origin}/api/tags`;
  if (!isLocalRequest(url)) return { up: false, models: [] };
  try {
    const response = await doFetch(url, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(3_000) });
    if (!response.ok) return { up: false, models: [] };
    const payload = (await response.json()) as { models?: { name?: string; size?: number; details?: { parameter_size?: string } }[] };
    const models = (payload.models ?? [])
      .filter((model) => typeof model.name === "string" && model.name.length > 0)
      .map((model) => ({ name: model.name!, size: model.size, parameter_size: model.details?.parameter_size }));
    return { up: true, models };
  } catch {
    return { up: false, models: [] };
  }
}

/**
 * t2799u: free the GPU the moment a local pass ends. Ollama unloads a model
 * when it is sent keep_alive 0 with no prompt; a failure here is harmless (the
 * short per-batch keep_alive unloads it a few seconds later anyway).
 */
export async function unloadModel(model: string, env: Env = process.env, doFetch: typeof fetch = fetch): Promise<boolean> {
  try {
    const url = `${resolveOllamaOrigin(env)}/api/generate`;
    if (!model || !isLocalRequest(url)) return false;
    const response = await doFetch(url, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ model, prompt: "", keep_alive: 0, stream: false }),
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export type LaneBatchResult =
  | { ok: true; decisions: Map<string, LaneDecision>; tookMs: number }
  | { ok: false; failure: LaneFailure };

/** One batched sort. Never throws: a dead model is `ok: false` (rows wait). */
export async function laneBatch(
  rows: LaneRow[],
  model: string,
  env: Env = process.env,
  doFetch: typeof fetch = fetch,
  timeoutMs = geoBatchTimeoutMs(rows.length, env),
): Promise<LaneBatchResult> {
  if (rows.length === 0) return { ok: true, decisions: new Map(), tookMs: 1 };
  const started = Date.now();
  let request: ReturnType<typeof laneRequest>;
  try {
    request = laneRequest(model, lanePrompt(rows), env);
  } catch {
    return { ok: false, failure: { kind: "unreachable", detail: "OLLAMA_HOST is not this machine" } };
  }
  if (!isLocalRequest(request.url)) return { ok: false, failure: { kind: "unreachable", detail: "OLLAMA_HOST is not this machine" } };
  try {
    const response = await doFetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: request.body,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { ok: false, failure: { kind: "overloaded", detail: `Ollama HTTP ${response.status}` } };
    const payload = (await response.json()) as { response?: unknown };
    const text = typeof payload.response === "string" ? payload.response : "";
    const decisions = parseLaneReply(text, rows);
    if (decisions.size === 0) return { ok: false, failure: { kind: "bad-reply", detail: `model ${model}` } };
    return { ok: true, decisions, tookMs: Math.max(1, Date.now() - started) };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    return { ok: false, failure: { kind: timedOut ? "timeout" : "unreachable" } };
  }
}

export interface LaneRun {
  ok: boolean;
  model: string | null;
  /** Why the lane stopped, when it did. */
  failure: LaneFailure | null;
  ran: number;
  decisions: Map<string, LaneDecision>;
  /** Ids in batches that failed: they wait for the next pass (never dropped). */
  failed: string[];
  /** Batches that answered nothing (each one held the rows behind it too). */
  failedBatches: number;
  calls: number;
  tookMs: number;
}

/**
 * Sorts `rows` in short batches with a cool-down between batches. The first
 * failed batch stops the run: later rows wait too (the lane is unhealthy, not
 * the rows). Rows a failed batch covered are listed in `failed`.
 */
export async function runLaneBatches(
  rows: LaneRow[],
  options: { env?: Env; doFetch?: typeof fetch; sleep?: Sleeper; model: string; now?: () => number; deadlineMs?: number } = { model: "" },
): Promise<LaneRun> {
  const env = options.env ?? process.env;
  const doFetch = options.doFetch ?? fetch;
  const sleep: Sleeper = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const size = okkinLaneBatchSize(env);
  const cooldown = okkinLaneCooldownMs(env);
  const started = now();
  const decisions = new Map<string, LaneDecision>();
  const failed: string[] = [];
  let failedBatches = 0;
  let calls = 0;
  if (!options.model) {
    return { ok: false, model: null, failure: { kind: "no-model" }, ran: 0, decisions, failed: rows.map((row) => row.id), failedBatches, calls, tookMs: 1 };
  }
  for (let offset = 0; offset < rows.length; offset += size) {
    if (options.deadlineMs !== undefined && now() >= options.deadlineMs) {
      for (const row of rows.slice(offset)) failed.push(row.id);
      break;
    }
    if (offset > 0 && cooldown > 0) await sleep(cooldown);
    const batch = rows.slice(offset, offset + size);
    calls += 1;
    const result = await laneBatch(batch, options.model, env, doFetch);
    if (!result.ok) {
      failed.push(...rows.slice(offset).map((row) => row.id));
      failedBatches += 1;
      return { ok: false, model: options.model, failure: result.failure, ran: decisions.size, decisions, failed, failedBatches, calls, tookMs: Math.max(1, now() - started) };
    }
    for (const [id, decision] of result.decisions) decisions.set(id, decision);
  }
  return { ok: failed.length === 0, model: options.model, failure: null, ran: decisions.size, decisions, failed, failedBatches, calls, tookMs: Math.max(1, now() - started) };
}
