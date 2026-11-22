/**
 * t2548: the hard daily DeepSeek budget guard.
 *
 * One append-only JSON-lines file of {ev:"reserve",id,day,usd} and
 * {ev:"settle",id,day,usd} records. The day is the Mountain Time calendar day
 * (America/Denver, DST aware). Every batch reserves its estimated cost before
 * the call and settles the real cost after; a reservation that is never
 * settled (crash, restart) still counts, so a restart can never re-open the
 * budget. When reserved >= budget the lane pauses; the next MT day re-opens it
 * and rows wait in the meantime (never dropped).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export interface BudgetReservation {
  id: string;
  day: string;
  usd: number;
  settled: boolean;
}

export interface BudgetSnapshot {
  day: string;
  spentUsd: number;
  budgetUsd: number;
  remainingUsd: number;
  paused: boolean;
}

const MT_FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Denver",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The Mountain Time calendar day of an epoch ms, as YYYY-MM-DD. */
export function mtDay(at: number = Date.now()): string {
  return MT_FORMAT.format(new Date(at));
}

export function roundUsd(value: number): number {
  return Math.round(value * 1e4) / 1e4;
}

export class BudgetGuard {
  readonly path: string | null;
  private readonly budgetUsd: number;
  private readonly reservations = new Map<string, BudgetReservation>();
  private seq = 0;

  constructor(path: string | null, budgetUsd: number) {
    this.path = path;
    this.budgetUsd = Math.max(0, budgetUsd);
    if (path && existsSync(path)) this.load();
  }

  private load(): void {
    let text = "";
    try {
      text = readFileSync(this.path!, "utf8");
    } catch {
      return;
    }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line) as { ev?: string; id?: string; day?: string; usd?: number };
        if (!rec.id || typeof rec.day !== "string") continue;
        if (rec.ev === "reserve") {
          this.reservations.set(rec.id, { id: rec.id, day: rec.day, usd: Number(rec.usd) || 0, settled: false });
        } else if (rec.ev === "settle") {
          const prev = this.reservations.get(rec.id);
          if (prev) {
            prev.usd = Number(rec.usd) || 0;
            prev.settled = true;
          } else {
            this.reservations.set(rec.id, { id: rec.id, day: rec.day, usd: Number(rec.usd) || 0, settled: true });
          }
        }
      } catch {
        // A torn line from a crash is skipped; its reservation is one batch.
      }
    }
  }

  private append(rec: Record<string, unknown>): void {
    if (!this.path) return;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(this.path, JSON.stringify(rec) + "\n");
    } catch {
      // Stays in memory: the guard still holds for this process.
    }
  }

  /** Everything reserved on `day` (settled and not). */
  spent(day: string): number {
    let sum = 0;
    for (const reservation of this.reservations.values()) if (reservation.day === day) sum += reservation.usd;
    return roundUsd(sum);
  }

  snapshot(now: number = Date.now()): BudgetSnapshot {
    const day = mtDay(now);
    const spentUsd = this.spent(day);
    return {
      day,
      spentUsd,
      budgetUsd: this.budgetUsd,
      remainingUsd: roundUsd(Math.max(0, this.budgetUsd - spentUsd)),
      paused: spentUsd >= this.budgetUsd,
    };
  }

  /** Paused for today, or when this estimated cost would pass the cap. */
  allows(estimateUsd: number, now: number = Date.now()): boolean {
    const snap = this.snapshot(now);
    if (snap.paused) return false;
    return roundUsd(snap.spentUsd + Math.max(0, estimateUsd)) <= snap.budgetUsd;
  }

  /** Books an estimate and returns its id, or null when the budget says no. */
  reserve(estimateUsd: number, now: number = Date.now()): string | null {
    if (!this.allows(estimateUsd, now)) return null;
    const day = mtDay(now);
    this.seq += 1;
    const id = `${day}-${now.toString(36)}-${this.seq.toString(36)}`;
    const reservation: BudgetReservation = { id, day, usd: roundUsd(Math.max(0, estimateUsd)), settled: false };
    this.reservations.set(id, reservation);
    this.append({ ev: "reserve", id, day, usd: reservation.usd });
    return id;
  }

  /** Replaces a reservation with the real cost (a crash keeps the estimate). */
  settle(id: string, actualUsd: number): void {
    const prev = this.reservations.get(id);
    if (!prev) return;
    prev.usd = roundUsd(Math.max(0, actualUsd));
    prev.settled = true;
    this.append({ ev: "settle", id, day: prev.day, usd: prev.usd });
  }
}
