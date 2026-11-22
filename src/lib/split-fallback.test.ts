import { beforeEach, describe, expect, it } from "vitest";

import { splitClassifyPass } from "@/lib/split";
import { splitBag } from "@/lib/split-calls";

/* t2560: the split pass routes every row to Okkin. This file used to assert
 * the 90/10 DeepSeek split and the ds-fallback requeue; both are gone, so it
 * now proves the private/controversial reasons survive and nothing is dropped. */

const GOOD = JSON.stringify({ geo: "yes", category: "conflict", countries: ["UKR"], summary: "s" });
const CLOUD = "Parliament approves the 2027 budget";
const PRIVATE = "Minister reached at +1 555 010 9999 after the leak";
const HOT = "Border guards killed in ambush near the river";
const PAUSED = { OLLAMA_HOST: "127.0.0.1:9" };
const LIVE = { OLLAMA_HOST: "127.0.0.1:11434", OKKIN_COOLDOWN_MS: "0" };

const noSleep = async () => undefined;

function fetchFor(options: { ds?: "ok" | "refuse" | "timeout"; okkin?: "ok" | "down" }): { dsFetch: typeof fetch; doFetch: typeof fetch } {
  const dsFetch = (async () => {
    if (options.ds === "timeout") {
      const error = new Error("timed out");
      error.name = "TimeoutError";
      throw error;
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: GOOD } }], usage: { prompt_tokens: 10, completion_tokens: 4 } }), { status: 200 });
  }) as unknown as typeof fetch;
  const doFetch = (async (url: string | URL) => {
    const href = String(url);
    if (options.okkin === "down" && href.endsWith("/api/tags")) throw new Error("connection refused");
    if (href.endsWith("/api/tags")) return new Response(JSON.stringify({ models: [{ name: "okkin-gpu:latest" }] }), { status: 200 });
    return new Response(JSON.stringify({ response: GOOD }), { status: 200 });
  }) as unknown as typeof fetch;
  return { dsFetch, doFetch };
}

function freshStore(): void {
  const store = splitBag();
  store.calls = [];
  store.callsById.clear();
  store.queue.clear();
  store.tokens = { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCostUsd: 0, calls: 0 };
}

beforeEach(freshStore);

describe("split pass", () => {
  it("routes every row to Okkin: private/controversial keep their reason, none dropped", async () => {
    const { dsFetch, doFetch } = fetchFor({ ds: "ok", okkin: "ok" });
    const items = [
      { id: "c1", title: CLOUD, outlet: "Wire" },
      { id: "c2", title: "Border talks resume in Geneva", outlet: "Wire" },
      { id: "p1", title: PRIVATE, outlet: "Wire" },
      { id: "h1", title: HOT, outlet: "Wire" },
    ];
    const result = await splitClassifyPass(items, { env: LIVE, doFetch, dsFetch, sleep: noSleep });
    // t2560: no row goes to DeepSeek from this pass.
    expect(result.deepseek).toBe(0);
    expect(result.okkin).toBe(4);
    expect(result.fallback).toBe(0);
    expect(result.queued).toBe(0);
    expect(result.classified + result.queued).toBe(items.length);
    const by = new Map(result.verdicts.map((verdict) => [verdict.id, verdict]));
    expect(by.get("p1")).toMatchObject({ classifiedBy: "okkin", reason: "private" });
    expect(by.get("h1")).toMatchObject({ classifiedBy: "okkin", reason: "controversial" });
    const store = splitBag();
    expect(store.calls).toHaveLength(4);
    expect(store.calls.every((call) => call.classifiedBy === "okkin")).toBe(true);
    expect(store.callsById.get("h1")).toEqual({ id: "h1", classifiedBy: "okkin", reason: "controversial" });
    // geo6: the batched lane records call provenance per row, not token usage.
    expect(store.tokens.calls).toBe(0);
    expect(store.queue.size).toBe(0);
  });

  it("a crew-lite failure (refusal, timeout) never reaches the split pass", async () => {
    const { dsFetch, doFetch } = fetchFor({ ds: "refuse", okkin: "ok" });
    const items = [
      { id: "c1", title: CLOUD, outlet: "Wire" },
      { id: "c2", title: "Border talks resume in Geneva", outlet: "Wire" },
    ];
    const result = await splitClassifyPass(items, { env: LIVE, doFetch, dsFetch, sleep: noSleep });
    // t2560: there is no DeepSeek lane to fail, so no ds-fallback rows either.
    expect(result.deepseek).toBe(0);
    expect(result.fallback).toBe(0);
    expect(result.okkin).toBe(2);
    expect(result.verdicts.every((verdict) => verdict.classifiedBy === "okkin")).toBe(true);
    expect(result.verdicts.some((verdict) => verdict.reason === "ds-fallback")).toBe(false);
    const timeout = fetchFor({ ds: "timeout", okkin: "ok" });
    const second = await splitClassifyPass([{ id: "c3", title: CLOUD, outlet: "Wire" }], { env: LIVE, doFetch: timeout.doFetch, dsFetch: timeout.dsFetch, sleep: noSleep });
    expect(second.verdicts[0]).toMatchObject({ classifiedBy: "okkin" });
  });

  it("keeps items queued (no drop, no rule fallback) while Okkin is paused", async () => {
    const { dsFetch, doFetch } = fetchFor({ ds: "refuse", okkin: "ok" });
    const items = [
      { id: "p1", title: PRIVATE, outlet: "Wire" },
      { id: "h1", title: HOT, outlet: "Wire" },
      { id: "c1", title: CLOUD, outlet: "Wire" },
    ];
    const result = await splitClassifyPass(items, { env: PAUSED, doFetch, dsFetch, sleep: noSleep });
    expect(result.okkin).toBe(0);
    expect(result.queued).toBe(3);
    expect(result.error).toMatch(/paused|unreachable/i);
    const store = splitBag();
    expect(store.queue.size).toBe(3);
    expect(store.calls.every((call) => call.classifiedBy !== "okkin")).toBe(true);
    // Nothing skipped: every item is either answered or queued.
    const answered = new Set(result.verdicts.map((verdict) => verdict.id));
    for (const item of items) expect(answered.has(item.id) || store.queue.has(item.id)).toBe(true);
  });

  it("keeps items queued when Okkin is up but has no model", async () => {
    const { dsFetch, doFetch } = fetchFor({ ds: "ok", okkin: "down" });
    const result = await splitClassifyPass([{ id: "p1", title: PRIVATE, outlet: "Wire" }, { id: "c1", title: CLOUD, outlet: "Wire" }], { env: LIVE, doFetch, dsFetch, sleep: noSleep });
    // t2560: with no Okkin model there is no DeepSeek lane left to cover the
    // rows, so both wait; the queue is the only place they can be.
    expect(result.deepseek).toBe(0);
    expect(result.queued).toBe(2);
    expect(result.error).toMatch(/down|no model/i);
    expect(splitBag().queue.has("p1")).toBe(true);
    expect(splitBag().queue.has("c1")).toBe(true);
  });
});
