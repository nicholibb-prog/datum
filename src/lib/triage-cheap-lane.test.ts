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
import { LANE_RETRY_FIRST_MS, LaneHealth } from "@/lib/lane-health";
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

function net(plan: (id: string) => string, opts: { down?: boolean; dsDown?: boolean; dsStatus?: number; dsThrow?: string; dsSkip?: string } = {}): Fake {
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
      if (opts.dsThrow) throw Object.assign(new Error("no answer"), { name: opts.dsThrow });
      if (opts.dsDown || opts.dsStatus) return new Response("no", { status: opts.dsStatus ?? 429 });
      const rows = ids.filter((id) => id !== opts.dsSkip).map((id) => ({ id, geo: "yes", category: "conflict", countries: [], summary: `ds ${id}` }));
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
    expect(run.cloudAnswered).toBe(30);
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
    expect(run.local.failure).toEqual({ kind: "memory", detail: "90% used, limit 70%" });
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
    expect(paused.cloud.budgetSpent).toBe(true);
    expect(f.ds).toHaveLength(0);
    expect(paused.waiting).toBe(2);
    expect(book.counts().done).toBe(0);
    const tomorrow = Date.UTC(2026, 10, 22, 8, 0);
    const resumed = await runTriageLane(rows(2), { env, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget, now: tomorrow });
    expect(resumed.cloudAnswered).toBe(2);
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
describe("a lane that is down is loud and harmless", () => {
  const T = Date.UTC(2026, 11, 8, 12, 0);
  const env = { ...ENV, TRIAGE_OKKIN_FALLBACK: "off" };

  it.each([
    ["wrong key", { dsStatus: 401 }, "auth"],
    ["out of credit", { dsStatus: 402 }, "billing"],
    ["rate limit", { dsStatus: 429 }, "rate"],
    ["overloaded", { dsStatus: 529 }, "overloaded"],
    ["timeout", { dsThrow: "TimeoutError" }, "timeout"],
    ["no connection", { dsThrow: "TypeError" }, "unreachable"],
  ])("%s: an outage of a whole day uses up no row's tries, and the backlog drains afterwards", async (_name, broken, kind) => {
    const book = new TriageLedger(null);
    const health = new LaneHealth();
    const budget = new BudgetGuard(null, 0.1);
    const down = net(() => "other", broken);
    // A pass every two minutes for 24 hours, as if nothing paced the desk.
    for (let at = T; at < T + 24 * 3_600_000; at += 120_000) {
      const run = await runTriageLane(rows(60), { env, ledger: book, health, mem: OK_MEM, doFetch: down.doFetch, budget, now: at });
      expect(run.cloud.failure?.kind).toBe(kind);
      expect(run.cloud.calls).toBeLessThanOrEqual(1);
      expect(run.waiting).toBe(60);
    }
    expect(book.counts()).toEqual({ done: 0, trying: 0, awaiting: 0, exhausted: 0 });
    // The breaker: about 50 test calls in a day, not one per pass (720).
    expect(down.ds.length).toBeLessThan(60);
    expect(budget.snapshot(T).spentUsd).toBe(0);

    const later = T + 25 * 3_600_000;
    const up = net(() => "other");
    const run = await runTriageLane(rows(60), { env, ledger: book, health, mem: OK_MEM, doFetch: up.doFetch, budget, now: later });
    expect(run.cloudAnswered).toBe(60);
    expect(run.waiting).toBe(0);
    expect(health.get("cloud").failure).toBeNull();
  });

  it("Ollama off all day: no tries used, sorted when it comes back", async () => {
    const book = new TriageLedger(null);
    const health = new LaneHealth();
    const local = { ...ENV, TRIAGE_PRIMARY_LANE: "okkin" };
    const down = net(() => "other", { down: true });
    for (let at = T; at < T + 24 * 3_600_000; at += 600_000) {
      const run = await runTriageLane(rows(5), { env: local, ledger: book, health, mem: OK_MEM, doFetch: down.doFetch, budget: new BudgetGuard(null, 0.1), now: at });
      expect(run.local.failure).toEqual({ kind: "unreachable" });
    }
    expect(book.counts().exhausted + book.counts().trying).toBe(0);
    const up = net(() => "other");
    const run = await runTriageLane(rows(5), { env: local, ledger: book, health, mem: OK_MEM, doFetch: up.doFetch, budget: new BudgetGuard(null, 0.1), now: T + 25 * 3_600_000 });
    expect(run.sortedLocally).toBe(5);
  });

  it("asks nothing while the lane rests, then sends one batch as a test", async () => {
    const health = new LaneHealth();
    const f = net(() => "other", { dsStatus: 402 });
    const pass = (now: number) => runTriageLane(rows(60), { env, ledger: new TriageLedger(null), health, mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1), now });
    await pass(T);
    await pass(T + LANE_RETRY_FIRST_MS - 1);
    expect(f.ds).toHaveLength(1);
    await pass(T + LANE_RETRY_FIRST_MS);
    expect(f.ds).toHaveLength(2);
    // Twice as long the second time.
    await pass(T + 2 * LANE_RETRY_FIRST_MS);
    expect(f.ds).toHaveLength(2);
  });

  it("a pass that only tests the cloud leaves the graphics card alone", async () => {
    const f = net(() => "other", { dsStatus: 529 });
    const run = await runTriageLane(rows(5), { env: ENV, ledger: new TriageLedger(null), mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1), localAllowed: false });
    expect(run.mode).toBe("cloud");
    expect(f.okkin).toHaveLength(0);
  });

  it("counts a try only for the row a good reply left out", async () => {
    const book = new TriageLedger(null);
    const f = net(() => "other", { dsSkip: "r2" });
    const run = await runTriageLane(rows(3), { env, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1) });
    expect(run.cloud.failure).toBeNull();
    expect(run.cloudAnswered).toBe(2);
    expect(book.get("r2")).toMatchObject({ state: "trying", tries: 1 });
  });
});

describe("contact details never go to the cloud", () => {
  const secret = [
    { id: "r1", title: "story 1 aide called +1 555 010 9999 after the vote", outlet: "Reuters" },
    { id: "r2", title: "story 2 write to jane.doe@example.org about it", outlet: "Reuters" },
  ];
  const mixed = [...secret, { id: "r3", title: "story 3 parliament votes", outlet: "Reuters" }];

  function spy(f: Fake) {
    const sent: string[] = [];
    const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!/127\.0\.0\.1:11434/.test(String(input))) sent.push(String(init?.body ?? ""));
      return f.doFetch(input, init);
    }) as typeof fetch;
    return { sent, doFetch };
  }

  it("holds them back, sends the rest, and does not count them as waiting", async () => {
    const book = new TriageLedger(null);
    const { sent, doFetch } = spy(net(() => "other"));
    const run = await runTriageLane(mixed, { env: ENV, ledger: book, mem: OK_MEM, doFetch, budget: new BudgetGuard(null, 0.1) });
    expect(sent).toHaveLength(1);
    expect(sent.join()).toContain("parliament votes");
    expect(sent.join()).not.toMatch(/555|jane\.doe/);
    expect(run).toMatchObject({ cloudAnswered: 1, keptPrivate: 2, waiting: 0 });
    // Not marked in any way: the local model may still sort them.
    expect(book.get("r1")).toBeUndefined();
  });

  it("makes no cloud call at all when every row is private", async () => {
    const { sent, doFetch } = spy(net(() => "other"));
    const run = await runTriageLane(secret, { env: ENV, ledger: new TriageLedger(null), mem: OK_MEM, doFetch, budget: new BudgetGuard(null, 0.1) });
    expect(sent).toHaveLength(0);
    expect(run.cloud.calls).toBe(0);
  });

  it("lets the local model sort them, on this machine", async () => {
    const f = net(() => "other");
    const { sent, doFetch } = spy(f);
    const run = await runTriageLane(mixed, { env: { ...ENV, TRIAGE_PRIMARY_LANE: "okkin" }, ledger: new TriageLedger(null), mem: OK_MEM, doFetch, budget: new BudgetGuard(null, 0.1) });
    expect(sent).toHaveLength(0);
    expect(run).toMatchObject({ sortedLocally: 3, keptPrivate: 0 });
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
