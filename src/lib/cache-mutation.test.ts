import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { zipSync, strToU8 } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  boundMap,
  boundRecord,
  feedHealthOk,
  feedPollChanges,
  hasTriageWork,
  ledgerLine,
  ledgerNow,
  pruneRecord,
  pruneSet,
  pruneSideTables,
  readPageSnapshot,
  readSnapshot,
  startOkkinPass,
  testFeedRev,
  testRefreshDue,
  testRefreshFeed,
  triageLedgerPath,
  triageMapForTest,
  triagePassDue,
  triagePaused,
  triageStatus,
  warmDesk,
} from "@/lib/cache";
import { resetDesk } from "@/lib/desk-store";
import { FEEDS, GDELT_INDEX } from "@/lib/feeds";
import { freshStore } from "@/lib/freshness-store";
import { METRICS_WINDOW_MS } from "@/lib/log-line";
import { splitBag } from "@/lib/split-calls";
import type { Triage } from "@/lib/okkin";
import { TriageLedger } from "@/lib/triage-ledger";

/** The parts of the process bag these tests write and read back. */
interface TestBag {
  slots: Map<string, { nextAt: number } & Record<string, unknown>>;
  hosts: Map<string, unknown>;
  inflight: Set<string>;
  deskOf: unknown[];
  okkinAnnotations: Record<string, unknown>;
  okkinSummaries: Record<string, string>;
  okkinCalls: Record<string, unknown>;
  okkinQueue: Record<string, string>;
  okkinTried: Set<string>;
  pins: { url: string }[];
  gdeltSeen: Set<string>;
  gdeltFile: string | null;
  gdeltFetchedAt: number | null;
  gdeltError: string | null;
  gdeltNextAt: number;
  logMetrics: { at: number; polls: number; refreshes: number; errors: number; latencies: number[] };
  fetchBudget: unknown;
  backfill: Promise<void> | null;
  triage: TriageLedger;
  okkin: unknown;
  okkinFlight: Promise<void> | null;
  okkinAnnotationsAt: number;
  okkinIdle: boolean;
  okkinDrain: boolean;
  pollChanges: Map<string, { added: number; removed: number }>;
  ledger: unknown;
}

const MIN = 60_000;
const HOUR = 3_600_000;

function reset(): void {
  const bag = (globalThis as { __datum?: { timer?: ReturnType<typeof setInterval> } }).__datum;
  if (bag?.timer) clearInterval(bag.timer);
  delete (globalThis as { __datum?: unknown }).__datum;
  delete (globalThis as { __datumFresh?: unknown }).__datumFresh;
  resetDesk();
  const store = splitBag();
  store.calls = [];
  store.callsById.clear();
  store.queue.clear();
}

function state(): TestBag {
  ledgerNow();
  return (globalThis as { __datum?: TestBag }).__datum!;
}

function page(titles: string[], published: string, base = "https://matrix.test"): string {
  const items = titles
    .map(
      (title, index) =>
        `<item><title>${title}</title><link>${base}/${index}-${encodeURIComponent(title)}</link><pubDate>${published}</pubDate></item>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>Matrix</title>${items}</channel></rss>`;
}

const BBC = FEEDS.find((feed) => feed.id === "bbc")!;

function onlyDue(feedId: string | null, now: number): void {
  const bag = state();
  for (const feed of FEEDS) {
    const slot = bag.slots.get(feed.id)!;
    bag.slots.set(feed.id, { ...slot, nextAt: feed.id === feedId ? now : now + HOUR });
  }
  bag.gdeltNextAt = now + HOUR;
}

beforeEach(reset);
afterEach(() => {
  reset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.DATUM_METRICS;
  delete process.env.ENSEMBLE_TRIAGE;
  delete process.env.TRIAGE_PRIMARY_LANE;
  delete process.env.OKKIN_RAM_LIMIT_PCT;
  delete process.env.OKKIN_COOLDOWN_MS;
  delete process.env.TRIAGE_PASS_INTERVAL_MS;
});

describe("cache: side-table pruning", () => {
  it("prunes every side table to the ids the desk still holds", () => {
    const bag = state();
    bag.deskOf = [{ id: "ev1", url: "https://e.org/ev1", sources: [{ url: "https://e.org/src1" }] }];
    bag.okkinAnnotations = { ev1: {}, "https://e.org/ev1": {}, "https://e.org/src1": {}, gone: {} };
    bag.okkinSummaries = { ev1: "s", gone: "x" };
    bag.okkinCalls = { ev1: {}, gone: {} };
    bag.okkinQueue = { ev1: "private", gone: "private" };
    bag.okkinTried = new Set(["ev1", "gone"]);
    bag.gdeltSeen = new Set(["a", "b", "c", "d", "e"]);
    freshStore().aliases = new Map([
      ["https://e.org/ev1", "https://raw.test/1"],
      ["https://gone.test/canon", "https://gone.test/raw"],
      ["https://gone.test/canon2", "https://e.org/src1"],
    ]);

    const removed = pruneSideTables();
    // annotations, summaries, calls and queue each drop "gone" (4), and one
    // alias is history (1). The gdelt prune is not added to the count.
    expect(removed).toBe(5);
    expect(bag.okkinAnnotations).toEqual({ ev1: {}, "https://e.org/ev1": {}, "https://e.org/src1": {} });
    expect(bag.okkinSummaries).toEqual({ ev1: "s" });
    expect(bag.okkinCalls).toEqual({ ev1: {} });
    expect(bag.okkinQueue).toEqual({ ev1: "private" });
    expect([...bag.okkinTried]).toEqual(["ev1"]);
    expect([...bag.gdeltSeen]).toEqual(["d", "e"]);
    expect([...freshStore().aliases!.keys()]).toEqual(["https://e.org/ev1", "https://gone.test/canon2"]);
  });

  it("keeps a small gdelt set and works without an alias map", () => {
    const bag = state();
    bag.deskOf = [];
    bag.okkinAnnotations = { gone: 1 };
    bag.okkinSummaries = {};
    bag.okkinCalls = {};
    bag.okkinQueue = {};
    bag.okkinTried = new Set();
    bag.gdeltSeen = new Set(["only"]);
    expect(pruneSideTables()).toBe(1);
    expect([...bag.gdeltSeen]).toEqual(["only"]);
  });

  it("does nothing when every side table is empty", () => {
    const bag = state();
    bag.deskOf = [];
    bag.okkinAnnotations = {};
    bag.okkinSummaries = {};
    bag.okkinCalls = {};
    bag.okkinQueue = {};
    bag.okkinTried = new Set();
    bag.gdeltSeen = new Set();
    expect(pruneSideTables()).toBe(0);
  });

  it("prunes records and sets without touching kept keys", () => {
    expect(pruneRecord({}, new Set())).toBe(0);
    const record = { a: 1 };
    expect(pruneRecord(record, new Set(["a"]))).toBe(0);
    expect(record).toEqual({ a: 1 });
    const set = new Set(["a"]);
    expect(pruneSet(set, new Set(["a"]))).toBe(0);
    const bounded = { a: 1, b: 2 };
    expect(boundRecord(bounded, 10)).toBe(bounded);
    const map = new Map([["a", 1]]);
    boundMap(map, 10);
    expect([...map.keys()]).toEqual(["a"]);
  });
});

describe("cache: triage ledger path and pause marker", () => {
  it("prefers TRIAGE_LEDGER_FILE and falls back to DATUM_DIR then cwd", () => {
    expect(triageLedgerPath({ TRIAGE_LEDGER_FILE: "  /tmp/x.jsonl " })).toBe("/tmp/x.jsonl");
    expect(triageLedgerPath({ TRIAGE_LEDGER_FILE: "   ", DATUM_DIR: " /tmp/d " })).toBe("/tmp/d/data/triage-ledger.jsonl");
    expect(triageLedgerPath({ DATUM_DIR: "   " })).toBe(`${process.cwd()}/data/triage-ledger.jsonl`);
  });

  it("pauses when the operator marker exists in DATUM_DIR", () => {
    const dir = mkdtempSync(join(tmpdir(), "datum-pause-"));
    try {
      expect(triagePaused({ DATUM_DIR: dir })).toBe(false);
      mkdirSync(join(dir, "data"), { recursive: true });
      writeFileSync(join(dir, "data", "OKKIN_PAUSE"), "");
      expect(triagePaused({ DATUM_DIR: dir })).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("cache: ledger line", () => {
  it("sorts reasons by count and names unlisted rows", () => {
    expect(
      ledgerLine({
        ingested: 3,
        shown: 1,
        duplicates: 1,
        rejected: 1,
        reconciled: true,
        byReason: { b: 2, a: 5 },
        byReasonRowsUnlisted: 4,
        records: [],
      }),
    ).toBe("datum ledger ingested=3 shown=1 duplicates=1 rejected=1 reconciled=true reasons[a=5 b=2] unlisted=4");
  });

  it("omits the unlisted suffix when every row is listed", () => {
    const line = ledgerLine({
      ingested: 1,
      shown: 1,
      duplicates: 0,
      rejected: 0,
      reconciled: true,
      byReason: {},
      byReasonRowsUnlisted: 0,
      records: [],
    });
    expect(line.endsWith("reasons[]")).toBe(true);
    expect(line).not.toContain("unlisted");
  });
});

describe("cache: feed health boundary", () => {
  const now = Date.parse("2026-11-26T12:00:00Z");

  it("uses the longer of 15 minutes and twice the interval", () => {
    const slow = { intervalMs: 30 * MIN };
    expect(feedHealthOk({ fetchedAt: now - 60 * MIN + 1, error: "timeout" }, slow, now)).toBe(true);
    expect(feedHealthOk({ fetchedAt: now - 60 * MIN, error: "timeout" }, slow, now)).toBe(false);
    const fast = { intervalMs: MIN };
    expect(feedHealthOk({ fetchedAt: now - 15 * MIN + 1, error: "429" }, fast, now)).toBe(true);
    expect(feedHealthOk({ fetchedAt: now - 15 * MIN, error: "429" }, fast, now)).toBe(false);
  });
});

describe("cache: triage map memo", () => {
  const triage = { geo: "yes", category: "conflict", countries: ["UKR"], summary: "s", classified: true } as Triage;
  const rule = { ...triage, classified: false };

  it("returns no calls without annotations", () => {
    expect(triageMapForTest({ okkinAnnotations: {} }).size).toBe(0);
  });

  it("maps annotated keys and their raw aliases", () => {
    freshStore().aliases = new Map([["https://canon.test/a", "https://raw.test/a"]]);
    const map = triageMapForTest({ okkinAnnotations: { "https://canon.test/a": triage, "https://canon.test/b": rule } });
    expect(map.get("https://canon.test/a")).toBe("okkin");
    expect(map.get("https://raw.test/a")).toBe("okkin");
    expect(map.get("https://canon.test/b")).toBe("rules");
  });

  it("reuses the memo while the annotation object is unchanged", () => {
    const memo: { triage?: { entries: number; at: number | undefined; map: Map<string, string> } } = {};
    const bag = { okkinAnnotations: { a: triage }, okkinAnnotationsAt: 1 };
    const first = triageMapForTest(bag, memo as never);
    const second = triageMapForTest(bag, memo as never);
    expect(second).toBe(first);
    expect(memo.triage?.entries).toBe(1);
    // A changed annotation stamp invalidates the memo.
    const third = triageMapForTest({ okkinAnnotations: { a: triage }, okkinAnnotationsAt: 2 }, memo as never);
    expect(third).not.toBe(first);
  });
});

describe("cache: scheduler predicates", () => {
  const now = 1_000_000_000_000;

  it("is due once per interval and never when paused", () => {
    expect(triagePassDue({ triagePassAt: undefined } as never, now)).toBe(true);
    expect(triagePassDue({ triagePassAt: now } as never, now + 2 * MIN)).toBe(false);
    // t2799u: the default cadence is one bounded pass every 2 h (1 min slack).
    expect(triagePassDue({ triagePassAt: now } as never, now + 3 * MIN)).toBe(false);
    expect(triagePassDue({ triagePassAt: now } as never, now + 119 * MIN)).toBe(true);
    expect(triagePassDue({ triagePassAt: now } as never, now + MIN, { TRIAGE_PASS_INTERVAL_MS: String(MIN) })).toBe(true);
  });

  it("reports work for an untried desk row", () => {
    expect(hasTriageWork({ deskOf: [{ id: "a" }], okkinTried: new Set(), triage: undefined } as never, now)).toBe(true);
    expect(hasTriageWork({ deskOf: [{ id: "a" }], okkinTried: new Set(["a"]), triage: undefined } as never, now)).toBe(false);
    expect(
      hasTriageWork({ deskOf: [{ id: "a" }], okkinTried: new Set(), triage: { holdOff: () => true } } as never, now),
    ).toBe(false);
    expect(
      hasTriageWork({ deskOf: [{ id: "a" }], okkinTried: new Set(), triage: { holdOff: () => false } } as never, now),
    ).toBe(true);
    expect(hasTriageWork({ deskOf: [], okkinTried: new Set() } as never, now)).toBe(false);
  });
});

describe("cache: metrics line", () => {
  it("prints one JSON metrics line per window and resets the counters", () => {
    process.env.DATUM_METRICS = "1";
    const now = Date.now();
    const bag = state();
    bag.logMetrics = { at: now - METRICS_WINDOW_MS - 1, polls: 3, refreshes: 2, errors: 1, latencies: [10, 20] };
    onlyDue(null, now);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    warmDesk("boot");
    const line = log.mock.calls.map((call) => String(call[0])).find((text) => text.includes('"kind":"metrics"'));
    expect(line).toBeDefined();
    expect(JSON.parse(line!)).toMatchObject({ kind: "metrics", polls: 3, refreshes: 2, errors: 1, p95LatencyMs: 20 });
    expect(bag.logMetrics).toMatchObject({ polls: 0, refreshes: 0, errors: 0, latencies: [] });
  });

  it("prints nothing before the window has elapsed or when disabled", () => {
    const now = Date.now();
    const bag = state();
    bag.logMetrics = { at: now, polls: 1, refreshes: 1, errors: 0, latencies: [] };
    onlyDue(null, now);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    process.env.DATUM_METRICS = "1";
    warmDesk("boot");
    expect(log.mock.calls.some((call) => String(call[0]).includes('"kind":"metrics"'))).toBe(false);
    delete process.env.DATUM_METRICS;
    bag.logMetrics = { at: now - METRICS_WINDOW_MS - 1, polls: 1, refreshes: 1, errors: 0, latencies: [] };
    warmDesk("request");
    expect(log.mock.calls.some((call) => String(call[0]).includes('"kind":"metrics"'))).toBe(false);
  });
});

describe("cache: refresh paths", () => {
  it("keeps the content revision when a poll returns the same items", async () => {
    const now = Date.parse("2026-11-26T12:00:00Z");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(page(["Kyiv port reopens"], new Date(now - HOUR).toUTCString()), { status: 200 })));
    await testRefreshFeed(BBC, now);
    const rev = testFeedRev(BBC.id);
    await testRefreshFeed(BBC, now + MIN, true);
    expect(testFeedRev(BBC.id)).toBe(rev);
    // A different stamp is new content and bumps the revision.
    vi.stubGlobal("fetch", vi.fn(async () => new Response(page(["Kyiv port reopens"], new Date(now - 30 * MIN).toUTCString()), { status: 200 })));
    await testRefreshFeed(BBC, now + 2 * MIN, true);
    expect(testFeedRev(BBC.id)).toBe(rev + 1);
  });

  it("records alias maps and unstable feed stamps", async () => {
    const now = Date.parse("2026-11-26T12:00:00Z");
    const url = "https://matrix.test/story";
    const body = (published: string) =>
      `<?xml version="1.0"?><rss version="2.0"><channel><item><title>Story one</title><link>${url}</link><pubDate>${published}</pubDate></item></channel></rss>`;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body(new Date(now - HOUR).toUTCString()), { status: 200 })));
    await testRefreshFeed(BBC, now);
    expect(freshStore().aliases?.get("https://matrix.test/story")).toBe(url);
    expect(freshStore().unstable ?? 0).toBe(0);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body(new Date(now - 30 * MIN).toUTCString()), { status: 200 })));
    await testRefreshFeed(BBC, now + MIN, true);
    expect(freshStore().unstable).toBe(1);
    expect(freshStore().unstableIds?.has(url)).toBe(true);
    // A third move is counted once per row, not once per poll.
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body(new Date(now - 15 * MIN).toUTCString()), { status: 200 })));
    await testRefreshFeed(BBC, now + 2 * MIN, true);
    expect(freshStore().unstable).toBe(1);
  });

  it("does not overwrite an alias that is already known", async () => {
    const now = Date.parse("2026-11-26T12:00:00Z");
    const canonical = "https://matrix.test/alias";
    freshStore().aliases = new Map([[canonical, "https://old.test/first"]]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(page(["Aliased story"], new Date(now - HOUR).toUTCString(), "https://www.matrix.test"), { status: 200 })));
    await testRefreshFeed(BBC, now);
    expect(freshStore().aliases?.get(canonical)).toBe("https://old.test/first");
  });

  it("holds a feed whose hourly fetch budget is spent and logs it once", async () => {
    const now = Date.parse("2026-11-26T12:00:00Z");
    const bag = state();
    bag.fetchBudget = { hits: new Map([[BBC.id, Array.from({ length: 120 }, () => now)]]), hourStart: now };
    const fetchSpy = vi.fn(async () => new Response(page(["x"], new Date(now).toUTCString()), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const slot = await testRefreshFeed(BBC, now);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(slot.items).toHaveLength(0);
    expect(error.mock.calls.filter((call) => String(call[0]).includes("fetching too often"))).toHaveLength(1);
    await testRefreshFeed(BBC, now + 1, true);
    expect(error.mock.calls.filter((call) => String(call[0]).includes("fetching too often"))).toHaveLength(1);
  });

  it("reports a host that is already fetching as a network error without a request", async () => {
    const now = Date.parse("2026-11-26T12:00:00Z");
    const bag = state();
    onlyDue(BBC.id, now);
    bag.inflight = new Set([new URL(BBC.url).host]);
    const fetchSpy = vi.fn(async () => new Response("", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await testRefreshDue(now);
    expect(fetchSpy).not.toHaveBeenCalled();
    const slot = bag.slots.get(BBC.id)!;
    expect(slot.nextAt).toBe(now + 400);
    expect(slot.error).toBeNull();
  });

  it("honours a host backoff before making a request", async () => {
    const now = Date.parse("2026-11-26T12:00:00Z");
    const bag = state();
    onlyDue(BBC.id, now);
    bag.hosts = new Map([[new URL(BBC.url).host, { failures: 1, until: now + 5_000 }]]);
    const fetchSpy = vi.fn(async () => new Response("", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await testRefreshDue(now);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(bag.slots.get(BBC.id)!.nextAt).toBe(now + 5_000);
  });

  it("backs a host off on a 429 with Retry-After", async () => {
    const now = Date.parse("2026-11-26T12:00:00Z");
    const fetchSpy = vi.fn(async () => new Response("busy", { status: 429, headers: { "retry-after": "120" } }));
    vi.stubGlobal("fetch", fetchSpy);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const slot = await testRefreshFeed(BBC, now);
    expect(slot.error).toBe("429");
    expect(slot.nextAt).toBe(now + 120_000);
  });

  it("adopts a validator from a 304 only when the slot has none", async () => {
    const now = Date.parse("2026-11-26T12:00:00Z");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 304, headers: { etag: '"fresh"' } })));
    const first = await testRefreshFeed(BBC, now);
    expect(first.error).toBeNull();
    expect(first.etag).toBe('"fresh"');
    expect(first.fetchedAt).toBe(now);
    // An existing validator wins; a 304 must not replace the body we hold.
    const bag = state();
    bag.slots.set(BBC.id, { ...bag.slots.get(BBC.id)!, etag: '"held"' });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 304, headers: { etag: '"other"' } })));
    const second = await testRefreshFeed(BBC, now + MIN, true);
    expect(second.etag).toBe('"held"');
  });
});

describe("cache: GDELT intake", () => {
  function exportRow(url: string, eventId = "ev1"): string {
    const cols = Array.from({ length: 61 }, () => "");
    cols[0] = eventId;
    cols[51] = "3"; // geoType
    cols[52] = "Kyiv"; // name
    cols[53] = "UP"; // fips
    cols[54] = "Kiev"; // adm1
    cols[56] = "50.45"; // lat
    cols[57] = "30.52"; // lon
    cols[59] = "20261126120000"; // addedAt
    cols[60] = url;
    return cols.join("\t");
  }

  function zip(name: string, text: string): Blob {
    // A Blob, not the raw Uint8Array: `fflate` returns `Uint8Array<ArrayBufferLike>`
    // and `BodyInit` requires an `ArrayBufferView<ArrayBuffer>`. The value only
    // ever goes straight into `new Response(...)`, so a Blob is the simplest
    // type-correct carrier.
    return new Blob([zipSync({ [name]: strToU8(text) })]);
  }

  function stubGdelt(routes: Record<string, Response | (() => Response)>): ReturnType<typeof vi.fn> {
    const spy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const route = routes[url];
      if (!route) return new Response("missing", { status: 404 });
      return typeof route === "function" ? route() : route;
    });
    vi.stubGlobal("fetch", spy);
    return spy;
  }

  it("ingests the export and mention files into pins", async () => {
    const now = Date.parse("2026-11-26T12:30:00Z");
    const exportUrl = "https://gdelt.test/export.zip";
    const mentionUrl = "https://gdelt.test/mentions.zip";
    const index = `1 ${exportUrl}\n2 ${mentionUrl}`;
    stubGdelt({
      [GDELT_INDEX]: new Response(index, { status: 200 }),
      [exportUrl]: new Response(zip("export.csv", exportRow("https://example.test/pin-a")), { status: 200 }),
      [mentionUrl]: new Response(zip("mentions.csv", "ev1\t1\t2\t3\t4\thttps://example.test/pin-b\n"), { status: 200 }),
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    onlyDue(null, now);
    const bag = state();
    bag.gdeltNextAt = now;
    await testRefreshDue(now);
    expect(bag.gdeltFile).toBe(exportUrl);
    expect(bag.gdeltFetchedAt).toBe(now);
    expect(bag.gdeltError).toBeNull();
    expect(bag.gdeltSeen.has(exportUrl)).toBe(true);
    expect(bag.pins.map((pin: { url: string }) => pin.url).sort()).toEqual([
      "https://example.test/pin-a",
      "https://example.test/pin-b",
    ]);
  });

  it("treats a 404 export as seen and does not error", async () => {
    const now = Date.parse("2026-11-26T12:30:00Z");
    const exportUrl = "https://gdelt.test/missing.zip";
    const index = `1 ${exportUrl}\n2 https://gdelt.test/m.zip`;
    stubGdelt({ [GDELT_INDEX]: new Response(index, { status: 200 }), [exportUrl]: new Response("", { status: 404 }) });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    onlyDue(null, now);
    const bag = state();
    bag.gdeltNextAt = now;
    await testRefreshDue(now);
    expect(bag.gdeltSeen.has(exportUrl)).toBe(true);
    expect(bag.gdeltError).toBeNull();
    expect(bag.gdeltFile).toBe(exportUrl);
  });

  it("names a 5xx index as an error and backs off", async () => {
    const now = Date.parse("2026-11-26T12:30:00Z");
    stubGdelt({ [GDELT_INDEX]: new Response("nope", { status: 500 }) });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    onlyDue(null, now);
    const bag = state();
    bag.gdeltNextAt = now;
    await testRefreshDue(now);
    expect(bag.gdeltError).toBe("500");
    expect(bag.gdeltNextAt).toBeGreaterThanOrEqual(now + 15 * MIN);
  });

  it("keeps a network failure unnamed when the host gate holds the index", async () => {
    const now = Date.parse("2026-11-26T12:30:00Z");
    const fetchSpy = stubGdelt({});
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    onlyDue(null, now);
    const bag = state();
    bag.gdeltNextAt = now;
    bag.gdeltError = "old";
    bag.hosts = new Map([[new URL(GDELT_INDEX).host, { failures: 1, until: now + 5_000 }]]);
    await testRefreshDue(now);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(bag.gdeltError).toBe("old");
    expect(bag.gdeltNextAt).toBe(now + 5_000);
  });

  it("honours a 429 retry on the index", async () => {
    const now = Date.parse("2026-11-26T12:30:00Z");
    stubGdelt({ [GDELT_INDEX]: new Response("", { status: 429, headers: { "retry-after": "60" } }) });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    onlyDue(null, now);
    const bag = state();
    bag.gdeltNextAt = now;
    await testRefreshDue(now);
    expect(bag.gdeltError).toBe("429");
    expect(bag.gdeltNextAt).toBe(now + 60_000);
  });

  it("rejects an index without both files and an empty zip", async () => {
    const now = Date.parse("2026-11-26T12:30:00Z");
    stubGdelt({ [GDELT_INDEX]: new Response("only-one-url", { status: 200 }) });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    onlyDue(null, now);
    const bag = state();
    bag.gdeltNextAt = now;
    await testRefreshDue(now);
    expect(bag.gdeltError).toBe("index");

    const exportUrl = "https://gdelt.test/empty.zip";
    stubGdelt({
      [GDELT_INDEX]: new Response(`1 ${exportUrl}\n2 https://gdelt.test/m.zip`, { status: 200 }),
      [exportUrl]: new Response(zipSync({}), { status: 200 }),
    });
    bag.gdeltNextAt = now;
    await testRefreshDue(now);
    expect(bag.gdeltError).toBe("empty zip");
  });

  it("backfills the previous quarter-hours once, skipping a missing file", async () => {
    const now = Date.parse("2026-11-26T12:30:00Z");
    const exportUrl = "https://data.gdeltproject.org/gdeltv2/20261126120000.export.CSV.zip";
    const mentionUrl = "https://gdelt.test/m.zip";
    stubGdelt({
      [GDELT_INDEX]: new Response(`1 ${exportUrl}\n2 ${mentionUrl}`, { status: 200 }),
      [exportUrl]: new Response(zip("export.csv", exportRow("https://example.test/pin-a")), { status: 200 }),
      [mentionUrl]: new Response("", { status: 404 }),
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    onlyDue(null, now);
    const bag = state();
    // The backfill sleeps 400 ms between files; fake only that timer so the
    // test drives the loop instead of waiting six seconds.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    bag.gdeltNextAt = now;
    await testRefreshDue(now);
    // The second index read while the backfill is still running starts no
    // second loop.
    bag.gdeltNextAt = now;
    await testRefreshDue(now);
    const running = bag.backfill;
    for (let step = 0; step < 20 && bag.backfill; step += 1) await vi.advanceTimersByTimeAsync(400);
    await running;
    const backfilled = [...bag.gdeltSeen].filter((url: string) => url.includes("data.gdeltproject.org/gdeltv2/"));
    expect(backfilled).toContain("https://data.gdeltproject.org/gdeltv2/20261126114500.export.CSV.zip");
    expect(backfilled).toContain("https://data.gdeltproject.org/gdeltv2/20261126081500.export.CSV.zip");
    expect(backfilled).toHaveLength(17);
  }, 30_000);
});

describe("cache: cheap pass wiring", () => {
  it("runs the local lane, stores the answers, prunes history and publishes", async () => {
    process.env.ENSEMBLE_TRIAGE = "on";
    process.env.TRIAGE_PRIMARY_LANE = "okkin";
    process.env.OKKIN_RAM_LIMIT_PCT = "100";
    process.env.OKKIN_COOLDOWN_MS = "0";
    const now = Date.now();
    const bag = state();
    bag.triage = new TriageLedger(null);
    bag.deskOf = [{ id: "p1", url: "https://e.org/p1", title: "Minister called at +1 555 010 9999", outlet: "Wire", sources: [] }];
    bag.okkinAnnotations = { gone: { geo: "yes", category: "war", countries: [], summary: "old", classified: true } };
    const doFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/tags")) {
        return Response.json({ models: [{ name: "okkin-lite:latest", details: { parameter_size: "9.0B" } }] });
      }
      if (url.endsWith("/api/generate")) {
        const prompt = (JSON.parse(String(init?.body ?? "{}")) as { prompt: string }).prompt;
        const ids = prompt.split("\n").filter((line) => /^\d+ \| /.test(line)).map((line) => `p${line.split(" | ")[0]!}`);
        const lanes: Record<string, string> = {};
        for (const id of ids) lanes[id] = "other";
        return Response.json({ response: JSON.stringify({ lanes }) });
      }
      return new Response("no", { status: 404 });
    });
    vi.stubGlobal("fetch", doFetch);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    onlyDue(null, now);
    warmDesk("boot");
    const flight = bag.okkinFlight;
    expect(flight).toBeTruthy();
    await flight;
    expect(bag.okkinAnnotations.p1).toBeDefined();
    expect(bag.okkinAnnotations.gone).toBeUndefined();
    expect(bag.okkinAnnotationsAt).toBeGreaterThanOrEqual(1);
    expect(bag.okkin).toMatchObject({ ran: true, classified: 1, unclassified: 0 });
    expect(bag.okkinIdle).toBe(true);
    expect(bag.okkinDrain).toBe(false);
    const lines = error.mock.calls.map((call) => String(call[0]));
    expect(lines.some((line) => line.startsWith("datum cheap pass"))).toBe(true);
    expect(lines.some((line) => line.includes("side tables pruned 1 entries"))).toBe(true);
  });

});

describe("cache: snapshot surface", () => {
  it("labels pending feeds until they answer", async () => {
    const now = Date.parse("2026-11-26T12:30:00Z");
    const bag = state();
    for (const feed of FEEDS) {
      bag.slots.set(feed.id, { ...bag.slots.get(feed.id)!, fetchedAt: null, error: null, items: [], nextAt: now + HOUR });
    }
    bag.gdeltFetchedAt = null;
    bag.gdeltError = null;
    bag.gdeltNextAt = now + HOUR;
    const snap = await readSnapshot(now);
    expect(snap.pending).toContain("GDELT places");
    expect(snap.pending.length).toBeGreaterThan(1);
  });

  it("reports poll churn, the ledger and the triage status", () => {
    const bag = state();
    bag.pollChanges = new Map([["bbc", { added: 2, removed: 1 }]]);
    expect(feedPollChanges()).toEqual({ bbc: { added: 2, removed: 1 } });
    bag.ledger = {
      ingested: 1,
      shown: 1,
      duplicates: 0,
      rejected: 0,
      reconciled: true,
      byReason: {},
      byReasonRowsUnlisted: 0,
      records: [],
    };
    expect(ledgerNow()).toBe(bag.ledger);
    bag.deskOf = [{ id: "a" }];
    bag.okkinTried = new Set();
    bag.triage = { holdOff: () => false, counts: () => ({ done: 1, trying: 0, awaiting: 0, exhausted: 0 }) } as never;
    bag.okkin = null;
    const status = triageStatus(Date.now());
    expect(status.deskRows).toBe(1);
    expect(status.tried).toBe(0);
    expect(status.hasWork).toBe(true);
    expect(status.inFlight).toBe(false);
    expect(status.ledger).toEqual({ done: 1, trying: 0, awaiting: 0, exhausted: 0 });
    expect(status.lastPass).toBeNull();
  });

  it("serves the warm desk at once instead of waiting on a cold budget", async () => {
    const now = Date.parse("2026-11-26T12:30:00Z");
    const bag = state();
    for (const feed of FEEDS) {
      bag.slots.set(feed.id, { ...bag.slots.get(feed.id)!, fetchedAt: null, error: null, items: [], nextAt: now + HOUR });
    }
    bag.gdeltFetchedAt = null;
    bag.gdeltError = null;
    bag.gdeltNextAt = now + HOUR;
    const cold = await readSnapshot(now);
    const warm = await readPageSnapshot(0);
    expect(warm.revision).toBe(cold.revision);
    expect(warm.phase).toBe(cold.phase);
  });
});

describe("cache: okkin pass slice", () => {
  const GOOD: Triage = { geo: "yes", category: "conflict", countries: ["UKR"], summary: "s", classified: true };

  function result(over: Record<string, unknown> = {}) {
    return {
      ran: true,
      model: "okkin-lite:latest",
      error: null,
      deepseek: 0,
      okkin: 1,
      fallback: 0,
      queued: 0,
      classified: 1,
      unclassified: 0,
      byId: new Map([["q0", GOOD]]),
      verdicts: [{ id: "q0", triage: GOOD, classifiedBy: "okkin" as const, reason: "private" as const }],
      tookMs: 3,
      asked: [],
      ...over,
    };
  }

  it("banks a settled row and clears the tried set for a dormant one", async () => {
    const bag = state();
    bag.okkinTried = new Set();
    bag.triage = {
      markDoneAll: () => 0,
      holdOff: () => false,
      get: (id: string) => (id === "q1" ? { state: "exhausted" } : undefined),
      counts: () => ({ done: 0, trying: 0, awaiting: 0, exhausted: 1 }),
      compactAsync: async () => undefined,
    } as never;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const flight = startOkkinPass(
      [
        { id: "q0", title: "t0", outlet: "Wire" },
        { id: "q1", title: "t1", outlet: "Wire" },
      ],
      async () => result() as never,
    );
    expect(flight).not.toBeNull();
    await flight;
    expect(bag.okkinTried.has("q0")).toBe(true);
    expect(bag.okkinTried.has("q1")).toBe(false);
    expect(bag.okkinQueue.q1).toBe("controversial");
  });

  it("clears an announced row from the queue and keeps leftovers queued", async () => {
    const bag = state();
    bag.okkinTried = new Set();
    bag.triage = { markDoneAll: () => 0, holdOff: () => false, get: () => undefined, counts: () => null, compactAsync: async () => undefined } as never;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const flight = startOkkinPass(
      [
        { id: "q0", title: "t0", outlet: "Wire" },
        { id: "q1", title: "t1", outlet: "Wire" },
      ],
      async () =>
        result({
          byId: new Map(),
          verdicts: [],
          asked: ["q0"],
          okkin: 0,
          classified: 0,
          unclassified: 2,
        }) as never,
    );
    await flight;
    expect(bag.okkinTried.has("q0")).toBe(true);
    expect(bag.okkinTried.has("q1")).toBe(false);
    expect(bag.okkinQueue.q1).toBe("controversial");
    expect(bag.okkinDrain).toBe(true);
  });
});
