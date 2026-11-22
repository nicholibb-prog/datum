/**
 * t2560: proof that `ops/datum-supervise.sh ensure` -- the verb the Windows
 * GeoDatum task runs every 15 min -- does NOTHING while data/datum-stopped
 * exists: no marker removal, no supervisor, no app.
 *
 * It runs the real script with its own DATUM_DIR, copied into a throwaway tree
 * together with datum-env.sh. Only the /proc scan path is redirected (to a
 * fake /proc holding nothing that looks like a supervisor), so the test can
 * never see -- or signal -- the live desk, and a wrongly-started supervisor
 * would have to come from this sandbox (and is recorded).
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");

function fixture(): { dir: string; marker: string } {
  const dir = mkdtempSync(join(tmpdir(), "t2560-supervise-"));
  mkdirSync(join(dir, "ops"), { recursive: true });
  mkdirSync(join(dir, "data"), { recursive: true });
  mkdirSync(join(dir, "proc", "4242"), { recursive: true });
  writeFileSync(join(dir, "proc", "4242", "cmdline"), "bash\0wrapper\0");
  for (const file of ["datum-env.sh", "datum-supervise.sh"]) {
    const src = readFileSync(join(ROOT, "ops", file), "utf8");
    const text = file === "datum-supervise.sh" ? src.replace(/\/proc(?=\/)/g, join(dir, "proc")) : src;
    writeFileSync(join(dir, "ops", file), text);
    chmodSync(join(dir, "ops", file), 0o755);
  }
  // The app loop the supervisor would start: it only records that it ran.
  const user = join(dir, "ops", "datum-user.sh");
  writeFileSync(user, `#!/usr/bin/env bash\necho "started" >>"$DATUM_DIR/data/started.txt"\n`);
  chmodSync(user, 0o755);
  // `nohup "datum-supervise.sh run"` in the sandbox must not loop forever:
  // stop it is not needed because it never gets started (that is the test).
  const marker = join(dir, "data", "datum-stopped");
  writeFileSync(marker, "");
  return { dir, marker };
}

function ensure(dir: string, times: number): string {
  const env = { ...process.env, DATUM_DIR: dir, PORT: "9", DATUM_PORT: "9" };
  let out = "";
  for (let i = 0; i < times; i += 1) {
    out += execFileSync("/bin/bash", [join(dir, "ops", "datum-supervise.sh"), "ensure"], { env, encoding: "utf8", timeout: 30_000 });
  }
  return out;
}

describe("t2560: supervise ensure respects data/datum-stopped", () => {
  it("leaves the marker, starts no supervisor and no app, and says stopped", () => {
    const { dir, marker } = fixture();
    // Twice: the 15-minute task fires again while the desk is stopped.
    const out = ensure(dir, 2);
    const lines = out.split("\n").filter((line) => line.startsWith("stopped on purpose:") || line.startsWith("already running"));
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).toMatch(/^stopped on purpose/);
    expect(existsSync(marker)).toBe(true);
    expect(existsSync(join(dir, "data", "datum-supervisor.pid"))).toBe(false);
    expect(existsSync(join(dir, "data", "started.txt"))).toBe(false);
    const log = readFileSync(join(dir, "data", "datum-supervisor.log"), "utf8");
    expect(log).toMatch(/stop marker present; leaving the desk stopped/);
    expect(log).not.toMatch(/clearing/);
    expect(log).not.toMatch(/supervisor \d+ up/);
    void ROOT;
  });
});
