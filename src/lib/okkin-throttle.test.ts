import { describe, expect, it } from "vitest";

import { OKKIN_BULK_MODEL, classifyBatched, classifyBulk, triageRequest, type Triage } from "@/lib/okkin";

const GOOD = JSON.stringify({ geo: "yes", category: "conflict", countries: ["UKR"], summary: "s" });

function items(count: number): { id: string; title: string; outlet: string }[] {
  return Array.from({ length: count }, (_, index) => ({ id: `i${index}`, title: "Headline", outlet: "Wire" }));
}

const OK: Triage = { geo: "yes", category: "conflict", countries: ["UKR"], summary: "s", classified: true };

describe("Okkin bulk throttle (t2409)", () => {
  it("uses a short keep_alive so the model unloads while the desk idles", () => {
    const body = JSON.parse(triageRequest("p", OKKIN_BULK_MODEL, {}).body) as Record<string, unknown>;
    expect(body.keep_alive).toBe("2m");
    expect(body.options).toMatchObject({ num_gpu: 999 });
  });

  it("runs one batch of OKKIN_BATCH_SIZE, waits OKKIN_COOLDOWN_MS, then the next batch", async () => {
    const sleeps: number[] = [];
    const okkin = items(10);
    const env = { OKKIN_BATCH_SIZE: "4", OKKIN_COOLDOWN_MS: "20000" };
    const run = async (): Promise<Triage> => OK;
    const byId = await classifyBatched(okkin, run, env, async (ms) => {
      sleeps.push(ms);
    });
    expect(byId.size).toBe(10);
    // 10 items / 4 per batch = 3 batches, so two cool-downs: between batches
    // only, never after the last one.
    expect(sleeps).toEqual([20000, 20000]);
  });

  it("keeps one request in flight (concurrency 1) even when the model is slow", async () => {
    let active = 0;
    let peak = 0;
    const byId = await (async () => {
      const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
      return classifyBatched(
        items(5),
        async () => {
          active += 1;
          peak = Math.max(peak, active);
          await sleep(1);
          active -= 1;
          return OK;
        },
        { OKKIN_BATCH_SIZE: "8", OKKIN_COOLDOWN_MS: "1" },
        sleep,
      );
    })();
    expect(byId.size).toBe(5);
    expect(peak).toBe(1);
  });

  it("makes no request at all when the backlog is empty", async () => {
    let calls = 0;
    const fakeFetch = (async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const result = await classifyBulk([], {}, fakeFetch);
    expect(calls).toBe(0);
    expect(result.ran).toBe(false);
    expect(result.done).toBe(0);
    expect(result.byId.size).toBe(0);
  });

  it("defers items past the deadline instead of classifying them with rules", async () => {
    let clock = 1_000;
    const seen: string[] = [];
    const okkin = items(6);
    const byId = await classifyBatched(
      okkin,
      async (item) => {
        seen.push(item.id);
        clock += 100;
        return OK;
      },
      { OKKIN_BATCH_SIZE: "2", OKKIN_COOLDOWN_MS: "0" },
      async () => {},
      // Deadline passes after the third item: the rest must stay queued.
      1_250,
      () => clock,
    );
    expect(seen).toEqual(["i0", "i1", "i2"]);
    expect(byId.size).toBe(3);
    expect(byId.has("i3")).toBe(false);
    expect(byId.has("i4")).toBe(false);
    expect(byId.has("i5")).toBe(false);
  });

  it("classifies every item through Okkin in batches, none through the rule fallback", async () => {
    const posts: string[] = [];
    const fakeFetch = (async (url: string) => {
      const text = String(url);
      if (text.endsWith("/api/tags")) {
        return new Response(JSON.stringify({ models: [{ name: OKKIN_BULK_MODEL }] }), { status: 200 });
      }
      posts.push(text);
      return new Response(JSON.stringify({ response: GOOD }), { status: 200 });
    }) as unknown as typeof fetch;
    const sleeps: number[] = [];
    const result = await classifyBulk(items(10), {}, fakeFetch, 1, {
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(result.ran).toBe(true);
    expect(result.classified).toBe(10);
    expect(result.unclassified).toBe(0);
    expect(result.done).toBe(10);
    expect(posts).toHaveLength(10);
    // 10 items, default batch of 8: one break between the two batches.
    expect(sleeps).toEqual([20_000]);
  });
});
