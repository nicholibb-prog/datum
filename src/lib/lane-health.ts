/**
 * Whether each model lane is working, and why not, in words a reader can use.
 *
 * A lane that refuses a call is refusing every call: no credit, a wrong key, an
 * overloaded service, Ollama switched off. So one such failure closes the lane
 * (a circuit breaker). While it is closed no row is sent and no row uses up a
 * try. After a pause one batch is sent as a test; if it works the lane opens
 * and the waiting rows go through, if not the pause doubles.
 */
export type LaneName = "cloud" | "local";

export type LaneFailureKind =
  | "billing"
  | "spend-limit"
  | "auth"
  | "rejected"
  | "rate"
  | "overloaded"
  | "timeout"
  | "unreachable"
  | "no-model"
  | "memory"
  | "bad-reply"
  /* Only on the way through Jev: */
  | "not-running"
  | "door"
  | "bad-address"
  | "no-key"
  | "stopped"
  | "offline"
  | "handed-over"
  | "jev-failed";

export interface LaneFailure {
  kind: LaneFailureKind;
  /** Short technical detail for the log (a status code, a percentage). Never a key or a headline. */
  detail?: string;
  /** How long the service asked us to wait, when it said. */
  retryAfterMs?: number;
}

export interface LaneState {
  failure: LaneFailure | null;
  /** When the current run of failures began. */
  since: number | null;
  /** No call before this moment. */
  retryAt: number;
  failures: number;
  /** Last time the lane answered. */
  lastOkAt: number | null;
}

/** First pause after a failure; it doubles up to the cap. */
export const LANE_RETRY_FIRST_MS = 2 * 60_000;
export const LANE_RETRY_CAP_MS = 30 * 60_000;

export function retryPauseMs(failures: number): number {
  return Math.min(LANE_RETRY_CAP_MS, LANE_RETRY_FIRST_MS * 2 ** Math.max(0, Math.min(10, failures - 1)));
}

/** The kind of failure an HTTP status from a cloud model means. */
export function failureFromStatus(status: number): LaneFailure {
  const detail = `HTTP ${status}`;
  if (status === 401 || status === 403) return { kind: "auth", detail };
  if (status === 402) return { kind: "billing", detail };
  if (status === 408 || status === 504) return { kind: "timeout", detail };
  if (status === 429) return { kind: "rate", detail };
  if (status >= 500) return { kind: "overloaded", detail };
  return { kind: "rejected", detail };
}

export class LaneHealth {
  private readonly lanes: Record<LaneName, LaneState> = { cloud: fresh(), local: fresh() };

  /** True while the lane is resting after a failure. */
  resting(lane: LaneName, now: number): boolean {
    return this.lanes[lane].failure !== null && now < this.lanes[lane].retryAt;
  }

  ok(lane: LaneName, now: number): void {
    this.lanes[lane] = { ...fresh(), lastOkAt: now };
  }

  fail(lane: LaneName, failure: LaneFailure, now: number): void {
    const state = this.lanes[lane];
    const failures = state.failures + 1;
    this.lanes[lane] = {
      failure,
      since: state.since ?? now,
      retryAt: now + Math.max(retryPauseMs(failures), Math.min(failure.retryAfterMs ?? 0, LANE_RETRY_CAP_MS)),
      failures,
      lastOkAt: state.lastOkAt,
    };
  }

  /** Forget a failure without claiming the lane answered (it is no longer in use). */
  clear(lane: LaneName): void {
    this.lanes[lane] = { ...fresh(), lastOkAt: this.lanes[lane].lastOkAt };
  }

  get(lane: LaneName): Readonly<LaneState> {
    return this.lanes[lane];
  }
}

function fresh(): LaneState {
  return { failure: null, since: null, retryAt: 0, failures: 0, lastOkAt: null };
}
