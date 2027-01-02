/**
 * One triage pass, end to end: DeepSeek first, the local model only when DeepSeek is
 * down, out of budget or not chosen. A fake Ollama and a fake DeepSeek answer, and
 * every call is logged, so "asked once?", "full batches?", "did it stop?" are counts.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { BudgetGuard } from "@/lib/triage-budget";
import { LANE_RETRY_FIRST_MS, LaneHealth } from "@/lib/lane-health";
import { runTriageLane, triageMode } from "@/lib/triage-lane-run";
import { TriageLedger } from "@/lib/triage-ledger";

const ENV = { DATUM_DIR: "/nonexistent-datum", OKKIN_BATCH_SIZE: "4", OKKIN_COOLDOWN_MS: "5", CREW_BRIDGE_TOKEN: "test-token", DEEPSEEK_BATCH_SIZE: "25", OLLAMA_HOST: "127.0.0.1:11434" };
const OK_MEM = { totalKb: 1_000_000, availableKb: 400_000 };

interface Fake {
  okkin: string[][];
  ds: string[][];
  unloads: { model: string; keep_alive: unknown }[];
  sleeps: number[];
  doFetch: typeof fetch;
}

function net(plan: (id: string) => string, opts: { down?: boolean; dsDown?: boolean; dsStatus?: number; dsThrow?: string; dsSkip?: string; stop?: (ids: string[]) => string } = {}): Fake {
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
    if (url === "http://127.0.0.1:4320/v1/chat/completions") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { messages: { content: string }[] };
      const lines = (body.messages[1]?.content ?? "").split("\n").filter((line) => /^\d+ \| /.test(line));
      const ids = lines.map((line) => `r${/story (\d+)/.exec(line)![1]}`);
      ds.push(ids);
      if (opts.dsThrow) throw Object.assign(new Error("no answer"), { name: opts.dsThrow });
      if (opts.dsDown || opts.dsStatus) {
        // How Jev reports it: the provider's status is a code in `why`, the job itself is a 502.
        const code = { 401: "HTTP_AUTH", 402: "HTTP_NO_CREDIT", 429: "HTTP_429" }[opts.dsStatus ?? 429] ?? "HTTP_5XX";
        return Response.json({ error: { type: "failed", message: "jev: job 1 failed", job: "1", why: [`DEEPSEEK_${code}`, "ALL_LANES_FAILED_X"] } }, { status: 502 });
      }
      const finish_reason = opts.stop?.(ids) ?? "stop";
      const answers = ids.map((id, index) => ({ n: index + 1, label: "important", why: `ds ${id}` })).filter((row) => row.why !== `ds ${opts.dsSkip}`);
      return Response.json({
        id: "chat-1", object: "chat.completion", model: "deepseek-ai/DeepSeek-V4.1-Flash-1017",
        choices: [{ index: 0, finish_reason, message: { role: "assistant", content: finish_reason === "stop" ? JSON.stringify({ rows: answers }) : "" } }],
        usage: { prompt_tokens: 1_000, completion_tokens: 100, total_tokens: 1_100 },
      });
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

describe("a triage pass", () => {
  it("DeepSeek first: every row goes in big batches, Okkin and the GPU stay idle", async () => {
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

  it("is bounded: at most DATUM_TRIAGE_MAX_ROWS per pass, best first, the rest wait", async () => {
    const book = new TriageLedger(null);
    const f = net(() => "other");
    const run = await runTriageLane(rows(9), { env: { ...ENV, DATUM_TRIAGE_MAX_ROWS: "3" }, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1) });
    expect(f.ds.flat()).toEqual(["r1", "r2", "r3"]);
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
    expect(run.mode).toBe("cloud+local");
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
    expect(run.mode).toBe("local");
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
    expect(triageMode({ DATUM_DIR: dir })).toBe("local");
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
    expect(run.mode).toBe("cloud+local");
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
    ["Jev stops halfway", { dsThrow: "TypeError" }, "jev-failed"],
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
    // A refused call costs nothing. One that broke off may have been billed, so it keeps its reservation.
    if (!("dsThrow" in broken)) expect(budget.snapshot(T).spentUsd).toBe(0);
    else expect(budget.snapshot(T).spentUsd).toBeGreaterThan(0);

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

  it("labels Jev's local model gave stand under its name, and DeepSeek is reported down", async () => {
    const health = new LaneHealth();
    const doFetch = (async (input: RequestInfo | URL) =>
      String(input).endsWith("/health")
        ? Response.json({ lanes: [{ id: "deepseek", reason: "DEEPSEEK_NO_CREDIT" }] })
        : Response.json({ model: "okkin:latest", choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ rows: [{ n: 1, label: "other", why: "x" }] }) } }] })) as typeof fetch;
    const run = await runTriageLane(rows(2), { env, ledger: new TriageLedger(null), health, mem: OK_MEM, doFetch, budget: new BudgetGuard(null, 0.1), now: T });
    expect(run).toMatchObject({ cloudAnswered: 0, sortedLocally: 1, waiting: 1, cloud: { failure: { kind: "billing" }, spentTodayUsd: 0 } });
    expect(run.answers.get("r1")?.classifiedBy).toBe("local");
    expect(health.get("cloud").lastOkAt).toBeNull();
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

describe("a batch without a usable answer", () => {
  const pass = (count: number, stop: (ids: string[]) => string, book: TriageLedger, health = new LaneHealth()) => {
    const f = net(() => "other", { stop });
    const budget = new BudgetGuard(null, 0.1);
    return runTriageLane(rows(count), { env: { ...ENV, TRIAGE_OKKIN_FALLBACK: "off" }, ledger: book, health, mem: OK_MEM, doFetch: f.doFetch, budget }).then((run) => ({ run, f, budget }));
  };

  it("finds the one headline DeepSeek refuses, answers the rest, and never asks about it again", async () => {
    const book = new TriageLedger(null);
    const { run, f } = await pass(25, (ids) => (ids.includes("r7") ? "content_filter" : "stop"), book);
    expect(run.cloudAnswered).toBe(24);
    expect(run.cloud.failure).toBeNull();
    expect(book.get("r7")?.state).toBe("exhausted");
    expect(f.ds.length).toBeLessThanOrEqual(11);
    const { f: next } = await pass(25, () => "stop", book);
    expect(next.ds).toHaveLength(0);
  });

  it("halves a batch whose reply was cut off", async () => {
    const { run, f } = await pass(20, (ids) => (ids.length > 10 ? "length" : "stop"), new TriageLedger(null));
    expect(f.ds.map((batch) => batch.length)).toEqual([20, 10, 10]);
    expect(run.cloudAnswered).toBe(20);
  });

  it("stops paying when no reply is usable, says so, and blames no row", async () => {
    const book = new TriageLedger(null);
    const { run, f } = await pass(100, () => "odd", book);
    expect(run.cloud.failure?.kind).toBe("bad-reply");
    expect(f.ds.length).toBeLessThan(25);
    expect(run.waiting).toBeGreaterThan(90);
    expect(book.counts().exhausted).toBe(0);
  });

  it("six passes of unreadable replies drop no headline: all are sorted once replies are good again", async () => {
    const book = new TriageLedger(null);
    const T = Date.UTC(2026, 11, 8, 12, 0);
    const at = (now: number, f: ReturnType<typeof net>) => runTriageLane(rows(60), { env: { ...ENV, TRIAGE_OKKIN_FALLBACK: "off" }, ledger: book, mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 1), now });
    for (let i = 0; i < 6; i += 1) await at(T + i * 3 * 3_600_000, net(() => "other", { stop: () => "odd" }));
    const run = await at(T + 24 * 3_600_000, net(() => "other"));
    expect(run.cloudAnswered).toBe(60);
    expect(run.waiting).toBe(0);
  });
});

describe("full batches and real cost", () => {
  it("between intervals sends only full batches; at the interval it sends what there is", async () => {
    const f = net(() => "other");
    const options = { env: ENV, ledger: new TriageLedger(null), mem: OK_MEM, doFetch: f.doFetch, budget: new BudgetGuard(null, 0.1) };
    const early = await runTriageLane(rows(30), { ...options, flush: false });
    expect(f.ds.map((batch) => batch.length)).toEqual([25]);
    expect(early.waiting).toBe(5);
    await runTriageLane(rows(30), { ...options, flush: true });
    expect(f.ds.map((batch) => batch.length)).toEqual([25, 5]);
  });

  it("books what the reply says it used, not a guess", async () => {
    const f = net(() => "other");
    const budget = new BudgetGuard(null, 0.1);
    await runTriageLane(rows(25), { env: ENV, ledger: new TriageLedger(null), mem: OK_MEM, doFetch: f.doFetch, budget });
    // 1,000 tokens in at $0.098 and 100 out at $0.294 per million.
    expect(budget.snapshot().spentUsd).toBe(0.000127);
  });

  it("DEEPSEEK_LANE_CONCURRENCY sends that many calls at once, and each row still once", async () => {
    const f = net(() => "other");
    let open = 0;
    let most = 0;
    const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      most = Math.max(most, ++open);
      await new Promise((done) => setTimeout(done, 1));
      open -= 1;
      return f.doFetch(input, init);
    }) as typeof fetch;
    const run = await runTriageLane(rows(100), { env: { ...ENV, DEEPSEEK_LANE_CONCURRENCY: "3" }, ledger: new TriageLedger(null), mem: OK_MEM, doFetch, budget: new BudgetGuard(null, 0.1) });
    expect(most).toBe(3);
    expect(run.cloudAnswered).toBe(100);
    expect(new Set(f.ds.flat()).size).toBe(f.ds.flat().length);
  });

  it("never passes the daily cap, however many rows wait", async () => {
    const f = net(() => "other");
    const budget = new BudgetGuard(null, 0.003);
    const run = await runTriageLane(rows(300), { env: { ...ENV, TRIAGE_OKKIN_FALLBACK: "off" }, ledger: new TriageLedger(null), mem: OK_MEM, doFetch: f.doFetch, budget });
    expect(run.cloud.budgetSpent || run.waiting === 0).toBe(true);
    expect(budget.snapshot().spentUsd).toBeLessThanOrEqual(0.003);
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
