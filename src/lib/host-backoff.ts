export const BASE_BACKOFF_MS = 30_000;
export const MAX_BACKOFF_MS = 60 * 60_000;

export interface HostBackoff {
  failures: number;
  until: number;
}

export function parseRetryAfter(header: string | null, now: number): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    // T01r2-2: a server may send any number, and `999999999` is a legal
    // header. Honouring it literally would wedge the host for ~31.7 years, so
    // the header is a hint inside our ceiling, never an override of it.
    return Math.min(MAX_BACKOFF_MS, Math.round(seconds * 1000));
  }
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  return Math.min(MAX_BACKOFF_MS, Math.max(0, date - now));
}

export function noteHostBlock(prev: HostBackoff | undefined, now: number, retryAfterMs: number | null): HostBackoff {
  const failures = (prev?.failures ?? 0) + 1;
  const exponential = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.min(failures - 1, 16));
  const delay = Math.max(exponential, retryAfterMs ?? 0);
  return { failures, until: now + delay };
}

export function hostDelayMs(prev: HostBackoff | undefined, now: number): number {
  if (!prev) return 0;
  return Math.max(0, prev.until - now);
}

export function beginHostFetch(
  table: Map<string, HostBackoff>,
  host: string,
  now: number,
  inflight?: Set<string>,
): { proceed: true } | { proceed: false; retryAt: number } {
  if (inflight?.has(host)) return { proceed: false, retryAt: now + 400 };
  const delay = hostDelayMs(table.get(host), now);
  if (delay > 0) return { proceed: false, retryAt: now + delay };
  inflight?.add(host);
  return { proceed: true };
}

export function releaseHost(inflight: Set<string>, host: string): void {
  inflight.delete(host);
}

export function finishHostFetch(
  table: Map<string, HostBackoff>,
  host: string,
  status: number,
  now: number,
  retryAfterMs: number | null,
): { retryAt: number | null } {
  if (status === 429 || status === 403) {
    const next = noteHostBlock(table.get(host), now, retryAfterMs);
    table.set(host, next);
    return { retryAt: next.until };
  }
  if (status === 304 || (status >= 200 && status < 300)) table.delete(host);
  return { retryAt: null };
}
