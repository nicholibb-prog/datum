/**
 * G19: one JSON line per feed refresh and per poll cycle, so a reader can
 * answer "which feed, how long, how many rows, did it fail, and why" without
 * reading prose. The line is deliberately narrow: no titles, no URLs, no
 * headers. A failure is a named reason code, never the upstream message, so a
 * URL that happens to sit inside a proxy error cannot walk into the log.
 *
 * This is not a new logging dependency: it writes one line to stdout, which
 * the supervisor already captures in data/datum-user.log. `journal()` keeps
 * the per-pass accounting file; this is the per-feed operational trail.
 */
import { redactText } from "@/lib/redact";

export const LOG_KINDS = ["poll", "refresh"] as const;
export type LogKind = (typeof LOG_KINDS)[number];

export const LOG_OUTCOMES = ["ok", "unchanged", "held", "skipped", "partial", "error"] as const;
export type LogOutcome = (typeof LOG_OUTCOMES)[number];

/** The documented shape. Every line has exactly these keys, in this order. */
export interface LogLine {
  ts: string;
  kind: LogKind;
  feedId: string | null;
  outcome: LogOutcome;
  latencyMs: number | null;
  rows: number;
  error: string | null;
}

export interface LogInput {
  kind: LogKind;
  feedId?: string | null;
  outcome: LogOutcome;
  latencyMs?: number | null;
  rows?: number;
  error?: unknown;
  /** Tests pin the clock; production omits it. */
  now?: number;
}

const REASON_CODES = [
  "timeout",
  "rate-limited",
  "blocked",
  "not-found",
  "server-error",
  "client-error",
  "empty-body",
  "unreadable-body",
  "network",
  "failed",
] as const;

const REASONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^timeout$|timeout|timed out|abort/i, "timeout"],
  [/^rate-limited$|rate.?limit|too many requests|\b429\b/i, "rate-limited"],
  [/^blocked$|forbidden|blocked|\b403\b/i, "blocked"],
  [/^not-found$|not found|\b404\b/i, "not-found"],
  [/^empty-body$|empty body/i, "empty-body"],
  [/^unreadable-body$|unreadable body|malformed|invalid (xml|feed)|parse/i, "unreadable-body"],
  [/^server-error$|\b5\d\d\b/i, "server-error"],
  [/^client-error$|\b4\d\d\b/i, "client-error"],
  [/^network$|enotfound|eai_again|econn|network|socket|tls|certificate|dns|fetch/i, "network"],
];

/**
 * A short, stable reason code for an upstream failure. Never the raw message:
 * upstream errors are the one place a query string or a bearer value appears.
 */
export function namedReason(error: unknown): string | null {
  if (error == null) return null;
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  // Defensive only; the return value is always one of REASON_CODES.
  const text = redactText(raw).slice(0, 240);
  for (const [pattern, reason] of REASONS) {
    if (pattern.test(text)) return reason;
  }
  return "failed";
}

/** Feed ids are internal tokens. A URL passed by mistake is dropped whole. */
function safeId(value: string | null | undefined): string | null {
  if (value == null) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return "redacted-url";
  const token = raw.replace(/[^A-Za-z0-9._:-]/g, "_").slice(0, 80);
  return token || null;
}

export function logLine(input: LogInput): LogLine {
  return {
    ts: new Date(input.now ?? Date.now()).toISOString(),
    kind: input.kind,
    feedId: safeId(input.feedId),
    outcome: input.outcome,
    latencyMs: input.latencyMs == null ? null : Math.max(0, Math.round(input.latencyMs)),
    rows: Math.max(0, Math.trunc(input.rows ?? 0)),
    error: namedReason(input.error),
  };
}

/** stdout is captured by the supervisor; one call is exactly one line. */
export function emitLogLine(line: LogLine): void {
  console.log(JSON.stringify(line));
}

export function logEvent(input: LogInput): LogLine {
  const line = logLine(input);
  emitLogLine(line);
  return line;
}

/** Exported so a test can assert the union has no un-documented code. */
export function isReasonCode(value: string): boolean {
  return (REASON_CODES as readonly string[]).includes(value);
}

export const METRICS_WINDOW_MS = 60_000;

export interface MetricsLine {
  ts: string;
  kind: "metrics";
  windowMs: number;
  polls: number;
  refreshes: number;
  errors: number;
  p95LatencyMs: number | null;
}

/** `--metrics` on the server argv (or DATUM_METRICS=1) turns the line on. */
export function metricsEnabled(
  argv: readonly string[] = process.argv,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return argv.includes("--metrics") || env.DATUM_METRICS === "1";
}

/** Nearest-rank p95: the value at ceil(0.95 * n), or null with no samples. */
export function p95(values: readonly number[]): number | null {
  const clean = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const rank = Math.max(0, Math.ceil(clean.length * 0.95) - 1);
  return Math.round(clean[rank]!);
}

export function metricsLine(input: {
  polls: number;
  refreshes: number;
  errors: number;
  latencies: readonly number[];
  windowMs?: number;
  now?: number;
}): MetricsLine {
  return {
    ts: new Date(input.now ?? Date.now()).toISOString(),
    kind: "metrics",
    windowMs: input.windowMs ?? METRICS_WINDOW_MS,
    polls: Math.max(0, Math.trunc(input.polls)),
    refreshes: Math.max(0, Math.trunc(input.refreshes)),
    errors: Math.max(0, Math.trunc(input.errors)),
    p95LatencyMs: p95(input.latencies),
  };
}
