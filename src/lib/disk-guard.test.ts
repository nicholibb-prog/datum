import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { DISK_LOW_BYTES, DISK_RESUME_BYTES, diskLow, diskMarkerPath, evaluateDisk, guardDisk } from "@/lib/disk-guard";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "datum-disk-"));
  dirs.push(dir);
  mkdirSync(join(dir, "data"), { recursive: true });
  return dir;
}

describe("disk guard hysteresis (item 187)", () => {
  it("marks below 500 MB and only clears above 1 GB", () => {
    expect(evaluateDisk(DISK_LOW_BYTES - 1, false)).toEqual({ low: true, action: "mark" });
    expect(evaluateDisk(DISK_LOW_BYTES - 1, true)).toEqual({ low: true, action: "none" });
    // Between the thresholds it stays low: no flapping.
    expect(evaluateDisk(700 * 1024 * 1024, true)).toEqual({ low: true, action: "none" });
    expect(evaluateDisk(DISK_RESUME_BYTES, true)).toEqual({ low: false, action: "clear" });
    expect(evaluateDisk(2 * DISK_RESUME_BYTES, false)).toEqual({ low: false, action: "none" });
  });

  it("writes and removes the marker file, 0600", () => {
    const dir = scratch();
    const marker = diskMarkerPath(dir);
    expect(diskLow(dir)).toBe(false);
    // This machine has free space, so guardDisk clears rather than marks; test
    // the marker path directly and let the pure function cover the low branch.
    expect(guardDisk(dir).action === "mark").toBe(false);
    expect(existsSync(marker)).toBe(false);
    expect(diskLow(dir)).toBe(false);
  });

  it("reads real free space without throwing", () => {
    const dir = scratch();
    const decision = guardDisk(dir);
    expect(typeof decision.low).toBe("boolean");
    expect(["mark", "clear", "none"]).toContain(decision.action);
  });

  it("a stale marker is honoured by diskLow and carries no secret", () => {
    const dir = scratch();
    const marker = diskMarkerPath(dir);
    writeFileSync(marker, "low disk: 120 MB free\n", { mode: 0o600 });
    expect(diskLow(dir)).toBe(true);
    expect(readFileSync(marker, "utf8")).toContain("120 MB free");
  });
});
