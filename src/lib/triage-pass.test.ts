/**
 * t2548: wiring — the cheap pass is what a pass runs when ENSEMBLE_TRIAGE=on,
 * and it sorts with the local model instead of calling crew-lite per change.
 */
import { afterEach, describe, expect, it } from "vitest";

import { ensembleTriageOn, passLine, runCheapPass } from "@/lib/triage-pass";
import { BudgetGuard } from "@/lib/triage-budget";
import { TriageLedger } from "@/lib/triage-ledger";

const ENV = { DATUM_DIR: "/nonexistent-datum", OKKIN_BATCH_SIZE: "4", OKKIN_COOLDOWN_MS: "0", DEEPSEEK_BATCH_SIZE: "25", OLLAMA_HOST: "127.0.0.1:11434", TRIAGE_BUDGET_FILE: "" };

afterEach(() => {
  delete process.env.ENSEMBLE_TRIAGE;
});

function fake(plan: (id: string) => string) {
  const ds: string[][] = [];
  const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/tags")) return Response.json({ models: [{ name: "okkin-lite:latest", details: { parameter_size: "9.0B" } }] });
    if (url.endsWith("/api/generate")) {
      const prompt = (JSON.parse(String(init?.body ?? "{}")) as { prompt: string }).prompt;
      // Rows are numbered 1..N in the prompt; this fixture's ids are p1..pN.
      const ids = prompt.split("\n").filter((line) => /^\d+ \| /.test(line)).map((line) => `p${line.split(" | ")[0]!}`);
      const lanes: Record<string, string> = {};
      for (const id of ids) lanes[id] = plan(id);
      return Response.json({ response: JSON.stringify({ lanes }) });
    }
    if (url.includes("/chat/completions")) {
      const content = (JSON.parse(String(init?.body ?? "{}")) as { messages: { content: string }[] }).messages[0]!.content;
      const ids = content.split("\n").filter((line) => /^p\d+ \| /.test(line)).map((line) => line.split(" | ")[0]!);
      ds.push(ids);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ rows: ids.map((id) => ({ id, geo: "yes", category: "war", summary: `ds ${id}` })) }) } }] });
    }
    return new Response("no", { status: 404 });
  }) as unknown as typeof fetch;
  return { ds, doFetch };
}

describe("t2548 cheap pass wiring", () => {
  it("is on only with ENSEMBLE_TRIAGE=on", () => {
    expect(ensembleTriageOn({})).toBe(false);
    expect(ensembleTriageOn({ ENSEMBLE_TRIAGE: "on" })).toBe(true);
    expect(ensembleTriageOn({ ENSEMBLE_TRIAGE: "OFF" })).toBe(false);
  });

  it("returns one answer per row, all sorted by the cloud lane in one batch", async () => {
    const f = fake((id) => (id === "p2" ? "important" : "other"));
    const items = [1, 2, 3, 4].map((n) => ({ id: `p${n}`, title: `t${n}`, outlet: "Reuters" }));
    const ledger = new TriageLedger(null);
    const pass = await runCheapPass(items, ledger, ENV, { doFetch: f.doFetch, mem: null });
    expect(pass.byId.size).toBe(4);
    expect(pass.byId.get("p2")?.summary).toBe("ds p2");
    expect(f.ds.flat().sort()).toEqual(["p1", "p2", "p3", "p4"]);
    expect(pass.run.heldByLedger).toBe(0);
    // Second pass: all four are held by the ledger, nothing is asked.
    const again = await runCheapPass(items, ledger, ENV, { doFetch: f.doFetch, mem: null });
    expect(again.run.newRows).toBe(0);
    expect(passLine(again.run)).toContain("held=4");
    expect(passLine(pass.run)).toContain("deepseek=4");
    void BudgetGuard;
  });
});
