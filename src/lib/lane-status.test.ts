import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as triageStatusRoute } from "@/app/api/triage/status/route";
import { ledgerNow, snapshot, passReason, warmDesk } from "@/lib/cache";
import { publishDesk, resetDesk } from "@/lib/desk-store";
import { failureFromStatus, LANE_RETRY_CAP_MS, LANE_RETRY_FIRST_MS, LaneHealth, retryPauseMs, type LaneFailure } from "@/lib/lane-health";
import { laneMessage, triageView, type TriageViewInput } from "@/lib/lane-message";
import { FEEDS } from "@/lib/feeds";
import { TriageLedger } from "@/lib/triage-ledger";

const NOW = Date.UTC(2026, 11, 8, 12, 0);

function input(over: Partial<TriageViewInput> = {}): TriageViewInput {
  return { health: new LaneHealth(), primary: "cloud", fallback: true, paused: false, synthetic: false, budgetSpent: false, budgetUsd: 0.1, cloudOff: false, ...over };
}

function broken(lane: "cloud" | "local", failure: LaneFailure): LaneHealth {
  const health = new LaneHealth();
  health.fail(lane, failure, NOW);
  return health;
}

describe("lane health", () => {
  it("reads each refusal for what it is", () => {
    const kinds = [400, 401, 402, 403, 404, 408, 429, 500, 503, 504, 529].map((status) => failureFromStatus(status).kind);
    expect(kinds).toEqual(["rejected", "auth", "billing", "auth", "rejected", "timeout", "rate", "overloaded", "overloaded", "timeout", "overloaded"]);
  });

  it("rests longer after each failure, up to a cap, and forgets it all on success", () => {
    expect([1, 2, 3].map(retryPauseMs)).toEqual([LANE_RETRY_FIRST_MS, 2 * LANE_RETRY_FIRST_MS, 4 * LANE_RETRY_FIRST_MS]);
    expect(retryPauseMs(50)).toBe(LANE_RETRY_CAP_MS);
    const health = broken("cloud", { kind: "billing" });
    health.fail("cloud", { kind: "billing" }, NOW + 1_000);
    expect(health.get("cloud")).toMatchObject({ since: NOW, failures: 2 });
    expect(health.resting("cloud", NOW + 2_000)).toBe(true);
    expect(health.resting("local", NOW + 2_000)).toBe(false);
    health.ok("cloud", NOW + 3_000);
    expect(health.get("cloud")).toMatchObject({ failure: null, since: null, failures: 0, lastOkAt: NOW + 3_000 });
  });
});

describe("what the page says about sorting", () => {
  it("names the reason in plain words, and what happens to headlines meanwhile", () => {
    const view = triageView(input({ health: broken("cloud", { kind: "billing", detail: "HTTP 402" }) }));
    expect(view.state).toBe("down");
    expect(view.message).toBe("DeepSeek is out of credit. Headlines keep arriving, and sorting starts again by itself.");
    expect(view.message).not.toMatch(/402|HTTP/);
  });

  it("says the local model is off when it is the one in use", () => {
    const view = triageView(input({ primary: "local", health: broken("local", { kind: "unreachable" }) }));
    expect(view).toMatchObject({ state: "down" });
    expect(view.message).toMatch(/^Local model is off: Ollama is not running/);
    expect(view.lanes.find((lane) => lane.id === "cloud")?.state).toBe("off");
  });

  it("says when the local model is filling in for the cloud", () => {
    const health = broken("cloud", { kind: "overloaded" });
    health.ok("local", NOW);
    expect(triageView(input({ health })).message).toBe("DeepSeek is overloaded. The local model is filling in.");
  });

  it("tells a pause and a spent budget apart from a fault", () => {
    expect(triageView(input({ paused: true })).state).toBe("paused");
    expect(triageView(input({ budgetSpent: true })).message).toContain("Today's DeepSeek budget of $0.10 is used up");
    expect(triageView(input({ synthetic: true })).state).toBe("off");
    expect(triageView(input()).state).toBe("ok");
  });

  it("treats a desk with DeepSeek off and no Ollama as not set up, not as broken", () => {
    const view = triageView(input({ cloudOff: true, primary: "local", health: broken("local", { kind: "unreachable" }) }));
    expect(view.state).toBe("off");
    expect(view.message).toBe("No model is set up: DeepSeek is off: ENSEMBLE_TRIAGE is set to off, and Ollama is not running. Headlines are labelled by word rules.");
    // With a local model that used to work, the same failure is news.
    const health = new LaneHealth();
    health.ok("local", NOW);
    health.fail("local", { kind: "unreachable" }, NOW + 1);
    expect(triageView(input({ cloudOff: true, primary: "local", health })).state).toBe("down");
  });

  it("has a sentence for every kind of failure in both lanes", () => {
    const kinds = ["billing", "spend-limit", "auth", "rejected", "rate", "overloaded", "timeout", "unreachable", "no-model", "memory", "bad-reply", "not-running", "door", "bad-address", "no-key", "stopped", "offline", "handed-over", "jev-failed"] as const;
    for (const kind of kinds) for (const lane of ["cloud", "local"] as const) expect(laneMessage(lane, { kind }).length).toBeGreaterThan(10);
  });
});

type TestDesk = Record<string, unknown> & { slots: Map<string, Record<string, unknown>>; okkinFlight: Promise<void> | null };

/** The desk's own state, created without starting the poller. */
function desk(): TestDesk {
  ledgerNow();
  return (globalThis as { __datum?: TestDesk }).__datum!;
}

describe("a lane that goes down reaches the page and the status route", () => {
  beforeEach(() => {
    delete (globalThis as { __datum?: unknown }).__datum;
    resetDesk();
    process.env.TRIAGE_OKKIN_FALLBACK = "off";
    process.env.CREW_BRIDGE_TOKEN = "test-token";
    process.env.TRIAGE_BUDGET_FILE = "/nonexistent-datum/budget.jsonl";
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    const bag = (globalThis as { __datum?: { timer?: ReturnType<typeof setInterval> } }).__datum;
    if (bag?.timer) clearInterval(bag.timer);
    delete (globalThis as { __datum?: unknown }).__datum;
    delete process.env.TRIAGE_OKKIN_FALLBACK;
    delete process.env.CREW_BRIDGE_TOKEN;
    delete process.env.TRIAGE_BUDGET_FILE;
    resetDesk();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("changes the page revision, keeps the row, and is due again once the lane has rested", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { type: "failed", message: "jev: job 1 failed", job: "1", why: ["DEEPSEEK_HTTP_NO_CREDIT", "ALL_LANES_FAILED_UNREACHABLE"] } }, { status: 502 })));
    const bag = desk();
    const now = Date.now();
    const item = {
      title: "Parliament of Kenya approves new border treaty", url: "https://example.org/kenya", seenAt: new Date(now - 60_000).toISOString(),
      outlet: "Test Wire", outletCountry: "KEN", outletClass: "wire", language: "en", layer: "political",
      locationName: null, lat: null, lon: null, countryIso3: null, datasetAlert: false,
    };
    for (const [id, slot] of bag.slots) bag.slots.set(id, { ...slot, fetchedAt: now, nextAt: now + 3_600_000, items: id === FEEDS[0]!.id ? [item] : [] });
    bag.gdeltNextAt = now + 3_600_000;
    bag.gdeltFetchedAt = now;
    bag.triage = new TriageLedger(null);
    const before = await snapshot(now);
    publishDesk("test", before);
    expect(before.events).toHaveLength(1);
    expect(before.triage?.state).toBe("ok");

    warmDesk("request");
    await bag.okkinFlight;
    const after = await snapshot(now);
    expect(after.events).toHaveLength(1);
    expect(after.triage?.message).toMatch(/^DeepSeek is out of credit\./);
    expect(after.revision).not.toBe(before.revision);

    const body = (await (await triageStatusRoute()).json()) as { state: string; error: string; waiting: number; scheduler: { ledger: { exhausted: number } } };
    expect(body).toMatchObject({ state: "down", waiting: 1 });
    expect(body.error).toMatch(/out of credit/);
    expect(body.scheduler.ledger.exhausted).toBe(0);

    // Not due while it rests, due as soon as it has, long before the 2 h interval.
    const at = Date.now();
    expect(passReason(bag as never, at, 1)).toBeNull();
    expect(passReason(bag as never, at + LANE_RETRY_FIRST_MS + 1_000, 1)).toBe("recovered");
  });
});
