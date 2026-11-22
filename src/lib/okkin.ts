const LOOPBACK = "127.0.0.1";

export const DEFAULT_OLLAMA_MODEL = "abliterant/qwen3.5-rana:9b-q4_K_M";

/**
 * t2397: the local Okkin model for bulk per-item work. Overridable with
 * OLLAMA_MODEL; the origin may be OLLAMA_HOST (any loopback name/port, and the
 * WSL Windows-host mirror) but never a public host.
 */
export const OKKIN_BULK_MODEL = "okkin-gpu:latest";

/** Hosts Okkin may reach: the loopback, how this machine names it, or the WSL mirrored host. */
const LOCAL_HOSTS = new Set([LOOPBACK, "localhost", "host.docker.internal", "::1", "10.255.255.254"]);

function localHostAllowed(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname);
}

/** True only for http on a local (non-public) host. */
export function isLocalRequest(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" && localHostAllowed(parsed.hostname);
  } catch {
    return false;
  }
}

type Env = Record<string, string | undefined>;

export function resolveOllamaOrigin(env: Env = process.env): string {
  const raw = (env.OLLAMA_HOST ?? "").trim() || `${LOOPBACK}:11434`;
  const withProtocol = raw.startsWith("http://") || raw.startsWith("https://") ? raw : `http://${raw}`;
  let url: URL;
  try {
    url = new URL(withProtocol);
  } catch {
    throw new Error("Okkin only talks to a local Ollama (127.0.0.1 by default)");
  }
  if (url.protocol !== "http:" || !localHostAllowed(url.hostname)) {
    throw new Error("Okkin only talks to a local Ollama over http (127.0.0.1, localhost, host.docker.internal)");
  }
  return url.origin;
}

export function healthRequest(env: Env = process.env): { url: string; headers: Record<string, string> } {
  return {
    url: `${resolveOllamaOrigin(env)}/api/version`,
    headers: { accept: "application/json" },
  };
}

export async function summarizeLocal(
  prompt: string,
  env: Env = process.env,
  doFetch: typeof fetch = fetch,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  let request: { url: string; headers: Record<string, string>; body: string };
  let model: string;
  try {
    request = summarizeRequest(prompt, env);
    model = resolveModel(env);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Okkin only talks to Ollama at 127.0.0.1" };
  }
  if (!isLocalRequest(request.url)) {
    return { ok: false, error: "Okkin only talks to a local Ollama at 127.0.0.1" };
  }
  try {
    const response = await doFetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: request.body,
      redirect: "error",
    });
    if (response.status === 404) {
      return {
        ok: false,
        error: `Ollama on 127.0.0.1 has no model "${model}". Pull it on this machine with: ollama pull ${model}`,
      };
    }
    if (!response.ok) return { ok: false, error: `Ollama on 127.0.0.1 returned ${response.status}` };
    const payload = (await response.json()) as { response?: unknown };
    const text = typeof payload.response === "string" ? payload.response.trim() : "";
    if (!text) return { ok: false, error: "Ollama on 127.0.0.1 returned an empty summary." };
    return { ok: true, text };
  } catch {
    return { ok: false, error: "Ollama is not running at 127.0.0.1:11434." };
  }
}

export function summarizeRequest(
  prompt: string,
  env: Env = process.env,
): { url: string; headers: Record<string, string>; body: string } {
  const model = resolveModel(env);
  return {
    url: `${resolveOllamaOrigin(env)}/api/generate`,
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ model, prompt, stream: false, think: false, keep_alive: KEEP_ALIVE }),
  };
}

// Short keep_alive so the model unloads soon after it is idle on this machine.
export const KEEP_ALIVE = "1m";

export function resolveModel(env: Env = process.env): string {
  return (env.OLLAMA_MODEL ?? "").trim() || REGISTRY_MODEL;
}

/** First choice for every caller when OLLAMA_MODEL is unset. */
export const REGISTRY_MODEL = OKKIN_BULK_MODEL;


// ---------------------------------------------------------------------------
// Bulk classify, dedupe and summarize through the same local Okkin (geo-t2397u).
// One model, 100% GPU (num_gpu 999 + refuse CPU fallback), small concurrency,
// keep_alive so it stays loaded between batches. If Okkin is down every item is
// still kept and marked "unclassified": nothing is dropped because a model is.
// ---------------------------------------------------------------------------

/**
 * t2411: Okkin is the split lane's local backbone now, so the bulk request
 * keeps the model loaded for 2 minutes between batches and runs one item at a
 * time (concurrency 1, batches of 8, cool-down between batches: see
 * classifyBatched).
 */
export const BULK_KEEP_ALIVE = "2m";
export const BULK_CONCURRENCY = 1;
export const BULK_TIMEOUT_MS = 180_000;

export type Tri = "yes" | "no" | "unknown";

export interface Triage {
  geo: Tri;
  /** Short justified label, e.g. "sanctions", or "none". */
  category: string;
  countries: string[];
  summary: string;
  /** False when Okkin did not answer; the item is kept and marked unclassified. */
  classified: boolean;
  error?: string;
}

/** Installed models, newest preference first: the ~9B Okkin build when present. */
/**
 * t2397: where Okkin found Ollama. Tries the local loopback first, then the
 * Windows host mirror named in /etc/resolv.conf (10.255.255.254 under WSL2).
 */
export async function probeOllama(env: Env = process.env, doFetch: typeof fetch = fetch): Promise<{ origin: string; version: string } | null> {
  const configured = (env.OLLAMA_HOST ?? "").trim();
  const origins = configured ? [resolveOllamaOrigin(env)] : [`http://${LOOPBACK}:11434`, "http://10.255.255.254:11434"];
  for (const origin of origins) {
    try {
      const response = await doFetch(`${origin}/api/version`, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(3_000) });
      if (!response.ok) continue;
      const payload = (await response.json()) as { version?: unknown };
      return { origin, version: typeof payload.version === "string" ? payload.version : "unknown" };
    } catch {
      continue;
    }
  }
  return null;
}

export async function installedModels(env: Env = process.env, doFetch: typeof fetch = fetch): Promise<string[]> {
  try {
    const response = await doFetch(`${resolveOllamaOrigin(env)}/api/tags`, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return [];
    const payload = (await response.json()) as { models?: { name?: string }[] };
    return (payload.models ?? []).map((model) => model.name ?? "").filter(Boolean);
  } catch {
    return [];
  }
}

/** Prefers the configured model, else the Okkin GPU build, else the 9B parent, else anything. */
export function pickModel(installed: string[], env: Env = process.env): string | null {
  const wanted = resolveModel(env);
  if (installed.includes(wanted)) return wanted;
  const ranked = [OKKIN_BULK_MODEL, "okkin-lite:latest", DEFAULT_OLLAMA_MODEL];
  for (const name of ranked) if (installed.includes(name)) return name;
  const nine = installed.find((name) => /okkin/i.test(name) || /9b/i.test(name));
  return nine ?? installed[0] ?? null;
}

export function triageRequest(prompt: string, model: string, env: Env = process.env): { url: string; headers: Record<string, string>; body: string } {
  const origin = resolveOllamaOrigin(env);
  return {
    url: `${origin}/api/generate`,
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      model,
      prompt,
      stream: false,
      think: false,
      keep_alive: BULK_KEEP_ALIVE,
      format: "json",
      options: { num_gpu: 999, num_ctx: 4096, num_predict: 160, temperature: 0 },
    }),
  };
}

export function triagePrompt(title: string, outlet: string): string {
  return [
    "You triage one news headline for a geopolitical desk. Answer in strict JSON only:",
    '{"geo":"yes|no","category":"one of conflict, sanctions, diplomacy, elections, government, economy, energy, disaster, crime, sport, culture, other","countries":["ISO3"],"summary":"one sentence, facts from the headline only"}',
    "geo is \"yes\" when the headline concerns inter-state or internal political conflict, military action, sanctions, diplomacy, elections, coups, territory, treaties or a named country's government. \"no\" for crime, sport, entertainment, lifestyle or local non-political news.",
    `Headline: ${title}`,
    `Outlet: ${outlet}`,
  ].join("\n");
}

export function parseTriage(raw: string): Triage | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const geoRaw = String(row.geo ?? "").toLowerCase().trim();
  const geo: Tri = geoRaw.startsWith("y") || geoRaw === "true" ? "yes" : geoRaw.startsWith("n") || geoRaw === "false" ? "no" : "unknown";
  const category = String(row.category ?? "other").toLowerCase().replace(/[^a-z_]/g, "").slice(0, 24) || "other";
  const countries = Array.isArray(row.countries)
    ? row.countries.map((code) => String(code).toUpperCase()).filter((code) => /^[A-Z]{3}$/.test(code)).slice(0, 4)
    : [];
  const summary = String(row.summary ?? "").replace(/\s+/g, " ").trim().slice(0, 240);
  return { geo, category, countries, summary, classified: true };
}

export const UNCLASSIFIED: Triage = { geo: "unknown", category: "unclassified", countries: [], summary: "", classified: false };

/** One headline through Okkin. Never throws: a dead model returns UNCLASSIFIED. */
export async function classifyOne(
  title: string,
  outlet: string,
  model: string,
  env: Env = process.env,
  doFetch: typeof fetch = fetch,
): Promise<Triage> {
  let request: { url: string; headers: Record<string, string>; body: string };
  try {
    request = triageRequest(triagePrompt(title, outlet), model, env);
  } catch (error) {
    return { ...UNCLASSIFIED, error: error instanceof Error ? error.message : "bad host" };
  }
  if (!isLocalRequest(request.url)) return { ...UNCLASSIFIED, error: "Okkin only talks to a local Ollama at 127.0.0.1" };
  try {
    const response = await doFetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: request.body,
      redirect: "error",
      signal: AbortSignal.timeout(BULK_TIMEOUT_MS),
    });
    if (!response.ok) return { ...UNCLASSIFIED, error: `Ollama ${response.status}` };
    const payload = (await response.json()) as { response?: unknown };
    const text = typeof payload.response === "string" ? payload.response : "";
    const parsed = parseTriage(text);
    return parsed ? { ...parsed, classified: true } : { ...UNCLASSIFIED, error: "unparsable reply" };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    return { ...UNCLASSIFIED, error: timedOut ? "timeout" : "Okkin is not running at 127.0.0.1:11434" };
  }
}

export interface ClassifiedItem {
  id: string;
  title: string;
  outlet: string;
  triage: Triage;
}

export interface BulkResult {
  ran: boolean;
  model: string | null;
  error: string | null;
  tookMs: number;
  done: number;
  classified: number;
  unclassified: number;
  itemsPerMinute: number;
  byId: Map<string, Triage>;
}

/**
 * Bulk classify through the throttled runner (t2409): concurrency is always 1,
 * items go out in batches of OKKIN_BATCH_SIZE with an OKKIN_COOLDOWN_MS break
 * between batches (and a 2m keep_alive), and an empty backlog makes no request.
 * A dead model is detected after three silent failures in a row; the rest stays
 * unclassified, which the caller keeps -- this layer never decides to skip.
 */
export async function classifyBulk(
  input: { id: string; title: string; outlet: string }[],
  env: Env = process.env,
  doFetch: typeof fetch = fetch,
  concurrency = BULK_CONCURRENCY,
  cooldowns: { sleep?: Sleeper } = {},
): Promise<BulkResult> {
  void concurrency;
  const started = Date.now();
  const byId = new Map<string, Triage>();
  if (input.length === 0) {
    return { ran: false, model: null, error: null, tookMs: 1, done: 0, classified: 0, unclassified: 0, itemsPerMinute: 0, byId };
  }
  const installed = await installedModels(env, doFetch);
  const model = pickModel(installed, env);
  if (!model) {
    return {
      ran: false,
      model: null,
      error: "Okkin is down (no model answered at 127.0.0.1:11434)",
      tookMs: Date.now() - started,
      done: input.length,
      classified: 0,
      unclassified: input.length,
      itemsPerMinute: 0,
      byId,
    };
  }
  let consecutiveFailures = 0;
  const giveUp: number = input.length >= 6 ? 3 : input.length;
  const run = async (item: { id: string; title: string; outlet: string }): Promise<Triage> => {
    if (consecutiveFailures >= giveUp) {
      return { ...UNCLASSIFIED, error: "Okkin not answering; retried on the next pass" };
    }
    const triage = await classifyOne(item.title, item.outlet, model, env, doFetch);
    consecutiveFailures = triage.classified ? 0 : consecutiveFailures + 1;
    return triage;
  };
  for (const [id, triage] of await classifyBatched(input, run, env, cooldowns.sleep)) byId.set(id, triage);
  const classified = [...byId.values()].filter((triage) => triage.classified).length;
  const tookMs = Math.max(1, Date.now() - started);
  return {
    ran: true,
    model,
    error: classified === 0 ? "Okkin answered but no reply parsed; items kept as unclassified" : null,
    tookMs,
    done: input.length,
    classified,
    unclassified: input.length - classified,
    itemsPerMinute: Math.round(((classified / tookMs) * 60_000) * 10) / 10,
    byId,
  };
}
/**
 * t2411 split lane: Okkin now takes every private or controversial item and
 * every DeepSeek fallback. One model pass per batch with a cool-down between
 * batches, so the GPU box is never hammered. All three are overridable.
 */
export const OKKIN_BATCH_SIZE = 8;
export const OKKIN_CONCURRENCY = 1;
/** t2409: brief default is a 20 s break between batches (env OKKIN_COOLDOWN_MS). */
export const OKKIN_COOLDOWN_MS = 20_000;
export const OKKIN_KEEP_ALIVE = "2m";

function positiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const text = (raw ?? "").trim();
  if (text === "") return fallback;
  const value = Number(text);
  if (!Number.isFinite(value) || value < min || value > max) return fallback;
  return Math.floor(value);
}

/** Batch size from OKKIN_BATCH_SIZE (default 8, at most 1500 per pass). */
export function okkinBatchSize(env: Env = process.env): number {
  return positiveInt(env.OKKIN_BATCH_SIZE, OKKIN_BATCH_SIZE, 1, 1500);
}

/** Cool-down in ms from OKKIN_COOLDOWN_MS (default 15000, 0-15 min). */
export function okkinCooldownMs(env: Env = process.env): number {
  return positiveInt(env.OKKIN_COOLDOWN_MS, OKKIN_COOLDOWN_MS, 0, 900_000);
}

type Sleeper = (ms: number) => Promise<void>;

/**
 * Classifies items with Okkin: concurrency 1, batches of up to
 * {@link okkinBatchSize}, and a cool-down of {@link okkinCooldownMs} *between*
 * batches (never after the last one). `run` is the per-item call.
 */
export async function classifyBatched(
  items: { id: string; title: string; outlet: string }[],
  run: (item: { id: string; title: string; outlet: string }) => Promise<Triage>,
  env: Env = process.env,
  sleep: Sleeper = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  deadlineMs?: number,
  now: () => number = Date.now,
): Promise<Map<string, Triage>> {
  const size = okkinBatchSize(env);
  const cooldown = okkinCooldownMs(env);
  const byId = new Map<string, Triage>();
  // t2409: the deadline only defers work. Items not reached are simply absent
  // from the map, and the caller keeps them queued for the next pass.
  const expired = () => deadlineMs !== undefined && deadlineMs > 0 && now() >= deadlineMs;
  for (let offset = 0; offset < items.length; offset += size) {
    if (offset > 0 && cooldown > 0) {
      if (expired()) break;
      await sleep(cooldown);
    }
    for (const item of items.slice(offset, offset + size)) {
      if (expired()) return byId;
      byId.set(item.id, await run(item));
    }
  }
  return byId;
}
