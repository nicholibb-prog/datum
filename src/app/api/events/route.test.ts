import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/events/route";
import { readSnapshot, snapshot } from "@/lib/cache";
// The cold-read shape assertion lives in src/lib/cold-read.test.ts (T01b):
// it is the known defect W05d fixes, not part of the green poll-route set.
import { resetDesk } from "@/lib/desk-store";
import { FEEDS } from "@/lib/feeds";

/**
 * G02 gap 1: `/api/events` and `readSnapshot` had zero executions. This is the
 * dashboard's poll target (SPEC.md:32): a projected snapshot, `no-store`, an
 * ETag from the content revision, and `stale: true` only when nothing
 * answered (SPEC.md:58).
 */
const previousSeed = process.env.DATUM_SEED;

function reset(): void {
  const bag = (globalThis as { __datum?: { timer?: ReturnType<typeof setInterval> } }).__datum;
  if (bag?.timer) clearInterval(bag.timer);
  delete (globalThis as { __datum?: unknown }).__datum;
  resetDesk();
  vi.unstubAllGlobals();
}

/**
 * Seed mode starts a publish on the first warm, and that publish's flight
 * resolves `void`, not a Snapshot. Wait for it to land so the route tests
 * measure a settled desk; the cold-read race itself is asserted below.
 */
async function settledDesk(): Promise<void> {
  await readSnapshot();
  for (let tick = 0; tick < 500; tick += 1) {
    const store = (globalThis as { __datumDesk?: { flight: unknown } }).__datumDesk;
    if (!store?.flight) break;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  await readSnapshot();
}

beforeEach(() => {
  reset();
  process.env.DATUM_SEED = "1";
});

afterEach(() => {
  reset();
  if (previousSeed === undefined) delete process.env.DATUM_SEED;
  else process.env.DATUM_SEED = previousSeed;
});

function poll(headers: Record<string, string> = {}): Request {
  return new Request("http://127.0.0.1:43123/api/events", { headers });
}

describe("GET /api/events (SPEC.md:32,58)", () => {
  it("returns the projected snapshot with no-store and a content revision", async () => {
    await settledDesk();
    const response = await GET(poll());
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("etag")).toMatch(/^".+"$/);

    const body = (await response.json()) as Record<string, unknown>;
    expect(Array.isArray(body.events)).toBe(true);
    expect((body.events as unknown[]).length).toBeGreaterThan(0);
    const first = (body.events as Record<string, unknown>[])[0]!;
    expect(typeof first.title).toBe("string");
    expect(typeof first.url).toBe("string");
    expect(typeof first.seenAt).toBe("string");
    expect(typeof body.revision).toBe("string");
    expect(typeof body.generatedAt).toBe("number");
    // The wire projection drops server-only fields (items 65/66, B5/83).
    expect(body.deskOf).toBeUndefined();
    expect(body.summaries).toBeUndefined();
    expect((body.ledger as { records: unknown[] }).records).toEqual([]);
  });

  it("reports a seeded desk as answered, not stale and not partial", async () => {
    await settledDesk();
    const body = (await (await GET(poll())).json()) as Record<string, unknown>;
    expect(body.stale).toBe(false);
    expect(body.partial).toBe(false);
    expect(body.synthetic).toBe(true);
    const feeds = body.feeds as { id: string; ok: boolean }[];
    expect(feeds.some((feed) => feed.id === "gdelt")).toBe(true);
    expect(feeds.every((feed) => feed.ok)).toBe(true);
  });

  it("answers 304 with no body when If-None-Match carries the current revision", async () => {
    await settledDesk();
    const first = await GET(poll());
    const etag = first.headers.get("etag")!;
    await first.text();

    const second = await GET(poll({ "if-none-match": `W/${etag}` }));
    expect(second.status).toBe(304);
    expect(second.headers.get("cache-control")).toBe("no-store");
    expect(await second.text()).toBe("");
  });

  it("never calls fetch (no model, no feed) on a seeded request path", async () => {
    await settledDesk();
    const fetchSpy = vi.fn(async () => {
      throw new Error("the request path must not fetch");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const response = await GET(poll());
    expect(response.status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("readSnapshot stale/partial semantics (SPEC.md:58)", () => {
  it("is stale only when nothing answered, and says which feeds are pending", async () => {
    const now = Date.now();
    const cold = await snapshot(now);
    expect(cold.events).toEqual([]);
    expect(cold.stale).toBe(true);
    expect(cold.partial).toBe(false);
    expect(cold.phase).toBe("fetching");
    expect(cold.pending.length).toBeGreaterThan(0);
    expect(typeof cold.revision).toBe("string");
    expect(cold.generatedAt).toBe(now);
  });

  it("is partial, not stale, when one feed answered and another failed", async () => {
    const now = Date.now();
    await snapshot(now);
    const bag = (globalThis as unknown as {
      __datum: { slots: Map<string, { items: unknown[]; fetchedAt: number | null; nextAt: number; error: string | null; etag: string | null; modified: string | null }> };
    }).__datum;
    const ok = FEEDS[0]!;
    const failed = FEEDS[1]!;
    bag.slots.set(ok.id, { items: [], fetchedAt: now, nextAt: now + ok.intervalMs, error: null, etag: null, modified: null });
    bag.slots.set(failed.id, { items: [], fetchedAt: now, nextAt: now + failed.intervalMs, error: "429", etag: null, modified: null });

    const part = await snapshot(now);
    expect(part.stale).toBe(false);
    expect(part.partial).toBe(true);
    const failedHealth = part.feeds.find((feed) => feed.id === failed.id);
    expect(failedHealth?.error).toBe("429");
    expect(failedHealth?.ok).toBe(true);
  });

  it("is neither stale nor partial when the answering feeds carry no error", async () => {
    const now = Date.now();
    await snapshot(now);
    const bag = (globalThis as unknown as {
      __datum: { slots: Map<string, { items: unknown[]; fetchedAt: number | null; nextAt: number; error: string | null; etag: string | null; modified: string | null }> };
    }).__datum;
    for (const feed of FEEDS.slice(0, 2)) {
      bag.slots.set(feed.id, { items: [], fetchedAt: now, nextAt: now + feed.intervalMs, error: null, etag: null, modified: null });
    }
    const healthy = await snapshot(now);
    expect(healthy.stale).toBe(false);
    expect(healthy.partial).toBe(false);
  });
});
