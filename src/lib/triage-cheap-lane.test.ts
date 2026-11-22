/**
 * t2548: the cheap triage lane, end to end. A fake Ollama (tags + generate)
 * and a fake crew-lite (chat completions) answer; every call is logged so
 * "asked once?", "many rows per call?", "did it pause?" are counts.
 */
import { describe, expect, it } from "vitest";

import { BudgetGuard } from "@/lib/triage-budget";
import { estimateSpend } from "@/lib/triage-estimate";
import { runTriageLane } from "@/lib/triage-lane-run";
import { TriageLedger } from "@/lib/triage-ledger";

const ENV = { OKKIN_BATCH_SIZE: "4", OKKIN_COOLDOWN_MS: "5", DEEPSEEK_BATCH_SIZE: "25", OLLAMA_HOST: "127.0.0.1:11434" };
const OK_MEM = { totalKb: 1_000_000, availableKb: 400_000 };

interface Fake {
  okkin: string[][];
  ds: string[][];
  sleeps: number[];
  doFetch: typeof fetch;
}

function net(plan: (id: string) => string, opts: { down?: boolean; dsDown?: boolean } = {}): Fake {
  const okkin: string[][] = [];
  const ds: string[][] = [];
  const sleeps: number[] = [];
  const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/tags")) {
      if (opts.down) return new Response("down", { status: 502 });
      return Response.json({
        models: [
          { name: "okkin:latest", details: { parameter_size: "9.7B" } },
          { name: "okkin-lite:latest", details: { parameter_size: "9.0B" } },
          { name: "qwen3.5:4b", details: { parameter_size: "4.7B" } },
        ],
      });
    }
    if (url.endsWith("/api/generate")) {
      const prompt = (JSON.parse(String(init?.body ?? "{}")) as { prompt: string }).prompt;
      // lanePrompt numbers rows 1..N, so the fake cannot read ids from the
      // prompt; it answers the fixture's rows in batch order instead.
      const width = prompt.split("\n").filter((line) => /^\d+ \| /.test(line)).length;
      const ids = fixtureIds.slice(laneCursor, laneCursor + width);
      laneCursor += width;
      okkin.push(ids);
      const lanes: Record<string, string> = {};
      for (const id of ids) lanes[id] = plan(id);
      return Response.json({ response: JSON.stringify({ lanes }) });
    }
    if (url.includes("/chat/completions")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { messages: { content: string }[] };
      const ids = (body.messages[0]?.content ?? "")
        .split("\n")
        .filter((line) => /^r\d+ \| /.test(line))
        .map((line) => line.split(" | ")[0]!);
      ds.push(ids);
      if (opts.dsDown) return new Response("cap", { status: 429 });
      const rows = ids.map((id) => ({ id, geo: "yes", category: "conflict", countries: [], summary: `ds ${id}` }));
      return Response.json({ choices: [{ message: { content: JSON.stringify({ rows }) } }] });
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { okkin, ds, sleeps, doFetch };
}

let fixtureIds: string[] = [];
let laneCursor = 0;

function rows(count: number) {
  const items = Array.from({ length: count }, (_, index) => ({ id: `r${index + 1}`, title: `story ${index + 1}`, outlet: "Reuters" }));
  fixtureIds = items.map((item) => item.id);
  laneCursor = 0;
  return items;
}

const sleepOf = (sleeps: number[]) => async (ms: number) => {
  sleeps.push(ms);
};

describe("t2548 cheap triage lane", () => {
  it("sorts every new row locally, escalates only what Okkin marks, in batches", async () => {
    const book = new TriageLedger(null);
    const plan = (id: string) => (id === "r1" || id === "r3" ? "escalate" : id === "r4" ? "ambiguous" : "other");
    const f = net(plan);
    const run = await runTriageLane(rows(9), { env: ENV, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1), sleep: sleepOf(f.sleeps) });
    expect(run.sortedLocally).toBe(9);
    // Batches of 4: 4 + 4 + 1, a cool-down between them, none after the last.
    expect(f.okkin.map((batch) => batch.length)).toEqual([4, 4, 1]);
    expect(f.sleeps).toEqual([5, 5]);
    // Only the escalated rows go to DeepSeek, all in one call.
    expect(f.ds.flat().sort()).toEqual(["r1", "r3", "r4"]);
    expect(run.deepseekAnswered).toBe(3);
    expect(book.counts().done).toBe(9);
  });

  it("never asks a sorted row again (dedupe across passes)", async () => {
    const book = new TriageLedger(null);
    const f = net(() => "other");
    await runTriageLane(rows(5), { env: ENV, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1) });
    const again = await runTriageLane(rows(5), { env: ENV, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1) });
    expect(again.newRows).toBe(0);
    expect(again.heldByLedger).toBe(5);
    expect(f.okkin.flat()).toHaveLength(5);
  });

  it("Ollama down: rows wait, nothing is asked or marked", async () => {
    const book = new TriageLedger(null);
    const f = net(() => "escalate", { down: true });
    const run = await runTriageLane(rows(3), { env: ENV, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1) });
    expect(run.waiting).toBe(3);
    expect(f.ds).toHaveLength(0);
    expect(book.counts().done).toBe(0);
    // Back up next pass: the same rows go through.
    const up = net(() => "other");
    const later = await runTriageLane(rows(3), { env: ENV, ledger: book, mem: OK_MEM, doFetch: up.doFetch, budget: new BudgetGuard(null, 0.1) });
    expect(later.sortedLocally).toBe(3);
  });

  it("RAM above 70%: the Okkin lane is skipped and rows wait", async () => {
    const book = new TriageLedger(null);
    const f = net(() => "other");
    const run = await runTriageLane(rows(3), { env: ENV, ledger: book, mem: { totalKb: 100, availableKb: 10 }, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1) });
    expect(run.waiting).toBe(3);
    expect(f.okkin).toHaveLength(0);
    expect(run.okkin.error).toContain("RAM");
    expect(book.counts().done).toBe(0);
  });

  it("budget spent: DeepSeek pauses today, rows wait, next MT day they go", async () => {
    const book = new TriageLedger(null);
    const budget = new BudgetGuard(null, 0.1);
    const morning = Date.UTC(2026, 10, 21, 16, 0);
    budget.settle(budget.reserve(0.1, morning)!, 0.1);
    const f = net(() => "escalate");
    const paused = await runTriageLane(rows(2), { env: ENV, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget, now: morning });
    expect(paused.deepseek.paused).toBe(true);
    expect(f.ds).toHaveLength(0);
    expect(paused.waiting).toBe(2);
    expect(book.counts().done).toBe(0);
    const tomorrow = Date.UTC(2026, 10, 22, 8, 0);
    const resumed = await runTriageLane(rows(2), { env: ENV, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget, now: tomorrow });
    expect(resumed.deepseekAnswered).toBe(2);
    expect(f.ds.map((batch) => batch.length)).toEqual([2]);
  });
});

describe("t2548 estimated DeepSeek spend", () => {
  it("is under $0.10 a day at the measured volume", () => {
    // 1,181 rows/hour, 10% escalate, Okkin 6/call, DeepSeek 25/call,
    // 45+30 tokens per row, $0.28/$0.42 per 1M: about $0.075 a day.
    const est = estimateSpend({
      itemsPerHour: 1_181,
      escalateShare: 0.1,
      okkinBatchSize: 6,
      deepseekBatchSize: 25,
      promptTokensPerRow: 45,
      promptOverheadTokens: 120,
      completionTokensPerRow: 30,
      inputPerM: 0.28,
      outputPerM: 0.42,
    });
    expect(est.usdPerDay).toBeLessThan(0.1);
    expect(est.okkinCallsPerHour).toBeLessThan(200);
    expect(est.deepseekCallsPerHour).toBeLessThanOrEqual(5);
  });
});
