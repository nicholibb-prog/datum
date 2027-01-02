const LOOPBACK = "127.0.0.1";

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
