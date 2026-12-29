/**
 * t2548: host memory gate for the Okkin lane. The lane loads a small model on
 * the same box the desk runs on; above OKKIN_RAM_LIMIT_PCT (70%) of total RAM
 * in use the lane is skipped for this pass. Rows wait, they are never dropped.
 *
 * "In use" is MemTotal - MemAvailable from /proc/meminfo: that already counts
 * reclaimable page cache as free, so a busy disk cache cannot lock the lane out.
 */
import { readFileSync } from "node:fs";
import { freemem, totalmem } from "node:os";

export interface MemInfo {
  totalKb: number;
  availableKb: number;
}

/** Windows reports memory that can be handed out at once as free, which is the number the gate wants. */
function windowsMemInfo(): MemInfo {
  return { totalKb: Math.round(totalmem() / 1024), availableKb: Math.round(freemem() / 1024) };
}

/** Reads /proc/meminfo (Linux) or asks Windows; null anywhere else (then: no gate). */
export function readMemInfo(read: (path: string) => string = (path) => readFileSync(path, "utf8"), platform: string = process.platform): MemInfo | null {
  if (platform === "win32") return windowsMemInfo();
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
