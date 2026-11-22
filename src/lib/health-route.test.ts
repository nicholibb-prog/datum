import { afterEach, describe, expect, it } from "vitest";

import { GET } from "@/app/api/health/route";
import { publishDesk, resetDesk } from "@/lib/desk-store";
import type { Snapshot } from "@/lib/types";

function snapshot(now: number): Snapshot {
  return {
    events: [],
    depth: [],
    fetchedAt: now,
    stale: false,
    partial: false,
    revision: "rev",
    feeds: [
      { id: "a", label: "A", ok: true, error: null, fetchedAt: now, count: 1 },
      { id: "b", label: "B", ok: false, error: "timeout", fetchedAt: null, count: 0 },
    ],
    generatedAt: now,
    phase: "settled",
    parsed: 0,
    pending: [],
    synthetic: false,
    deskOf: [],
    ledger: {
      ingested: 0,
      shown: 0,
      duplicates: 0,
      rejected: 0,
      reconciled: true,
      byReason: {},
      byReasonRowsUnlisted: 0,
      records: [],
    },
    okkin: null,
    summaries: {},
  };
}

describe("health probe (item 181)", () => {
  afterEach(() => {
    resetDesk();
  });

  it("answers 200 before the first publish, saying it is not warm", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; warm: boolean; rows: number };
    expect(body.ok).toBe(true);
    expect(body.warm).toBe(false);
    expect(body.rows).toBe(0);
  });

  it("reports the published desk without building", async () => {
    publishDesk("live:1:1", snapshot(Date.now()));
    const body = (await (await GET()).json()) as {
      ok: boolean;
      warm: boolean;
      feedsOk: number;
      feedsFailed: string[];
      phase: string;
      stale: boolean;
    };
    expect(body.ok).toBe(true);
    expect(body.warm).toBe(true);
    expect(body.feedsOk).toBe(1);
    expect(body.feedsFailed).toEqual(["b"]);
    expect(body.phase).toBe("settled");
    expect(body.stale).toBe(false);
  });
});
