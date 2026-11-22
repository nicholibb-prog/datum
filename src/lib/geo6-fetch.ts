/**
 * geo6 test helpers: the DeepSeek lane is batched (one call per up to 20 rows).
 * `promptIds` reads the ids out of a batch prompt; `batchAnswer` turns a
 * per-id verdict into the JSON reply the model returns.
 */
export const VERDICT = JSON.stringify({ geo: "yes", category: "government", countries: ["GBR"], summary: "s" });

export function promptIds(init: RequestInit | undefined): string[] {
  const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: string }[] };
  const prompt = String(body.messages?.[0]?.content ?? "");
  const ids: string[] = [];
  for (const line of prompt.split("\n")) {
    if (!line.includes(" | ")) continue;
    const id = line.split(" | ")[0]?.trim() ?? "";
    if (id && id !== "id") ids.push(id);
  }
  return ids;
}

export function replyFor(ids: string[], verdict = VERDICT): Response {
  const row = JSON.parse(verdict) as Record<string, unknown>;
  const content = JSON.stringify({ rows: ids.map((id) => ({ id, ...row })) });
  return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: {} }), { status: 200 });
}

/**
 * Wrap a per-headline fake so it sees the batch: a single id is forwarded to
 * the fake (so refusal/error shapes still count), several ids get the verdict.
 */
export function wrapFetch(one: (url: string, init?: RequestInit) => Promise<Response>, state = { calls: 0 }) {
  const impl = async (url: string, init?: RequestInit): Promise<Response> => {
    state.calls += 1;
    const ids = promptIds(init);
    // One shape for every batch size: ask the per-headline fake once, then
    // carry its verdict (or its refusal/error, which has no JSON) to all ids.
    const single = await one(url, init);
    if (!single.ok) return single;
    const text = await single.text();
    let verdict = VERDICT;
    try {
      verdict = (JSON.parse(text) as { choices?: { message?: { content?: string } }[] }).choices?.[0]?.message?.content ?? VERDICT;
    } catch {
      verdict = VERDICT;
    }
    return replyFor(ids, verdict);
  };
  return impl as unknown as typeof fetch;
}
