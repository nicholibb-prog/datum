/**
 * t2560: proof that the old "datum okkin pass ... deepseek=N" split pass is
 * gone. The ENSEMBLE_TRIAGE cheap pass (triage-lane-run.ts) is the only triage
 * path that may call DeepSeek, and it reserves against the daily budget first;
 * with ENSEMBLE_TRIAGE unset no DeepSeek triage runs at all.
 *
 *  1. source: no DeepSeek caller is imported outside the ensemble path;
 *  2. the legacy split pass sends every row to Okkin (deepseek=0) even when a
 *     crew-lite fake is offered and crew-lite is "up";
 *  3. the desk wiring (startSlice) reaches DeepSeek only with ENSEMBLE_TRIAGE on;
 *  4. the pass line the desk prints never carries deepseek=<non-zero>.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { splitClassifyPass } from "@/lib/split";
import { splitBag } from "@/lib/split-calls";

const ROOT = join(__dirname, "..", "..");
const SRC = join(ROOT, "src");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const GOOD = JSON.stringify({ rows: [{ id: "x", geo: "yes", category: "conflict", countries: ["UKR"], summary: "s" }] });

function resetStore(): void {
  const store = splitBag();
  store.calls = [];
  store.callsById.clear();
  store.queue.clear();
}

afterEach(() => {
  resetStore();
  vi.restoreAllMocks();
  delete process.env.ENSEMBLE_TRIAGE;
  delete process.env.OKKIN_COOLDOWN_MS;
  vi.unstubAllGlobals();
});

describe("t2560: the old split pass no longer assigns rows to DeepSeek", () => {
  it("sends every row to Okkin; a crew-lite fake is never called (deepseek=0)", async () => {
    let dsCalls = 0;
    let okkinCalls = 0;
    const dsFetch = vi.fn(async () => {
      dsCalls += 1;
      return new Response(JSON.stringify({ choices: [{ message: { content: GOOD } }], usage: {} }), { status: 200 });
    }) as unknown as typeof fetch;
    const doFetch = vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url);
      if (href.endsWith("/api/tags")) return new Response(JSON.stringify({ models: [{ name: "okkin-gpu:latest" }] }), { status: 200 });
      okkinCalls += 1;
      return new Response(JSON.stringify({ response: GOOD }), { status: 200 });
    }) as unknown as typeof fetch;
    const items = [
      { id: "c1", title: "Parliament approves the 2027 budget", outlet: "Wire" },
      { id: "c2", title: "Border talks resume in Geneva", outlet: "Wire" },
      { id: "p1", title: "Minister reached at +1 555 010 9999 after the leak", outlet: "Wire" },
      { id: "h1", title: "Border guards killed in ambush near the river", outlet: "Wire" },
    ];
    const result = await splitClassifyPass(items, { env: { OLLAMA_HOST: "127.0.0.1:11434" }, doFetch, dsFetch });
    expect(result.deepseek).toBe(0);
    expect(dsFetch).not.toHaveBeenCalled();
    expect(dsCalls).toBe(0);
    expect(result.okkin).toBe(items.length);
    expect(okkinCalls).toBe(items.length);
    expect(result.verdicts.every((verdict) => verdict.classifiedBy === "okkin")).toBe(true);
    expect(splitBag().calls.every((call) => call.classifiedBy !== "deepseek")).toBe(true);
  });

  it("the desk pass line never carries deepseek=<non-zero>", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // t2560: startOkkinPass has no fetch injection, so the global fetch is the
    // fake: an Okkin that lists a model and answers once. No 20 s cool-down.
    process.env.OKKIN_COOLDOWN_MS = "0";
    vi.stubGlobal("fetch", (async (url: RequestInfo | URL) => {
      const href = String(url);
      if (href.endsWith("/api/tags")) return new Response(JSON.stringify({ models: [{ name: "okkin-gpu:latest" }] }), { status: 200 });
      return new Response(JSON.stringify({ response: GOOD }), { status: 200 });
    }) as unknown as typeof fetch);
    const { startOkkinPass } = await import("@/lib/cache");
    await startOkkinPass([{ id: "q1", title: "Parliament approves the 2027 budget", outlet: "Wire" }], undefined, 5_000, false);
    const lines = error.mock.calls.map((args) => String(args[0])).filter((line) => line.startsWith("datum okkin pass "));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toMatch(/deepseek=0(\s|$)/);
  });
});
describe("t2560: source -- DeepSeek triage is reached only through the ensemble path", () => {
  /** Files allowed to contain the DeepSeek HTTP entry points (definition + guarded lane). */
  const ALLOWED = ["src/lib/deepseek.ts", "src/lib/deepseek-batch.ts", "src/lib/triage-lane-run.ts"];

  function prodFiles(): { rel: string; text: string }[] {
    return walk(SRC)
      .filter((file) => /\.(ts|tsx)$/.test(file) && !/\.test\.tsx?$/.test(file) && !/_bak/.test(file))
      .map((file) => ({ rel: file.slice(ROOT.length + 1), text: readFileSync(file, "utf8") }));
  }

  it("split.ts no longer imports or calls the DeepSeek batch lane", () => {
    const text = readFileSync(join(SRC, "lib", "split.ts"), "utf8");
    expect(text).not.toMatch(/deepseek-batch/);
    expect(text).not.toMatch(/\bdeepseekBatch\s*\(/);
    expect(text).not.toMatch(/\bdsFetch\b\s*\?\?\s*fetch/);
  });

  it("no file outside the speed lane calls the DeepSeek entry points", () => {
    const offenders: string[] = [];
    for (const file of prodFiles()) {
      if (ALLOWED.includes(file.rel)) continue;
      if (/\bdeepseekBatch\s*\(/.test(file.text)) offenders.push(`${file.rel}: deepseekBatch()`);
      if (/\b(chatRequest|deepseekChat|deepseekOnce|deepseekJson)\s*\(/.test(file.text)) offenders.push(`${file.rel}: chatRequest()`);
      if (/DEEPSEEK_BASE_URL|4317\/v1/.test(file.text)) offenders.push(`${file.rel}: crew-lite URL`);
    }
    expect(offenders).toEqual([]);
  });

  it("the only triage DeepSeek caller reserves budget first", () => {
    const lane = readFileSync(join(SRC, "lib", "triage-lane-run.ts"), "utf8");
    const reserve = lane.indexOf("budget.reserve(");
    const call = lane.indexOf("await deepseekBatch(");
    expect(reserve).toBeGreaterThan(-1);
    expect(call).toBeGreaterThan(reserve);
    expect(lane).toMatch(/if \(!reservation\)/);
  });

  it("the desk reaches the cheap pass only with ENSEMBLE_TRIAGE=on", async () => {
    const { ensembleTriageOn, passLine } = await import("@/lib/triage-pass");
    expect(ensembleTriageOn({})).toBe(false);
    expect(ensembleTriageOn({ ENSEMBLE_TRIAGE: "off" })).toBe(false);
    expect(ensembleTriageOn({ ENSEMBLE_TRIAGE: "on" })).toBe(true);
    const cache = readFileSync(join(SRC, "lib", "cache.ts"), "utf8");
    // Production wiring: cheapPass only behind the flag, and a single
    // `return startOkkinPass(` call site -- inside that Okkin-only branch.
    expect(cache).toMatch(/if \(ensembleTriageOn\(\)\) return cheapPass\(state, items\);/);
    const wiring = cache.split("\n").filter((line) => /(^|[^\w.])startOkkinPass\((?!\s*"datum)/.test(line) && !/\bfunction startOkkinPass/.test(line));
    expect(wiring).toHaveLength(1);
    expect(wiring[0]).toMatch(/return startOkkinPass\(items, undefined, undefined, false\)/);
    // The ensemble line names DeepSeek as "escalated/calls"; the legacy line
    // says "deepseek=" only from the Okkin-only pass, which is always 0.
    const fake = { okkin: { model: null, calls: 0 }, newRows: 0, heldByLedger: 0, sortedLocally: 0, escalated: 0, deepseekAnswered: 0, deepseek: { calls: 0, spentTodayUsd: 0, budgetUsd: 0.1 }, waiting: 0, tookMs: 1 } as unknown as Parameters<typeof passLine>[0];
    expect(passLine(fake)).not.toMatch(/deepseek=[1-9]/);
  });
});
