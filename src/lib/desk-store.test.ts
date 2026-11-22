import { afterEach, describe, expect, it } from "vitest";

import { assemble } from "@/lib/assemble";
import { deskState, markDirty, publishDesk, readDesk, resetDesk } from "@/lib/desk-store";
import { seedRawItems } from "@/lib/seed-fixture";
import type { RawItem, Snapshot } from "@/lib/types";

function fake(now: number, tag: string): Snapshot {
  return {
    events: assemble(seedRawItems(now), [], now),
    depth: [],
    fetchedAt: now,
    stale: false,
    partial: false,
    revision: tag,
    feeds: [],
    generatedAt: now,
    phase: "settled",
    parsed: 0,
    pending: [],
    synthetic: false,
    deskOf: [],
    ledger: { ingested: 0, shown: 0, duplicates: 0, rejected: 0, reconciled: true, byReason: {}, byReasonRowsUnlisted: 0, records: [] },
    okkin: null,
    summaries: {},
  };
}

describe("warm snapshot store", () => {
  afterEach(() => {
    resetDesk();
  });

  it("serves a warm read from memory without rebuilding", async () => {
    let builds = 0;
    const build = () => {
      builds += 1;
      return fake(Date.now(), `v${builds}`);
    };
    const key = (): string => "live:1";
    const first = await readDesk(key(), build);
    expect(first.built).toBe(true);
    const second = await readDesk(key(), build);
    expect(second.built).toBe(false);
    expect(second.snapshot).toBe(first.snapshot);
    expect(builds).toBe(1);
  });

  it("runs one build for concurrent cold readers", async () => {
    let builds = 0;
    const build = async (): Promise<Snapshot> => {
      builds += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return fake(Date.now(), "slow");
    };
    const reads = await Promise.all(
      Array.from({ length: 20 }, () => readDesk("live:1", () => build() as unknown as Snapshot)),
    );
    expect(builds).toBe(1);
    expect(new Set(reads.map((read) => read.snapshot)).size).toBe(1);
  });

  it("rebuilds once after the poller marks the desk dirty", async () => {
    let builds = 0;
    const build = () => fake(Date.now(), `v${(builds += 1)}`);
    let version = 1;
    const key = (): string => `live:${version}`;
    await readDesk(key(), build);
    const stale = await readDesk(key(), build);
    expect(stale.built).toBe(false);
    markDirty(true);
    version = 2;
    const next = await readDesk(key(), build);
    expect(next.built).toBe(true);
    expect(next.snapshot.revision).toBe("v2");
    expect(builds).toBe(2);
    expect((await readDesk(key(), build)).built).toBe(false);
    expect(deskState().durability).toBe(1);
  });

  it("clones firstSeen per build while reusing the clustering memo", () => {
    const now = Date.now();
    const raw: RawItem[] = seedRawItems(now);
    const a = assemble(raw, [], now, undefined, "stamp-1");
    const b = assemble(raw, [], now + 1_000, new Map(a.map((event) => [event.id, 42])), "stamp-1");
    expect(b.length).toBe(a.length);
    for (const event of b) expect(event.firstSeen).toBe(42);
  });
});
