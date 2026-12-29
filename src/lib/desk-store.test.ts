import { afterEach, describe, expect, it } from "vitest";

import { assemble } from "@/lib/assemble";
import {
  deskState,
  markDirty,
  publishDesk,
  readDesk,
  resetDesk,
  trackFlight,
  WARM_MAX_AGE_MS,
  type WarmSnapshot,
} from "@/lib/desk-store";
import { seedRawItems } from "@/lib/seed-fixture";
import type { RawItem, Snapshot } from "@/lib/types";

async function fake(now: number, tag: string): Promise<Snapshot> {
  return {
    events: await assemble(seedRawItems(now), [], now),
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

/** The read type says `snapshot` can be null (a joined publish resolves void). */
function snapOf(read: WarmSnapshot): Snapshot {
  if (!read.snapshot) throw new Error("expected a desk, joined a publish");
  return read.snapshot;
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
      Array.from({ length: 20 }, () => readDesk("live:1", () => build())),
    );
    expect(builds).toBe(1);
    expect(new Set(reads.map((read) => read.snapshot)).size).toBe(1);
  });

  it("serves the warm desk through a dirty key; the poller owns the rebuild (item 1)", async () => {
    let builds = 0;
    const build = () => fake(Date.now(), `v${(builds += 1)}`);
    let version = 1;
    const key = (): string => `live:${version}`;
    const first = await readDesk(key(), build);
    const warm = await readDesk(key(), build);
    expect(warm.built).toBe(false);
    // A feed refresh bumps the version before the poller has published. A page
    // request in that window used to build the whole desk (~1.6 s) itself.
    markDirty(true);
    version = 2;
    const dirty = await readDesk(key(), build);
    expect(dirty.built).toBe(false);
    expect(dirty.snapshot).toBe(first.snapshot);
    expect(builds).toBe(1);
    expect(deskState().durability).toBe(1);
  });

  it("rebuilds once when a warm desk is past the age bound (dead poller)", async () => {
    let builds = 0;
    const build = () => fake(Date.now(), `v${(builds += 1)}`);
    publishDesk("live:1", await fake(Date.now() - WARM_MAX_AGE_MS - 1_000, "old"));
    const next = await readDesk("live:2", build);
    expect(next.built).toBe(true);
    expect(snapOf(next).revision).toBe("v1");
    expect(builds).toBe(1);
    // After that build the desk is warm again.
    expect((await readDesk("live:2", build)).built).toBe(false);
    expect(builds).toBe(1);
  });

  it("serves the previous snapshot while a build is in flight (item 1)", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = await readDesk("live:1", () => fake(Date.now(), "v1"));
    // A publisher registers in the one flight slot, then waits.
    const flight = trackFlight(async () => {
      await gate;
      return fake(Date.now(), "v2");
    });
    const during = await readDesk("live:2", () => fake(Date.now(), "cold"));
    expect(during.built).toBe(false);
    expect(during.snapshot).toBe(first.snapshot);
    expect(snapOf(during).revision).toBe("v1");
    release();
    await flight;
    // The poller publishes what it built; the next read is warm again.
    publishDesk("live:2", await fake(Date.now(), "v2"));
    const after = await readDesk("live:2", () => fake(Date.now(), "cold"));
    expect(after.built).toBe(false);
    expect(snapOf(after).revision).toBe("v2");
  });

  it("clones firstSeen per build while reusing the clustering memo", async () => {
    const now = Date.now();
    const raw: RawItem[] = seedRawItems(now);
    const a = await assemble(raw, [], now, undefined, "stamp-1");
    const b = await assemble(raw, [], now + 1_000, new Map(a.map((event) => [event.id, 42])), "stamp-1");
    expect(b.length).toBe(a.length);
    for (const event of b) expect(event.firstSeen).toBe(42);
  });
});
