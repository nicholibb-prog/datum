import { existsSync, mkdirSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Item 187: nothing stopped the desk when the disk filled. The failure mode is
 * ugly (a half-written ledger, a log that cannot be appended), so the guard is
 * deliberately small and early: at 500 MB free the marker appears and the
 * triage lane stops; at 1 GB it is cleared. The app keeps serving reads
 * throughout — this never kills the process.
 */
export const DISK_LOW_BYTES = 500 * 1024 * 1024;
export const DISK_RESUME_BYTES = 1024 * 1024 * 1024;
export const DISK_CHECK_MS = 5 * 60_000;

export interface DiskDecision {
  low: boolean;
  action: "mark" | "clear" | "none";
}

/** Pure, so the hysteresis is testable without a full disk. */
export function evaluateDisk(freeBytes: number, marked: boolean): DiskDecision {
  if (freeBytes < DISK_LOW_BYTES) return { low: true, action: marked ? "none" : "mark" };
  if (marked && freeBytes >= DISK_RESUME_BYTES) return { low: false, action: "clear" };
  return { low: marked, action: "none" };
}

export function diskMarkerPath(dir: string): string {
  return join(dir, "data", "DISK-LOW");
}

/** Reads free space and applies the marker; returns the current state. */
export function guardDisk(dir: string): DiskDecision {
  let freeBytes = Number.POSITIVE_INFINITY;
  try {
    const stats = statfsSync(dir);
    freeBytes = Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return { low: false, action: "none" };
  }
  const marker = diskMarkerPath(dir);
  const decision = evaluateDisk(freeBytes, existsSync(marker));
  try {
    if (decision.action === "mark") {
      mkdirSync(join(dir, "data"), { recursive: true });
      writeFileSync(marker, `low disk: ${Math.round(freeBytes / 1024 / 1024)} MB free\n`, { mode: 0o600 });
    } else if (decision.action === "clear") {
      rmSync(marker, { force: true });
    }
  } catch {
    /* the marker is advisory */
  }
  return decision;
}

/** True while the marker exists: the triage lane holds its work. */
export function diskLow(dir: string): boolean {
  return existsSync(diskMarkerPath(dir));
}
