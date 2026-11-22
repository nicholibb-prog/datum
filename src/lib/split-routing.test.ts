import { describe, expect, it } from "vitest";

import { DEEPSEEK_CONCURRENCY, DEEPSEEK_CONCURRENCY_MAX, DEEPSEEK_MODEL, chatRequest, deepseekClassify, deepseekConcurrency } from "@/lib/deepseek";
import { routeIntent } from "@/lib/route-intent";

const OK = JSON.stringify({ geo: "yes", category: "conflict", countries: ["UKR"], summary: "Strike reported." });

function dsFetch(handler: () => Response | Promise<Response>): typeof fetch {
  return (async () => handler()) as unknown as typeof fetch;
}

describe("split routing: local pre-check", () => {
  it("sends private items to Okkin", () => {
    const cases = [
      "Minister called on +1 555 010 9999 after the leak",
      "Records sent to press.office@ministry.gov afterthe hearing",
      "Aide filed from 17 Downing Street before the vote",
      "Spokesman and his wife left the country, contact line open",
    ];
    for (const title of cases) {
      const intent = routeIntent(title, "Wire");
      expect(intent, title).toEqual({ model: "okkin", reason: "private" });
    }
  });

  it("sends controversial items to Okkin", () => {
    const cases = [
      "Border guards killed in ambush near the river",
      "Terror cell arrested after suicide bomb plot",
      "Suicide rate among veterans rises sharply",
      "Cartel cocaine route shut by police",
      "Racist slur used at the rally",
    ];
    for (const title of cases) {
      expect(routeIntent(title, "Wire").model, title).toBe("okkin");
      expect(routeIntent(title, "Wire").reason, title).toBe("controversial");
    }
  });

  it("sends everything else to DeepSeek", () => {
    for (const title of ["Parliament approves the 2027 budget", "Border talks resume in Geneva", "Census shows 3 million residents"]) {
      expect(routeIntent(title, "Wire")).toEqual({ model: "deepseek", reason: null });
    }
  });
});

describe("DeepSeek lane", () => {
  it("uses the local crew-lite, the pinned model and JSON only", () => {
    expect(DEEPSEEK_MODEL).toBe("deepseek-ai/DeepSeek-V4.1-Flash-1017");
    expect(DEEPSEEK_CONCURRENCY).toBeGreaterThanOrEqual(2);
    expect(DEEPSEEK_CONCURRENCY).toBeLessThanOrEqual(16);
    // geo-p95: the pass fans out 8 DeepSeek calls by default.
    expect(DEEPSEEK_CONCURRENCY).toBe(8);
    expect(deepseekConcurrency({})).toBe(8);
    expect(deepseekConcurrency({ CREW_CONCURRENCY: "4" })).toBe(4);
    expect(deepseekConcurrency({ CREW_CONCURRENCY: "0" })).toBe(8);
    expect(deepseekConcurrency({ CREW_CONCURRENCY: "999" })).toBe(DEEPSEEK_CONCURRENCY_MAX);
    const request = chatRequest("prompt", {});
    expect(request.url).toBe("http://127.0.0.1:4317/v1/chat/completions");
    expect(request.headers["content-type"]).toBe("application/json");
    expect(request.headers.authorization).toBeUndefined();
    const body = JSON.parse(request.body) as Record<string, unknown>;
    expect(body.model).toBe(DEEPSEEK_MODEL);
    expect(body.response_format).toEqual({ type: "json_object" });
  });

  it("never talks to a public host", () => {
    expect(() => chatRequest("p", { CREW_BASE_URL: "https://api.example.com/v1" })).toThrow(/127.0.0.1/);
  });

  it("parses a JSON verdict", async () => {
    const call = await deepseekClassify("t", "o", "p", {}, dsFetch(() => new Response(JSON.stringify({ choices: [{ message: { content: OK } }], usage: { prompt_tokens: 9, completion_tokens: 5 } }), { status: 200 })));
    expect(call.ok).toBe(true);
    if (!call.ok) throw new Error("expected ok");
    expect(call.triage.summary).toBe("Strike reported.");
    expect(call.usage.totalTokens).toBe(14);
  });

  it("turns a refusal, an HTTP error, a timeout and a proxy block into a fallback signal", async () => {
    const refusal = await deepseekClassify("t", "o", "p", {}, dsFetch(() => new Response(JSON.stringify({ choices: [{ message: { content: "I can't help with that." } }] }), { status: 200 })));
    expect(refusal).toEqual({ ok: false, error: "deepseek refused" });
    const error = await deepseekClassify("t", "o", "p", {}, dsFetch(() => new Response(JSON.stringify({ error: { message: "upstream down" } }), { status: 502 })));
    expect(error.ok).toBe(false);
    const timeout = await deepseekClassify("t", "o", "p", {}, dsFetch(() => { const err = new Error("timed out"); err.name = "TimeoutError"; throw err; }));
    expect(timeout).toEqual({ ok: false, error: "timeout" });
    const blocked = (async () => {
      throw new Error("connection refused");
    }) as unknown as typeof fetch;
    const proxy = await deepseekClassify("t", "o", "p", {}, blocked);
    expect(proxy).toEqual({ ok: false, error: "crew-lite unreachable at 127.0.0.1:4317" });
  });
});
