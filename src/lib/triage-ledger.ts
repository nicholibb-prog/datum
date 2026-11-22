/**
 * t2468: the persistent triage ledger. With Okkin paused and DeepSeek carrying
 * the whole desk, the pass used to re-offer rows it had already answered (the
 * tried-set lived only in memory and forgot nothing but the *newest* ids), so
 * ~10k-18k tiny DeepSeek calls an hour went to work that was already done.
 *
 * Rules this file keeps:
 *   - a row with ANY non-empty answer is done forever ("done"); it is never
 *     offered again, across passes, slices and restarts;
 *   - a row that came back empty or errored is retried at most N times (default
 *     3, TRIAGE_RETRY_MAX), with exponential backoff between tries; after N it
 *     stays "exhausted" -- still in the data, still shown, just untriaged;
 *   - nothing is ever deleted from the desk. The ledger only decides whether a
 *     row is *asked* again.
 *
 * It is one append-only JSON-lines file: a header line with the reset time,
 * then {id, s, at, n} records (s = done|trying|exhausted). Load replays the
 * lines into memory, so a restart resumes with the same answers. A changed
 * reset line (a new ledger reset) starts the file empty. Writes are batched and
 * fsync-free (atomic append of one line), good enough to keep a triage answer.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { open, rename } from "node:fs/promises";
import { dirname } from "node:path";

export type TriageState = "done" | "trying" | "exhausted" | "reoffer";

export interface TriageEntry {
  state: TriageState;
  /** Last write. */
  at: number;
  /** Attempts so far (0 for an entry seeded from an older store). */
  tries: number;
  /** Next time an "trying" row may be offered again. */
  nextAt: number;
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
    // t2538: a boot RESUMES the ledger on disk. The reset time used to default
    // to Date.now(), so every start (or supervisor restart) disagreed with the
    // file header, rewrote the file empty and re-offered the whole desk to
    // DeepSeek. Now a clock is only a reset time when the caller passes one on
    // purpose (a new file, or an explicit reset); an existing file keeps its
    // own header, whatever moment a restart happens to be.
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
        const rec = JSON.parse(line) as { id: string; s: TriageState; at: number; n?: number; nextAt?: number };
        const states: TriageState[] = ["done", "trying", "exhausted", "reoffer"];
        if (!rec.id || !states.includes(rec.s)) continue;
        const tries = rec.n ?? 0;
        this.entries.set(rec.id, {
          state: rec.s,
          at: rec.at,
          tries,
          nextAt: rec.nextAt ?? (rec.s === "trying" || rec.s === "reoffer" ? rec.at + triageBackoffMs(tries + 1) : 0),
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

  private append(rec: { id: string; s: TriageState; at: number; n: number; nextAt: number }): void {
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

  /** A row with any non-empty answer: never offered again. */
  isDone(id: string): boolean {
    return this.entries.get(id)?.state === "done";
  }

  /** Rows that should not be asked right now (answered, exhausted, backing off). */
  holdOff(id: string, now = Date.now()): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    // geo6: an offered row past its backoff is due again; it used to be held
    // forever (state "reoffer" returned true before the clock was consulted),
    // so a call that never answered left the row untriaged for good.
    if (entry.state === "reoffer" || entry.state === "trying") {
      // geo6: a "reoffer" whose call already completed (a verdict landed but
      // its answer was empty) records nextAt <= at; that try is spent, so it
      // waits a backoff before the retry instead of being due on the next tick.
      if (entry.state === "reoffer" && entry.nextAt <= entry.at) return now < entry.at + triageBackoffMs(entry.tries + 1);
      return now < entry.nextAt || (entry.state === "trying" && entry.nextAt === 0);
    }
    return true;
  }

  /**
   * geo6: records that a row was offered to a structured lane (DeepSeek) and
   * the call was made. It is not re-offered while the call runs; if no answer
   * lands the row comes back after the exponential backoff (see markAnswered).
   */
  markReoffer(id: string, now = Date.now()): void {
    const prev = this.entries.get(id);
    if (prev?.state === "done") return;
    const tries = prev?.tries ?? 0;
    const nextAt = now + triageBackoffMs(tries + 1);
    const entry: TriageEntry = { state: "reoffer", at: now, tries, nextAt };
    this.entries.set(id, entry);
    this.append({ id, s: "reoffer", at: now, n: tries, nextAt });
  }

  /**
   * geo6: records that a row was offered and no answer came back (the call is
   * still running, was cut by the deadline, or the pass only queued it). It is
   * retried after the same capped exponential backoff as an empty result.
   */
  markAnswered(id: string, now = Date.now(), maxTries = TRIAGE_RETRY_MAX_DEFAULT): TriageState {
    const prev = this.entries.get(id);
    if (prev?.state === "done") return "done";
    if (prev?.state === "exhausted") return "exhausted";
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

  /** Records a real answer (non-empty triage); idempotent. */
  markDone(id: string, now = Date.now()): void {
    const prev = this.entries.get(id);
    if (prev?.state === "done") return;
    const entry: TriageEntry = { state: "done", at: now, tries: prev?.tries ?? 0, nextAt: 0 };
    this.entries.set(id, entry);
    this.append({ id, s: "done", at: now, n: entry.tries, nextAt: 0 });
  }

  /**
   * geo6: the call completed but produced no answer (an empty verdict). The
   * try is spent and the row waits a backoff before it is offered again.
   */
  markSettled(id: string, now = Date.now()): void {
    const entry = this.entries.get(id);
    if (!entry || entry.state !== "reoffer") return;
    entry.at = now;
    entry.nextAt = now + triageBackoffMs(entry.tries + 1);
    this.append({ id, s: "reoffer", at: entry.at, n: entry.tries, nextAt: entry.nextAt });
  }

  /**
   * Records an empty or errored try. Returns the new state: "trying" (will be
   * retried after a backoff) or "exhausted" (N tries spent; left untriaged in
   * the data, never hidden).
   */
  markFailed(id: string, now = Date.now(), maxTries = TRIAGE_RETRY_MAX_DEFAULT): TriageState {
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

  /** Seeds ids an older store already answered (they must never be re-offered). */
  markDoneAll(ids: Iterable<string>, now = Date.now()): number {
    let added = 0;
    for (const id of ids) {
      if (this.isDone(id)) continue;
      this.markDone(id, now);
      added += 1;
    }
    return added;
  }

  counts(now = Date.now()): { done: number; trying: number; awaiting: number; exhausted: number; reoffer: number } {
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
    // geo6: "reoffer" is no longer a terminal state; the bucket stays in the
    // shape for the log line and is always 0.
    return { done, trying, awaiting, exhausted, reoffer: 0 };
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
        lines.push(JSON.stringify({ id, s: entry.state, at: entry.at, n: entry.tries, nextAt: entry.nextAt }));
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
      lines.push(JSON.stringify({ id, s: entry.state, at: entry.at, n: entry.tries, nextAt: entry.nextAt }));
    }
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, lines.join("\n") + "\n");
    renameSync(tmp, this.path);
  }

  get flushed(): boolean {
    return !this.dirty;
  }
}
