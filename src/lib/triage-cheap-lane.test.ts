/**
 * t2548/t2799u/t2800u: the cheap triage lane, end to end. CLOUD FIRST (DeepSeek
 * through Jev), local Okkin only on cloud failure or the emergency switch. A fake
 * Ollama (tags + generate) and a fake Jev (chat completions) answer; every call is logged so
 * "asked once?", "many rows per call?", "did it pause?" are counts.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { BudgetGuard } from "@/lib/triage-budget";
import { estimateSpend } from "@/lib/triage-estimate";
import { runTriageLane, triageMode } from "@/lib/triage-lane-run";
import { TriageLedger } from "@/lib/triage-ledger";

const ENV = { DATUM_DIR: "/nonexistent-datum", OKKIN_BATCH_SIZE: "4", OKKIN_COOLDOWN_MS: "5", DEEPSEEK_BATCH_SIZE: "25", OLLAMA_HOST: "127.0.0.1:11434" };
const OK_MEM = { totalKb: 1_000_000, availableKb: 400_000 };

interface Fake {
  okkin: string[][];
  ds: string[][];
  unloads: { model: string; keep_alive: unknown }[];
  sleeps: number[];
  doFetch: typeof fetch;
}

function net(plan: (id: string) => string, opts: { down?: boolean; dsDown?: boolean } = {}): Fake {
  const okkin: string[][] = [];
  const ds: string[][] = [];
  const unloads: { model: string; keep_alive: unknown }[] = [];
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
      const sent = JSON.parse(String(init?.body ?? "{}")) as { prompt: string; model: string; keep_alive?: unknown };
      if (sent.keep_alive === 0) {
        unloads.push({ model: sent.model, keep_alive: 0 });
        return Response.json({ done: true });
      }
      // lanePrompt numbers rows 1..N; the fixture titles are "story N", so the
      // fake reads each row's id back from its title.
      const ids = sent.prompt
        .split("\n")
        .filter((line) => /^\d+ \| /.test(line))
        .map((line) => `r${/story (\d+)/.exec(line)![1]}`);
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
  return { okkin, ds, unloads, sleeps, doFetch };
}

function rows(count: number) {
  const items = Array.from({ length: count }, (_, index) => ({ id: `r${index + 1}`, title: `story ${index + 1}`, outlet: "Reuters" }));
  return items;
}

const sleepOf = (sleeps: number[]) => async (ms: number) => {
  sleeps.push(ms);
};

describe("t2548 cheap triage lane", () => {
  it("cloud first: every row goes to DeepSeek (via Jev) in big batches, Okkin and the GPU stay idle", async () => {
    const book = new TriageLedger(null);
    const f = net(() => "other");
    const run = await runTriageLane(rows(30), { env: ENV, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1), sleep: sleepOf(f.sleeps) });
    expect(run.mode).toBe("cloud");
    expect(f.okkin).toHaveLength(0);
    expect(f.unloads).toHaveLength(0);
    expect(f.ds.map((batch) => batch.length)).toEqual([25, 5]);
    expect(run.deepseekAnswered).toBe(30);
    expect(run.sortedLocally).toBe(0);
    expect(run.waiting).toBe(0);
    expect(book.counts().done).toBe(30);
  });

  it("is bounded: at most DATUM_TRIAGE_MAX_ROWS per pass, newest first, the rest wait", async () => {
    const book = new TriageLedger(null);
    const f = net(() => "other");
    const run = await runTriageLane(rows(9), { env: { ...ENV, DATUM_TRIAGE_MAX_ROWS: "3" }, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1) });
    expect(f.ds.flat().sort()).toEqual(["r7", "r8", "r9"]);
    expect(run.deferred).toBe(6);
    expect(run.waiting).toBe(6);
    expect(book.counts().done).toBe(3);
  });

  it("never asks a sorted row again (dedupe across passes)", async () => {
    const book = new TriageLedger(null);
    const f = net(() => "other");
    await runTriageLane(rows(5), { env: ENV, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1) });
    const again = await runTriageLane(rows(5), { env: ENV, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1) });
    expect(again.newRows).toBe(0);
    expect(again.heldByLedger).toBe(5);
    expect(f.ds.flat()).toHaveLength(5);
  });

  it("cloud down: ONE failed call stops the cloud, Okkin covers a bounded slice then unloads (keep_alive 0)", async () => {
    const book = new TriageLedger(null);
    const f = net(() => "other", { dsDown: true });
    const run = await runTriageLane(rows(60), { env: { ...ENV, DEEPSEEK_BATCH_SIZE: "10" }, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1), sleep: sleepOf(f.sleeps) });
    expect(f.ds).toHaveLength(1);
    expect(run.mode).toBe("cloud+okkin-fallback");
    expect(run.sortedLocally).toBe(60);
    expect(f.unloads).toEqual([{ model: "okkin-lite:latest", keep_alive: 0 }]);
    expect(book.counts().done).toBe(60);
  });

  it("cloud down with TRIAGE_OKKIN_FALLBACK=off: rows wait, the GPU is never touched", async () => {
    const book = new TriageLedger(null);
    const f = net(() => "other", { dsDown: true });
    const run = await runTriageLane(rows(4), { env: { ...ENV, TRIAGE_OKKIN_FALLBACK: "off" }, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1) });
    expect(run.mode).toBe("cloud");
    expect(f.okkin).toHaveLength(0);
    expect(f.unloads).toHaveLength(0);
    expect(run.waiting).toBe(4);
    expect(book.counts().done).toBe(0);
  });

  it("emergency switch (TRIAGE_PRIMARY_LANE=okkin): Okkin alone does the pass, nothing goes to the cloud, then it unloads", async () => {
    const book = new TriageLedger(null);
    const f = net((id) => (id === "r1" ? "escalate" : "other"));
    const run = await runTriageLane(rows(9), { env: { ...ENV, TRIAGE_PRIMARY_LANE: "okkin" }, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1), sleep: sleepOf(f.sleeps) });
    expect(run.mode).toBe("okkin-emergency");
    expect(f.ds).toHaveLength(0);
    expect(run.sortedLocally).toBe(9);
    // Batches of 4: 4 + 4 + 1, a cool-down between them, none after the last.
    expect(f.okkin.map((batch) => batch.length)).toEqual([4, 4, 1]);
    expect(f.sleeps).toEqual([5, 5]);
    expect(f.unloads).toHaveLength(1);
    expect(book.counts().done).toBe(9);
  });

  it("emergency switch file data/OKKIN_TAKEOVER flips the mode live, delete it to go back", () => {
    const dir = mkdtempSync(join(tmpdir(), "datum-switch-"));
    mkdirSync(join(dir, "data"));
    expect(triageMode({ DATUM_DIR: dir })).toBe("cloud");
    writeFileSync(join(dir, "data", "OKKIN_TAKEOVER"), "");
    expect(triageMode({ DATUM_DIR: dir })).toBe("okkin-emergency");
    rmSync(join(dir, "data", "OKKIN_TAKEOVER"));
    expect(triageMode({ DATUM_DIR: dir })).toBe("cloud");
    rmSync(dir, { recursive: true, force: true });
  });

  it("emergency + Ollama down: rows wait, nothing is asked or marked", async () => {
    const book = new TriageLedger(null);
    const f = net(() => "escalate", { down: true });
    const run = await runTriageLane(rows(3), { env: { ...ENV, TRIAGE_PRIMARY_LANE: "okkin" }, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1) });
    expect(run.waiting).toBe(3);
    expect(f.ds).toHaveLength(0);
    expect(book.counts().done).toBe(0);
    const up = net(() => "other");
    const later = await runTriageLane(rows(3), { env: { ...ENV, TRIAGE_PRIMARY_LANE: "okkin" }, ledger: book, mem: OK_MEM, doFetch: up.doFetch, budget: new BudgetGuard(null, 0.1) });
    expect(later.sortedLocally).toBe(3);
  });

  it("emergency + RAM above 70%: the Okkin lane is skipped and rows wait", async () => {
    const book = new TriageLedger(null);
    const f = net(() => "other");
    const run = await runTriageLane(rows(3), { env: { ...ENV, TRIAGE_PRIMARY_LANE: "okkin" }, ledger: book, mem: { totalKb: 100, availableKb: 10 }, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1) });
    expect(run.waiting).toBe(3);
    expect(f.okkin).toHaveLength(0);
    expect(run.okkin.error).toContain("RAM");
    expect(book.counts().done).toBe(0);
  });

  it("budget spent (out of balance): fallback off -> DeepSeek pauses today, rows wait, next MT day they go", async () => {
    const book = new TriageLedger(null);
    const budget = new BudgetGuard(null, 0.1);
    const morning = Date.UTC(2026, 10, 21, 16, 0);
    budget.settle(budget.reserve(0.1, morning)!, 0.1);
    const f = net(() => "escalate");
    const env = { ...ENV, TRIAGE_OKKIN_FALLBACK: "off" };
    const paused = await runTriageLane(rows(2), { env, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget, now: morning });
    expect(paused.deepseek.paused).toBe(true);
    expect(f.ds).toHaveLength(0);
    expect(paused.waiting).toBe(2);
    expect(book.counts().done).toBe(0);
    const tomorrow = Date.UTC(2026, 10, 22, 8, 0);
    const resumed = await runTriageLane(rows(2), { env, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget, now: tomorrow });
    expect(resumed.deepseekAnswered).toBe(2);
    expect(f.ds.map((batch) => batch.length)).toEqual([2]);
  });

  it("budget spent with fallback on: Okkin takes the bounded slice and unloads", async () => {
    const book = new TriageLedger(null);
    const budget = new BudgetGuard(null, 0.1);
    const morning = Date.UTC(2026, 10, 21, 16, 0);
    budget.settle(budget.reserve(0.1, morning)!, 0.1);
    const f = net(() => "other");
    const run = await runTriageLane(rows(3), { env: ENV, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget, now: morning });
    expect(run.mode).toBe("cloud+okkin-fallback");
    expect(run.sortedLocally).toBe(3);
    expect(f.unloads).toHaveLength(1);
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
