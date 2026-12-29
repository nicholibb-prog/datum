import { expect, it } from "vitest";

import { BudgetGuard } from "@/lib/triage-budget";
import { runTriageLane } from "@/lib/triage-lane-run";
import { TriageLedger } from "@/lib/triage-ledger";

const OK_MEM = { totalKb: 1_000_000, availableKb: 400_000 };
const ENV = { DATUM_DIR: "/nonexistent-datum", OKKIN_BATCH_SIZE: "4", OKKIN_COOLDOWN_MS: "0", CREW_BRIDGE_TOKEN: "test-key", OLLAMA_HOST: "127.0.0.1:11434" };

it("reports a spent budget before any row needs the cloud", async () => {
  const doFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/tags")) return Response.json({ models: [{ name: "okkin-lite:latest", parameter_size: "9.0B" }] });
    if (url.endsWith("/api/generate")) return Response.json({ response: JSON.stringify({ lanes: { a: "other" } }) });
    return new Response("no", { status: 404 });
  }) as unknown as typeof fetch;
  const morning = Date.UTC(2026, 10, 21, 16, 0);
  const budget = new BudgetGuard(null, 0.1);
  budget.settle(budget.reserve(0.1, morning)!, 0.1);
  const run = await runTriageLane([{ id: "a", title: "calm", outlet: "BBC" }], {
    env: ENV,
    ledger: new TriageLedger(null),
    mem: OK_MEM,
    doFetch,
    budget,
    now: morning + 60_000,
  });
  expect(run.cloud.budgetSpent).toBe(true);
  expect(run.cloud.failure).toBeNull();
  expect(run.sortedLocally).toBe(1);
  expect(run.cloudAnswered).toBe(0);
});
