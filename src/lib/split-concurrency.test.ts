/**
 * t2560: the split pass has no DeepSeek lane any more -- this file used to
 * prove that lane's bounded parallelism. What still matters is unchanged:
 * a row the pass cannot settle is queued for a retry, never dropped, and a
 * pass past its deadline starts no call and leaves every row queued.
 */
import { afterEach, describe, expect, it } from "vitest";

import { splitBag } from "@/lib/split-calls";
import { splitClassifyPass, type SplitItem } from "@/lib/split";

const OK = JSON.stringify({ geo: "yes", category: "government", countries: ["GBR"], summary: "s" });

function reset(): void {
  const store = splitBag();
  store.calls = [];
  store.callsById.clear();
  store.queue.clear();
}

afterEach(() => reset());

/** Boring headlines: the pre-check would have sent all of them to DeepSeek. */
function items(count: number): SplitItem[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `c${String(index).padStart(3, "0")}`,
    title: `Parliament approves budget bill number ${index}`,
    outlet: "Wire",
  }));
}

/** A fake Okkin: counts calls, never more than one in flight, records every id. */
function trackingFetch() {
  const state = { inFlight: 0, peak: 0, calls: 0, asked: [] as string[] };
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    if (href.endsWith("/api/tags")) return new Response(JSON.stringify({ models: [{ name: "okkin-gpu:latest" }] }), { status: 200 });
    state.calls += 1;
    state.inFlight += 1;
    state.peak = Math.max(state.peak, state.inFlight);
    await new Promise((resolve) => setTimeout(resolve, 2));
    state.inFlight -= 1;
    const body = JSON.parse(String(init?.body ?? "{}")) as { prompt?: unknown };
    const headline = String(body.prompt ?? "").split("\n").find((line) => line.startsWith("Headline: ")) ?? "";
    state.asked.push(headline.replace("Headline: ", "").trim());
    return new Response(JSON.stringify({ response: OK }), { status: 200 });
  }) as unknown as typeof fetch;
  return { state, fetchImpl };
}

const LIVE = { OLLAMA_HOST: "127.0.0.1:11434", OKKIN_BATCH_SIZE: "50", OKKIN_COOLDOWN_MS: "0" };
// Okkin unreachable (port 9): every row is queued, nothing is dropped.
const PAUSED = { OLLAMA_HOST: "127.0.0.1:9" };

describe("split pass settles through Okkin only, never drops (t2560)", () => {
  it("classifies every item through Okkin and sends no DeepSeek call", async () => {
    reset();
    const { state, fetchImpl } = trackingFetch();
    const dsCalls = { n: 0 };
    const dsFetch = (async () => {
      dsCalls.n += 1;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const result = await splitClassifyPass(items(40), { env: LIVE, dsFetch, doFetch: fetchImpl });
    expect(result.deepseek).toBe(0);
    expect(dsCalls.n).toBe(0);
    expect(state.peak).toBe(1);
    expect(result.okkin).toBe(40);
    expect(result.fallback).toBe(0);
    expect(result.queued).toBe(0);
    expect(splitBag().queue.size).toBe(0);
  });

  it("Okkin down queues every row, never drops one", async () => {
    reset();
    const { fetchImpl } = trackingFetch();
    const result = await splitClassifyPass(items(20), { env: PAUSED, doFetch: fetchImpl });
    expect(result.deepseek).toBe(0);
    expect(result.okkin).toBe(0);
    expect(result.queued).toBe(20);
    expect(result.verdicts).toHaveLength(0);
    // Nothing was silently dropped: every row is on the queue for a retry.
    expect(splitBag().queue.size).toBe(20);
  });
});
