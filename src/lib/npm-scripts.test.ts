import { readFileSync } from "node:fs";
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
});
