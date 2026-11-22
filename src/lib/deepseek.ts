/**
 * t2411 DeepSeek lane: the bulk classifier sends 9 in 10 headlines here
 * through crew-lite, the local OpenAI-compatible proxy on 127.0.0.1:4317.
 * crew-lite adds the credential itself, so this module never reads, holds or
 * sends a key: requests carry JSON content-type only.
 *
 * Anything that is not a parsed triage -- HTTP error, timeout, refusal prose,
 * a crew-lite blocked/cap error, an unparsable reply -- is a *lane failure* and
 * the caller re-routes that same item to Okkin. Nothing is dropped here.
 */
import { parseTriage, type Triage } from "@/lib/okkin";

export const DEEPSEEK_BASE_URL = "http://127.0.0.1:4317/v1";
export const DEEPSEEK_MODEL = "deepseek-ai/DeepSeek-V4.1-Flash-1017";
/**
 * geo-p95: the classify pass fans DeepSeek calls out 8 at a time by default so
 * a backlog drains inside the 5 min freshness goal. CREW_CONCURRENCY clamps it
 * to 1..MAX (a busy crew-lite can be dialled back without a code change).
 */
export const DEEPSEEK_CONCURRENCY = 8;
export const DEEPSEEK_CONCURRENCY_MAX = 16;
export const DEEPSEEK_TIMEOUT_MS = 45_000;

/** The lane's parallelism for this process: env CREW_CONCURRENCY clamped, default 8. */
export function deepseekConcurrency(env: Env = process.env): number {
  const raw = Number((env.CREW_CONCURRENCY ?? "").trim());
  if (!Number.isFinite(raw) || raw < 1) return DEEPSEEK_CONCURRENCY;
  return Math.min(DEEPSEEK_CONCURRENCY_MAX, Math.floor(raw));
}

type Env = Record<string, string | undefined>;

export function deepseekOrigin(env: Env = process.env): string {
  const raw = (env.CREW_BASE_URL ?? "").trim() || DEEPSEEK_BASE_URL;
  const url = new URL(raw.endsWith("/") ? raw.slice(0, -1) : raw);
  // Loopback only: this lane is the local crew-lite, never a public endpoint.
  const host = url.hostname;
  if (url.protocol !== "http:" || !(host === "127.0.0.1" || host === "localhost" || host === "::1")) {
    throw new Error("DeepSeek lane only talks to crew-lite on 127.0.0.1");
  }
  // Keep the /v1 path prefix: crew-lite serves the OpenAI routes under it.
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${path.startsWith("/v1") ? path : "/v1"}`;
}

export function deepseekModel(env: Env = process.env): string {
  return (env.CREW_MODEL ?? "").trim() || DEEPSEEK_MODEL;
}

export function chatRequest(prompt: string, env: Env = process.env): { url: string; headers: Record<string, string>; body: string } {
  const origin = deepseekOrigin(env);
  return {
    url: `${origin}/chat/completions`,
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      model: deepseekModel(env),
      messages: [{ role: "user", content: prompt }],
      temperature: 0,
      max_tokens: 250,
      response_format: { type: "json_object" },
    }),
  };
}

export interface DeepSeekUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export type DeepSeekCall =
  | { ok: true; triage: Triage; usage: DeepSeekUsage }
  | { ok: false; error: string };

/** Phrases a safety filter or crew-lite itself uses when it will not serve. */
const REFUSAL = /(?:i can(?:'|no)t (?:help|assist|comply|do that)|i'm (?:sorry|unable)|i am (?:sorry|unable)|as an ai|blocked|cap exceeded|rate limit|quota|content policy|safety)/i;

function usageOf(payload: unknown): DeepSeekUsage {
  const usage = (payload as { usage?: Record<string, unknown> } | null)?.usage ?? {};
  const promptTokens = Number(usage.prompt_tokens ?? 0) || 0;
  const completionTokens = Number(usage.completion_tokens ?? 0) || 0;
  const totalTokens = Number(usage.total_tokens ?? promptTokens + completionTokens) || 0;
  const estimatedCostUsd = Number(usage.estimated_cost ?? 0) || 0;
  return { promptTokens, completionTokens, totalTokens, estimatedCostUsd };
}

/** One headline through DeepSeek. Never throws; every failure is a fallback signal. */
export async function deepseekClassify(
  title: string,
  outlet: string,
  prompt: string,
  env: Env = process.env,
  doFetch: typeof fetch = fetch,
): Promise<DeepSeekCall> {
  let request: ReturnType<typeof chatRequest>;
  try {
    request = chatRequest(prompt, env);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "bad crew-lite host" };
  }
  let response: Response;
  try {
    response = await doFetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: request.body,
      redirect: "error",
      signal: AbortSignal.timeout(DEEPSEEK_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    return { ok: false, error: timedOut ? "timeout" : "crew-lite unreachable at 127.0.0.1:4317" };
  }
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const detail = (payload as { error?: { message?: string } | string } | null)?.error;
    const message = typeof detail === "string" ? detail : detail?.message ?? "";
    return { ok: false, error: `crew-lite ${response.status}${message ? ` ${message.slice(0, 80)}` : ""}` };
  }
  const choice = (payload as { choices?: { finish_reason?: string; message?: { content?: unknown } }[] } | null)?.choices?.[0];
  const content = typeof choice?.message?.content === "string" ? choice.message.content : "";
  if (choice?.finish_reason === "content_filter" || (content && REFUSAL.test(content) && !content.trimStart().startsWith("{"))) {
    return { ok: false, error: "deepseek refused" };
  }
  const triage = content ? parseTriage(content) : null;
  if (!triage) return { ok: false, error: "unparsable reply" };
  // A verdict on nothing is a refusal in disguise ("no content was provided").
  if (!triage.summary && /no content|not provided|placeholder/i.test(content)) {
    return { ok: false, error: "deepseek empty verdict" };
  }
  return { ok: true, triage, usage: usageOf(payload) };
}
