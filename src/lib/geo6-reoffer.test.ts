/**
 * geo6 re-offer witness. The journal counts offers; this test proves the same
 * *row* is not offered again: a stub Okkin lane records every id it is asked
 * about, across many passes over the same desk, and each row appears once. A
 * second test proves a row cut by the deadline is asked later, not lost and
 * not marked asked.
 *
 * t2560: the stub used to be the DeepSeek lane. That lane is gone from the
 * split pass (Okkin only now), so the witness follows the Okkin calls instead.
 */
import { afterEach, describe, expect, it } from "vitest";

import { startOkkinPass } from "@/lib/cache";
import { splitBag } from "@/lib/split-calls";
import { splitClassifyPass } from "@/lib/split";
import { TriageLedger, triageBackoffMs } from "@/lib/triage-ledger";

type Bag = { timer?: ReturnType<typeof setInterval> };


function reset(): void {
  const bag = (globalThis as { __datum?: Bag }).__datum;
  if (bag?.timer) clearInterval(bag.timer);
  delete (globalThis as { __datum?: unknown }).__datum;
  const store = splitBag();
  store.calls = [];
  store.callsById.clear();
  store.queue.clear();
}

afterEach(reset);

function row(id: string): { id: string; title: string; outlet: string } {
  return { id, title: `Parliament approves budget ${id}`, outlet: "Wire" };
}

const ANSWER = JSON.stringify({ geo: "yes", category: "politics", summary: "s", countries: ["UKR"] });

/** Okkin (ollama /api/generate) fake: full models list, one answer per call.
 *  One headline per call, so the row id is read from the `Headline:` line. */
function okkin(ids: string[], tick?: () => void): typeof fetch {
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    if (href.endsWith("/api/tags")) {
      return new Response(JSON.stringify({ models: [{ name: "okkin-gpu:latest" }] }), { status: 200 });
    }
    const body = JSON.parse(String(init?.body ?? "{}")) as { prompt?: unknown };
    const headline = String(body.prompt ?? "").split("\n").find((line) => line.startsWith("Headline: ")) ?? "";
    const id = headline.replace("Headline: ", "").trim().split(" ").pop();
    if (tick) tick();
    if (id) ids.push(id);
    return new Response(JSON.stringify({ response: ANSWER }), { status: 200 });
  }) as unknown as typeof fetch;
}

describe("geo6 re-offer witness", () => {
  it("asks each desk row at most once over six passes (one pass sees 4000 rows)", async () => {
    const triage = new TriageLedger(null);
    (globalThis as { __datum?: Bag }).__datum = { triage } as Bag;
    const items = Array.from({ length: 4_000 }, (_, i) => row(`w${i}`));
    const asked = new Map<string, number>();
    const ids: string[] = [];
    const doFetch = okkin(ids);
    // t2560: Okkin throttles (batch 8, 20 s cool-down between batches). A wide
    // batch and no cooldown keep this a test of re-offers, not of throttling.
    const env = { OLLAMA_HOST: "127.0.0.1:11434", OKKIN_BATCH_SIZE: "2000", OKKIN_COOLDOWN_MS: "0" };
    for (let pass = 0; pass < 6; pass += 1) {
      ids.length = 0;
      await startOkkinPass(items, (batch) => splitClassifyPass(batch, { env, doFetch, ledger: triage }));
      for (const id of ids) asked.set(id, (asked.get(id) ?? 0) + 1);
    }
    expect(asked.size).toBe(4_000);
    const repeated = [...asked.entries()].filter(([, n]) => n > 1);
    expect(repeated).toEqual([]);
  });

  it("a row cut by the deadline is not booked as asked and comes back after backoff", async () => {
    const triage = new TriageLedger(null);
    let clock = 1_000_000;
    const asked: string[] = [];
    const doFetch = okkin(asked, () => {
      clock += 1;
    });
    const items = [row("w0"), row("w1"), row("w2")];
    const opts = { env: { OLLAMA_HOST: "127.0.0.1:11434", OKKIN_BATCH_SIZE: "1", OKKIN_COOLDOWN_MS: "0" }, doFetch, ledger: triage, now: () => clock, sleep: async () => undefined };
    // The deadline lands after the first call: the other two stay queued.
    await splitClassifyPass(items, { ...opts, deadlineMs: 1_000_001 });
    expect(asked).toEqual(["w0"]);
    expect(triage.isDone("w0")).toBe(true);
    expect(triage.holdOff("w1", clock)).toBe(true);
    // After the capped backoff the cut rows are due again.
    expect(triage.holdOff("w1", clock + triageBackoffMs(1) + 1)).toBe(false);
    expect(triage.get("w2")?.tries).toBe(1);
    expect(asked).not.toContain("w2");
  });
});
