import { describe, expect, it } from "vitest";

import { batchBody, batchPrompt, deepseekBatch, parseBatchReply, triageBatchMax } from "@/lib/deepseek-batch";
import { chatRequest } from "@/lib/deepseek";
import { promptIds, replyFor } from "@/lib/geo6-fetch";

const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `b${i}`, title: `Parliament approves budget ${i}`, outlet: "Wire" }));

const PAYLOAD = JSON.stringify({ geo: "yes", category: "politics", countries: ["GBR"], summary: "s" });

describe("geo6 batch triage: one call answers many rows", () => {
  it("round-trips every id through the prompt and the reply", () => {
    const batch = rows(7);
    const ids = promptIds({ body: JSON.stringify({ messages: [{ content: batchPrompt(batch) }] }) } as RequestInit);
    expect(ids).toEqual(batch.map((row) => row.id));
    const content = JSON.stringify({ rows: batch.map((row) => ({ id: row.id, ...JSON.parse(PAYLOAD) })) });
    const parsed = parseBatchReply(content, batch.map((row) => row.id));
    expect(parsed.size).toBe(7);
    expect(parsed.get("b3")?.classified).toBe(true);
  });

  it("ignores ids the desk did not ask about, and skips malformed rows", () => {
    const content = JSON.stringify({ rows: [{ id: "b0", ...JSON.parse(PAYLOAD) }, { id: "zzz", ...JSON.parse(PAYLOAD) }] });
    const parsed = parseBatchReply(content, ["b0", "b1"]);
    expect([...parsed.keys()]).toEqual(["b0"]);
    expect(parseBatchReply("no json here", ["b0"]).size).toBe(0);
  });

  it("clamps TRIAGE_BATCH_MAX and grows max_tokens with the batch", () => {
    expect(triageBatchMax({})).toBe(20);
    expect(triageBatchMax({ TRIAGE_BATCH_MAX: "200" })).toBe(40);
    expect(triageBatchMax({ TRIAGE_BATCH_MAX: "0" })).toBe(20);
    const body = JSON.parse(batchBody(chatRequest("x"), rows(20))) as { max_tokens: number };
    expect(body.max_tokens).toBeGreaterThan(250);
  });

  it("makes one HTTP call for a 20-row batch and returns a verdict per row", async () => {
    let calls = 0;
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      calls += 1;
      const ids = promptIds(init);
      expect(ids).toHaveLength(20);
      return replyFor(ids, PAYLOAD);
    }) as unknown as typeof fetch;
    const result = await deepseekBatch(rows(20), {}, fetchImpl);
    expect(calls).toBe(1);
    expect(result.ok).toBe(true);
    expect(result.byId.size).toBe(20);
  });

  it("reports a failed batch as ok:false with no answered ids", async () => {
    const down = (async () => new Response("nope", { status: 503 })) as unknown as typeof fetch;
    const failed = await deepseekBatch(rows(3), {}, down);
    expect(failed.ok).toBe(false);
    expect(failed.byId.size).toBe(0);
    const refused = (async () => new Response(JSON.stringify({ choices: [{ message: { content: "I can't help." } }] }), { status: 200 })) as unknown as typeof fetch;
    expect((await deepseekBatch(rows(3), {}, refused)).ok).toBe(false);
  });
});
