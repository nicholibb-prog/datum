import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { readMemInfo } from "@/lib/triage-ram";

const scripts = (JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> }).scripts;

describe("the desk runs from a plain Windows terminal", () => {
  it("no npm script uses syntax that only a Unix shell understands", () => {
    for (const [name, command] of Object.entries(scripts)) {
      expect(command, `${name}: NAME=value before a command`).not.toMatch(/(^|&&\s*)[A-Z_][A-Z0-9_]*=/);
      expect(command, `${name}: shell script or shell-only operator`).not.toMatch(/\.sh\b|\bexport\b|\$\(|'|;|(^|[^&])&([^&]|$)/);
    }
  });

  it("dev, build and start go through the launcher that sets their environment", () => {
    for (const mode of ["dev", "build", "start"]) expect(scripts[mode]).toBe(`node --experimental-strip-types --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/next-bind.mjs ${mode}`);
  });

  it("the memory gate has a reading on Windows, where /proc does not exist", () => {
    const noProc = () => {
      throw new Error("ENOENT");
    };
    const mem = readMemInfo(noProc, "win32");
    expect(mem!.totalKb).toBeGreaterThan(0);
    expect(mem!.availableKb).toBeLessThanOrEqual(mem!.totalKb);
    expect(readMemInfo(noProc, "darwin")).toBeNull();
  });

  it("the helper scripts start in plain Node, which knows nothing of the app's own import paths", () => {
    const dir = mkdtempSync(join(tmpdir(), "datum-scripts-"));
    // Port 9 answers nobody, so no desk and no Ollama is ever reached.
    const env = { ...process.env, DATUM_DIR: dir, PORT: "9", OLLAMA_HOST: "127.0.0.1:9" };
    const run = (script: string, ...args: string[]) => {
      const [, ...flags] = scripts[script]!.split(" ");
      const done = spawnSync(process.execPath, [...flags, ...args], { env, encoding: "utf8", timeout: 15_000 });
      return done.stdout + done.stderr;
    };
    expect(run("triage", "status")).toContain("The desk is not answering at http://127.0.0.1:9");
    expect(run("triage", "pause")).toContain("Sorting is paused");
    expect(existsSync(join(dir, "data", "OKKIN_PAUSE"))).toBe(true);
    expect(run("triage", "resume")).toContain("Sorting is on again");
    expect(existsSync(join(dir, "data", "OKKIN_PAUSE"))).toBe(false);
    expect(run("okkin", "health")).toContain("Ollama is not answering at http://127.0.0.1:9");
    const launcher = spawnSync(process.execPath, ["--experimental-strip-types", "scripts/next-bind.mjs", "nothing"], { env, encoding: "utf8", timeout: 15_000 });
    expect(launcher.stderr).toContain("usage: node scripts/next-bind.mjs");
  }, 60_000);
});
