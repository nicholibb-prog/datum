import type { Snapshot } from "@/lib/types";

/**
 * Warm snapshot store. The poller rebuilds the desk after each refresh and
 * publishes it here; HTTP handlers read the in-memory copy instead of running
 * buildDesk per request. Cold callers share one build (single-flight). Kept on
 * globalThis so every route handler and the instrumentation hook see it.
 *
 * buildDesk is quadratic in the prepared item count (GDELT mentions add a pin
 * per mention), so a per-request rebuild cost ~4 s and starved next-server.
 */
interface DeskStore {
  snap: Snapshot | null;
  /** Key the published snapshot was built for. */
  key: string | null;
  /** Bumped by the poller whenever slots or pins change. */
  version: number;
  /** Bumped only by durable (non-seed) poller refreshes. */
  durability: number;
  /** The poller's publish or a cold read's build, whichever is running. */
  flight: Promise<unknown> | null;
}

const globalStore = globalThis as unknown as { __datumDesk?: DeskStore };

function store(): DeskStore {
  globalStore.__datumDesk ??= { snap: null, key: null, version: 0, durability: 0, flight: null };
  return globalStore.__datumDesk;
}

/** Records that the desk changed, so readers know a rebuild is due. */
export function markDirty(durable = false): void {
  const state = store();
  state.version += 1;
  if (durable) state.durability += 1;
}

/** Publishes a freshly built snapshot; the poller and the cold flight call it. */
export function publishDesk(key: string, snapshot: Snapshot): void {
  const state = store();
  state.snap = snapshot;
  state.key = key;
}

export function deskKeyState(): { version: number; durability: number; key: string | null } {
  const state = store();
  return { version: state.version, durability: state.durability, key: state.key };
}

/** The published warm snapshot, for health probes (never builds). */
export function currentDesk(): Snapshot | null {
  return store().snap;
}

/** t2469: freshness of the published snapshot (no rebuild on a quiet cycle). */
export function lastPublishedAt(): number | null {
  return store().snap?.generatedAt ?? null;
}

export interface WarmSnapshot {
  snapshot: Snapshot;
  /** True when the caller got a fresh build; false for a re-used warm copy. */
  built: boolean;
  /** Build time for a cold request; 0 when served warm. */
  coldMs: number;
}

/**
 * Reads the published snapshot. The poller publishes under the fresh key after
 * every refresh, so a normal request is always a key match and never builds.
 * On a cold start exactly one build runs and all concurrent callers await it.
 */
export async function readDesk(key: string, build: () => Snapshot | Promise<Snapshot>): Promise<WarmSnapshot> {
  const state = store();
  if (state.snap && state.key === key) return { snapshot: state.snap, built: false, coldMs: 0 };
  if (state.flight) {
    // Item 1: a build is chunked now, so it can be in flight while a request
    // arrives. Serving the previous complete snapshot costs nothing and is
    // always consistent; only a cold start waits for the build.
    if (state.snap) return { snapshot: state.snap, built: false, coldMs: 0 };
    return { snapshot: (await state.flight) as Snapshot, built: true, coldMs: 0 };
  }
  const started = Date.now();
  // The flight is registered synchronously so callers arriving during the
  // first tick join it instead of starting a second build.
  // Assigned synchronously by the executor below; the assertion keeps the
  // placeholder closures out of the file (and the lint report).
  let settle!: (value: Snapshot) => void;
  let fail!: (error: unknown) => void;
  const flight = new Promise<Snapshot>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  state.flight = flight;
  Promise.resolve()
    .then(() => build())
    .then((snapshot) => {
      publishDesk(key, snapshot);
      settle(snapshot);
    }, fail);
  try {
    const snapshot = await flight;
    return { snapshot, built: true, coldMs: Date.now() - started };
  } finally {
    if (store().flight === flight) store().flight = null;
  }
}

/**
 * Item 1: registers an async publish in the one flight slot, so a request that
 * arrives mid-build joins or serves the old desk instead of starting a second
 * build over the same `state` fields.
 */
export function trackFlight<T>(run: () => Promise<T>): Promise<T> {
  const state = store();
  const flight = run();
  state.flight = flight;
  const clear = (): void => {
    if (state.flight === flight) state.flight = null;
  };
  void flight.then(clear, clear);
  return flight;
}

/** Test helper: drops the published snapshot, flights and counters. */
export function resetDesk(): void {
  globalStore.__datumDesk = undefined;
}

export function deskState(): { warm: boolean; durability: number; version: number; inflight: boolean } {
  const state = store();
  return { warm: Boolean(state.snap), durability: state.durability, version: state.version, inflight: Boolean(state.flight) };
}
