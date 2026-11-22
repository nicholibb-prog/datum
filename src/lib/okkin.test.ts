import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { OKKIN_BULK_MODEL, healthRequest, resolveOllamaOrigin, summarizeLocal, summarizeRequest } from "@/lib/okkin";

describe("Okkin local Ollama", () => {
  it("talks only to a local Ollama and sends no key", () => {
    expect(resolveOllamaOrigin({})).toBe("http://127.0.0.1:11434");
    expect(resolveOllamaOrigin({ OLLAMA_HOST: "127.0.0.1:11434" })).toBe("http://127.0.0.1:11434");
    // t2397: other loopback spellings of the same machine are the same box.
    expect(resolveOllamaOrigin({ OLLAMA_HOST: "localhost:11434" })).toBe("http://localhost:11434");
    expect(resolveOllamaOrigin({ OLLAMA_HOST: "host.docker.internal:11434" })).toBe("http://host.docker.internal:11434");
    expect(() => resolveOllamaOrigin({ OLLAMA_HOST: "0.0.0.0:11434" })).toThrow(/local/);
    expect(() => resolveOllamaOrigin({ OLLAMA_HOST: "https://127.0.0.1:11434" })).toThrow(/http/);
    expect(() => resolveOllamaOrigin({ OLLAMA_HOST: "http://10.1.1.1:11434" })).toThrow(/local/);

    const health = healthRequest({});
    expect(new URL(health.url).hostname).toBe("127.0.0.1");
    expect(health.url).toBe("http://127.0.0.1:11434/api/version");
    expect(health.headers.authorization).toBeUndefined();
    expect(JSON.stringify(health.headers).toLowerCase()).not.toContain("api-key");

    const summary = summarizeRequest("a headline", {});
    expect(new URL(summary.url).hostname).toBe("127.0.0.1");
    const body = JSON.parse(summary.body) as Record<string, unknown>;
    expect(body.prompt).toBe("a headline");
    expect(body.model).toBe(OKKIN_BULK_MODEL);
    expect(body.think).toBe(false);
    expect(body.keep_alive).toBe("1m");
    expect(Object.keys(body).sort()).toEqual(["keep_alive", "model", "prompt", "stream", "think"]);
    expect(summary.headers.authorization).toBeUndefined();

    const overridden = JSON.parse(summarizeRequest("x", { OLLAMA_MODEL: "other:1b" }).body) as Record<string, unknown>;
    expect(overridden.model).toBe("other:1b");
  });

  it("returns a 503-shaped error naming the model when Ollama says 404 (mocked fetch)", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ error: "model not found" }), { status: 404 });
    }) as unknown as typeof fetch;

    const result = await summarizeLocal("a headline", {}, fakeFetch);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error).toContain(OKKIN_BULK_MODEL);
    expect(result.error).toMatch(/404|no model/);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://127.0.0.1:11434/api/generate");
  });

  it("returns the summary text on a mocked 200", async () => {
    let seen: Record<string, unknown> = {};
    const fakeFetch = (async (_url: string, init?: RequestInit) => {
      seen = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ response: "  Two sentences.  " }), { status: 200 });
    }) as unknown as typeof fetch;

    const result = await summarizeLocal("a headline", {}, fakeFetch);
    expect(result).toEqual({ ok: true, text: "Two sentences." });
    expect(seen.keep_alive).toBe("1m");
    expect(seen.think).toBe(false);
  });

  it("documents start, stop, and health against loopback with no keys", () => {
    const text = readFileSync(new URL("../../OKKIN-RUNBOOK.md", import.meta.url), "utf8");
    expect(text).toContain("127.0.0.1");
    expect(text.toLowerCase()).toContain("start");
    expect(text.toLowerCase()).toContain("stop");
    expect(text.toLowerCase()).toContain("health");
    expect(text.toLowerCase()).toMatch(/no api keys/);
    expect(text).not.toMatch(/sk-[A-Za-z0-9]/);
    expect(text).not.toMatch(/api[_-]?key\s*[:=]\s*\S+/i);
    expect(text).not.toMatch(/Bearer\s+[A-Za-z0-9]/);
    expect(text).toMatch(/127\.0\.0\.1:11434/);
  });
});
