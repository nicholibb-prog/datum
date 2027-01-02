/**
 * The persistent triage ledger: which rows a model has already sorted, so no
 * row is ever paid for twice.
 *
 *   - a row with an answer is "done" for good, across passes and restarts;
 *   - a row whose own answer was missing or unusable is tried again after a
 *     growing pause, three times by default (TRIAGE_RETRY_MAX), then left as
 *     "exhausted": still on the desk with its word-rule label. A lane that is
 *     down does not count as a try (see lane-health.ts);
 *   - nothing is ever deleted from the desk. The ledger only decides whether a
 *     row is asked again.
 *
 * It is one append-only JSON-lines file: a header line with the reset time,
 * then {id, s, at, n, v} records, v being the label, who gave it and why. Load replays the lines into memory. A torn last
 * line from a crash is skipped.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { open, rename } from "node:fs/promises";
import { dirname } from "node:path";

import type { Triage } from "@/lib/types";

export type TriageState = "done" | "trying" | "exhausted";

export interface TriageEntry {
  state: TriageState;
  /** Last write. */
  at: number;
  /** Attempts so far (0 for an entry seeded from an older store). */
  tries: number;
  /** Next time an "trying" row may be offered again. */
  nextAt: number;
  /** What the model said, for a "done" row, so a restart keeps the label on the page. */
  verdict?: Triage;
}

/** A verdict as it sits in the file: label, who gave it, why, and whether it is world news. */
type StoredVerdict = [label: string, by: "deepseek" | "local", why: string, geo: Triage["geo"]];

function toStored(verdict: Triage | undefined): StoredVerdict | undefined {
  return verdict?.classifiedBy ? [verdict.category, verdict.classifiedBy, verdict.summary, verdict.geo] : undefined;
}

function fromStored(raw: unknown): Triage | undefined {
  if (!Array.isArray(raw)) return undefined;
  const [category, by, summary, geo] = raw as unknown[];
  if (typeof category !== "string" || typeof summary !== "string" || (by !== "deepseek" && by !== "local") || (geo !== "yes" && geo !== "no" && geo !== "unknown")) return undefined;
  return { geo, category, countries: [], summary, classified: true, classifiedBy: by };
}

export const TRIAGE_LEDGER_VERSION = 1;
/** Attempts for a row that answered empty or errored before it is left untriaged. */
export const TRIAGE_RETRY_MAX_DEFAULT = 3;
/** First retry waits this long; doubles per attempt (tries 3 -> 30 s, 2 -> 2 min, 1 -> 8 min). */
export const TRIAGE_RETRY_BASE_MS = 30_000;
export const TRIAGE_RETRY_CAP_MS = 60 * 60_000;

export function triageRetryMax(env: Record<string, string | undefined> = process.env): number {
  const raw = Number((env.TRIAGE_RETRY_MAX ?? "").trim());
  if (!Number.isFinite(raw) || raw < 1) return TRIAGE_RETRY_MAX_DEFAULT;
  return Math.min(20, Math.floor(raw));
}

/** Exponential backoff after `tries` failed attempts (1 -> base, 2 -> 2x, 3 -> 4x). */
export function triageBackoffMs(tries: number, base = TRIAGE_RETRY_BASE_MS): number {
  const exp = Math.max(0, Math.min(10, tries - 1));
  return Math.min(TRIAGE_RETRY_CAP_MS, base * 2 ** exp);
}

export class TriageLedger {
  readonly path: string | null;
  readonly entries = new Map<string, TriageEntry>();
  private resetAt: number;
  /** t2538: true only when the constructor was given a reset time on purpose. */
  private hasExplicitReset = false;
  private dirty = false;

  constructor(path: string | null, resetAt?: number) {
    this.path = path;
    // A boot resumes the ledger on disk. A reset time counts only when the
    // caller passes one on purpose; otherwise every restart would disagree with
    // the file header, empty the file and pay for the whole desk again.
    this.resetAt = resetAt ?? Date.now();
    this.hasExplicitReset = resetAt != null;
    if (path) {
      if (existsSync(path)) this.load();
      else this.rewrite();
    }
  }

  private header(): string {
    return JSON.stringify({ ledger: "datum-triage", v: TRIAGE_LEDGER_VERSION, resetAt: this.resetAt });
  }

  /** Replays the file; a different reset header (or none) starts it empty. */
  private load(): void {
    const path = this.path!;
    if (!existsSync(path)) return;
    let text = "";
    try {
      text = readFileSync(path, "utf8");
    } catch {
      return;
    }
    const lines = text.split("\n").filter((line) => line.trim().length > 0);
    const first = lines.shift();
    try {
      const head = first ? (JSON.parse(first) as { ledger?: string; resetAt?: number }) : null;
      // t2538: adopt the file's own reset time unless the caller reset it on
      // purpose. Same ledger without an explicit reset -> the file wins.
      const adoptable = !this.hasExplicitReset && head?.ledger === "datum-triage" && typeof head.resetAt === "number";
      if (adoptable) this.resetAt = head!.resetAt!;
      if (head?.ledger !== "datum-triage" || head.resetAt !== this.resetAt) {
        this.rewrite();
        return;
      }
    } catch {
      this.rewrite();
      return;
    }
    for (const line of lines) {
      try {
        const rec = JSON.parse(line) as { id: string; s: TriageState | "reoffer" | "open"; at: number; n?: number; nextAt?: number; v?: unknown };
        // "open" gives a row back (see reopenExhausted): it is as if it was never asked.
        if (rec.id && rec.s === "open") this.entries.delete(rec.id);
        // "reoffer" is what an older version wrote for a row whose call was running.
        const state = rec.s === "reoffer" ? "trying" : rec.s;
        if (!rec.id || (state !== "done" && state !== "trying" && state !== "exhausted")) continue;
        const tries = rec.n ?? 0;
        this.entries.set(rec.id, {
          state,
          at: rec.at,
          tries,
          nextAt: rec.nextAt ?? (state === "trying" ? rec.at + triageBackoffMs(tries + 1) : 0),
          verdict: fromStored(rec.v),
        });
      } catch {
        // A torn last line from a crash is skipped; the row is asked again.
      }
    }
  }

  /** Replaces the file with a fresh header (reset or unreadable file). */
  rewrite(): void {
    this.entries.clear();
    this.dirty = false;
    if (!this.path) {
      this.dirty = true;
      return;
    }
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      this.writeAll();
    } catch {
      // The ledger stays in memory; triage still works, it just won't persist.
      this.dirty = true;
    }
  }

  /**
   * Marks memory as ahead of the file for changes that do not append a line
   * (the age/entry bound trims `entries` directly). Item 165 uses this to skip
   * rewriting an unchanged ledger.
   */
  touch(): void {
    this.dirty = true;
  }

  /**
   * Gives rows back that ran out of tries, so they are asked again. For rows
   * lost to an outage in a version that still counted one against them:
   * `npm run triage -- reopen 2026-12-08`.
   */
  reopenExhausted(since = 0, now = Date.now()): number {
    let reopened = 0;
    for (const [id, entry] of [...this.entries]) {
      if (entry.state !== "exhausted" || entry.at < since) continue;
      this.entries.delete(id);
      this.append({ id, s: "open", at: now, n: 0, nextAt: 0 });
      reopened += 1;
    }
    return reopened;
  }

  private append(rec: { id: string; s: TriageState | "open"; at: number; n: number; nextAt: number; v?: StoredVerdict }): void {
    if (!this.path) {
      this.dirty = true;
      return;
    }
    try {
      appendFileSync(this.path, JSON.stringify(rec) + "\n");
    } catch {
      // Keep `dirty` set: a later successful append must not hide the gap that
      // a failed one left in the file.
      this.dirty = true;
    }
  }

  get(id: string): TriageEntry | undefined {
    return this.entries.get(id);
  }

  /** What a model said about this row, or undefined when none has. */
  verdict(id: string): Triage | undefined {
    return this.entries.get(id)?.verdict;
  }

  /** A row with any non-empty answer: never offered again. */
  isDone(id: string): boolean {
    return this.entries.get(id)?.state === "done";
  }

  /** Rows that should not be asked right now (answered, exhausted, backing off). */
  holdOff(id: string, now = Date.now()): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    if (entry.state === "trying") return now < entry.nextAt;
    return true;
  }

  /** Records a real answer and the label it gave; idempotent. */
  markDone(id: string, now = Date.now(), verdict?: Triage): void {
    const prev = this.entries.get(id);
    if (prev?.state === "done") return;
    const entry: TriageEntry = { state: "done", at: now, tries: prev?.tries ?? 0, nextAt: 0, verdict };
    this.entries.set(id, entry);
    this.append({ id, s: "done", at: now, n: entry.tries, nextAt: 0, v: toStored(verdict) });
  }

  /**
   * Records an empty or errored try. Returns the new state: "trying" (will be
   * retried after a backoff) or "exhausted" (N tries spent; left untriaged in
   * the data, never hidden).
   */
  markFailed(id: string, now = Date.now(), maxTries = triageRetryMax()): TriageState {
    const prev = this.entries.get(id);
    if (prev?.state === "done") return "done";
    const tries = (prev?.tries ?? 0) + 1;
    if (tries >= maxTries) {
      this.entries.set(id, { state: "exhausted", at: now, tries, nextAt: 0 });
      this.append({ id, s: "exhausted", at: now, n: tries, nextAt: 0 });
      return "exhausted";
    }
    const nextAt = now + triageBackoffMs(tries);
    this.entries.set(id, { state: "trying", at: now, tries, nextAt });
    this.append({ id, s: "trying", at: now, n: tries, nextAt });
    return "trying";
  }

  /** The model will not answer about this row, now or later: it keeps its word-rule label. */
  markRefused(id: string, now = Date.now()): void {
    const tries = (this.entries.get(id)?.tries ?? 0) + 1;
    this.entries.set(id, { state: "exhausted", at: now, tries, nextAt: 0 });
    this.append({ id, s: "exhausted", at: now, n: tries, nextAt: 0 });
  }

  counts(now = Date.now()): { done: number; trying: number; awaiting: number; exhausted: number } {
    let done = 0;
    let trying = 0;
    let awaiting = 0;
    let exhausted = 0;
    for (const entry of this.entries.values()) {
      if (entry.state === "done") done += 1;
      else if (entry.state === "exhausted") exhausted += 1;
      else if (now < entry.nextAt && entry.nextAt > 0) trying += 1;
      else awaiting += 1;
    }
    return { done, trying, awaiting, exhausted };
  }

  /**
   * geo6: writes the in-memory answers over the file (compact), off the event
   * loop. Passes used to bank tens of thousands of answers in memory only,
   * because nothing ever rewrote the file after construction -- a restart
   * forgot them and re-offered the desk. A 4,000-line sync rewrite every minute
   * blocked the pass loop, so this writes via fs.promises.
   */
  async compactAsync(): Promise<void> {
    if (!this.path) return;
    // Item 165: callers fire this whenever a pass ends; skip when no append
    // landed since the last successful write (258 KB rewrite otherwise).
    if (!this.dirty) return;
    try {
      const lines = [this.header()];
      for (const [id, entry] of this.entries) {
        lines.push(JSON.stringify({ id, s: entry.state, at: entry.at, n: entry.tries, nextAt: entry.nextAt, v: toStored(entry.verdict) }));
      }
      // Item 6: a partial rewrite loses answers, so write a sibling temp file,
      // fsync it, then rename over the ledger (rename is atomic on one fs).
      const body = lines.join("\n") + "\n";
      const tmp = `${this.path}.tmp`;
      const handle = await open(tmp, "w");
      try {
        await handle.writeFile(body, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(tmp, this.path);
      this.dirty = false;
    } catch {
      this.dirty = true;
    }
  }

  /** Unconditional rewrite (reset or compaction). */
  private writeAll(): void {
    if (!this.path) return;
    const lines = [this.header()];
    for (const [id, entry] of this.entries) {
      lines.push(JSON.stringify({ id, s: entry.state, at: entry.at, n: entry.tries, nextAt: entry.nextAt, v: toStored(entry.verdict) }));
    }
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, lines.join("\n") + "\n");
    renameSync(tmp, this.path);
  }

  get flushed(): boolean {
    return !this.dirty;
  }
}
