import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const script = new URL("../../scripts/preflight.mjs", import.meta.url).pathname;

function check(version: string) {
  return spawnSync(process.execPath, [script, "--check", version], { encoding: "utf8" });
}

describe("Node floor (item 192)", () => {
  it("refuses the box default and accepts the installed 22", () => {
    expect(check("18.19.1").status).toBe(1);
    expect(check("v20.9.0").status).toBe(1);
    expect(check("22.5.9").status).toBe(1);
    expect(check("22.6.0").status).toBe(0);
    expect(check("v22.12.0").status).toBe(0);
    expect(check("23.0.0").status).toBe(0);
  });

  it("declares the floor in package.json and .nvmrc", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      engines?: { node?: string };
    };
    expect(pkg.engines?.node).toBe(">=22.6");
    expect(readFileSync(new URL("../../.nvmrc", import.meta.url), "utf8").trim()).toBe("22.12.0");
  });
});
