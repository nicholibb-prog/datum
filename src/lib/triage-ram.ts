/**
 * t2548: host memory gate for the Okkin lane. The lane loads a small model on
 * the same box the desk runs on; above OKKIN_RAM_LIMIT_PCT (70%) of total RAM
 * in use the lane is skipped for this pass. Rows wait, they are never dropped.
 *
 * "In use" is MemTotal - MemAvailable from /proc/meminfo: that already counts
 * reclaimable page cache as free, so a busy disk cache cannot lock the lane out.
 */
import { readFileSync } from "node:fs";

export interface MemInfo {
  totalKb: number;
  availableKb: number;
}

/** Reads /proc/meminfo; null when the file is unreadable (then: no gate). */
export function readMemInfo(read: (path: string) => string = (path) => readFileSync(path, "utf8")): MemInfo | null {
  let text: string;
  try {
    text = read("/proc/meminfo");
  } catch {
    return null;
  }
  const total = /^MemTotal:\s+(\d+)\s+kB/m.exec(text);
  const avail = /^MemAvailable:\s+(\d+)\s+kB/m.exec(text);
  if (!total || !avail) return null;
  return { totalKb: Number(total[1]), availableKb: Number(avail[1]) };
}

export function usedPct(mem: MemInfo | null): number | null {
  if (!mem || mem.totalKb <= 0) return null;
  const used = Math.max(0, mem.totalKb - mem.availableKb);
  return Math.round((used / mem.totalKb) * 1000) / 10;
}

export type RamGate = { ok: true; usedPct: number | null } | { ok: false; usedPct: number; limitPct: number };

/** Should the Okkin lane run now? A failed memory read does not block it. */
export function ramGate(limitPct: number, mem: MemInfo | null): RamGate {
  const pct = usedPct(mem);
  if (pct === null) return { ok: true, usedPct: null };
  return pct > limitPct ? { ok: false, usedPct: pct, limitPct } : { ok: true, usedPct: pct };
}
