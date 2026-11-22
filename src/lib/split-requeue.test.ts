import { describe, expect, it } from "vitest";

import { splitClassifyPass } from "@/lib/split";
import { wrapFetch } from "@/lib/geo6-fetch";
import { splitBag } from "@/lib/split-calls";
import { recordCall, requeuePaused, splitWindow } from "@/lib/split-store";

const GOOD = JSON.stringify({ geo: "yes", category: "conflict", countries: ["UKR"], summary: "s" });
const CLOUD = "Parliament approves the 2027 budget";
const PRIVATE = "Minister reached at +1 555 010 9999 after the leak";
const PAUSED = { OLLAMA_HOST: "127.0.0.1:9" };
const LIVE = { OLLAMA_HOST: "127.0.0.1:11434" };

const dsOk = wrapFetch(async () => new Response(JSON.stringify({ choices: [{ message: { content: GOOD } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 }));
const okkinUp = (async (url: string | URL) => {
  const href = String(url);
  if (href.endsWith("/api/tags")) return new Response(JSON.stringify({ models: [{ name: "okkin-gpu:latest" }] }), { status: 200 });
  return new Response(JSON.stringify({ response: GOOD }), { status: 200 });
}) as unknown as typeof fetch;

describe("requeue and no drops", () => {
  it("re-queues items marked tried during a pause (since 10:27 AM MT)", () => {
    const store = splitBag();
    store.calls = [];
    store.callsById.clear();
    store.queue.clear();
    const pausedSince = Date.parse("2026-11-15T17:27:00Z").valueOf();
    recordCall(store, { id: "old", classifiedBy: "deepseek", reason: null, at: pausedSince - 60_000 });
    recordCall(store, { id: "during", classifiedBy: "deepseek", reason: null, at: pausedSince + 60_000 });
    recordCall(store, { id: "paused-item", classifiedBy: "okkin", reason: "private", at: pausedSince + 120_000 });
    const requeued = requeuePaused(store, pausedSince, [
      { id: "paused-item", title: PRIVATE, outlet: "Wire", reason: "private" },
    ]);
    expect(requeued).toBe(1);
    expect(store.queue.has("paused-item")).toBe(true);
    expect(store.callsById.has("paused-item")).toBe(false);
    expect(store.calls.some((call) => call.id === "paused-item")).toBe(false);
    // Calls from before the pause are left alone.
    expect(store.callsById.get("old")).toBeDefined();
  });

  it("drains the queue on the next pass once Okkin answers, with no item lost", async () => {
    const store = splitBag();
    store.calls = [];
    store.callsById.clear();
    store.queue.clear();
    const items = [
      { id: "p1", title: PRIVATE, outlet: "Wire" },
      { id: "c1", title: CLOUD, outlet: "Wire" },
    ];
    const first = await splitClassifyPass(items, { env: PAUSED, doFetch: okkinUp, dsFetch: dsOk, sleep: async () => undefined });
    // t2560: no DeepSeek lane -- with Okkin down both rows wait.
    expect(first.deepseek).toBe(0);
    expect(first.queued).toBe(2);
    expect(store.queue.size).toBe(2);
    expect(store.queue.has("p1")).toBe(true);
    const second = await splitClassifyPass(items, { env: LIVE, doFetch: okkinUp, dsFetch: dsOk, sleep: async () => undefined });
    expect(second.queued).toBe(0);
    expect(second.classified).toBe(2);
    const answered = new Set([...second.verdicts.map((verdict) => verdict.id)]);
    for (const item of items) expect(answered.has(item.id)).toBe(true);
    const window = splitWindow(store, Date.now());
    expect(window.queued).toBe(0);
    expect(window.last1h.total).toBe(2);
    expect(window.last1h.okkin).toBe(2);
    expect(window.last24h.okkin).toBe(2);
    // t2560: the pass books no DeepSeek call; the window only holds Okkin rows.
    expect(window.last24h.deepseek).toBe(0);
    expect(window.last24h.ratio).toEqual({ deepseek: 0, okkin: 100 });
    expect(window.queueByReason).toEqual({ private: 0, controversial: 0, "ds-fallback": 0 });
  });

  it("reports 1h and 24h split counts and queue depth", () => {
    const store = splitBag();
    store.calls = [];
    store.callsById.clear();
    store.queue.clear();
    const now = Date.now();
    recordCall(store, { id: "a", classifiedBy: "deepseek", reason: null, at: now - 10 * 60_000, promptTokens: 100, completionTokens: 20, estimatedCostUsd: 0.0001 });
    recordCall(store, { id: "b", classifiedBy: "okkin", reason: "private", at: now - 30 * 60_000 });
    recordCall(store, { id: "c", classifiedBy: "okkin", reason: "controversial", at: now - 45 * 60_000 });
    recordCall(store, { id: "d", classifiedBy: "okkin", reason: "ds-fallback", at: now - 20 * 3_600_000 });
    recordCall(store, { id: "e", classifiedBy: "okkin", reason: "private", at: now - 30 * 60_000 });
    const window = splitWindow(store, now);
    expect(window.last1h).toMatchObject({ total: 4, deepseek: 1, okkin: 3, private: 2, controversial: 1 });
    expect(window.last24h).toMatchObject({ total: 5, deepseek: 1, okkin: 4, private: 2, controversial: 1, fallback: 1 });
    expect(window.last24h.ratio).toEqual({ deepseek: 20, okkin: 80 });
    expect(window.estimatedCost24h).toBeGreaterThan(0);
  });
});
