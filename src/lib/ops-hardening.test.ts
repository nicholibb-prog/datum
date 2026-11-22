import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relative: string) => readFileSync(new URL(`../../${relative}`, import.meta.url), "utf8");

describe("systemd unit (item 178)", () => {
  it("runs from the operator home, loads the env file, and locks the system down", () => {
    const unit = read("ops/datum.service");
    expect(unit).toContain("WorkingDirectory=%h/datum");
    expect(unit).not.toContain("/opt/datum");
    expect(unit).toMatch(/^EnvironmentFile=-%h\/datum\/ops\/datum\.env$/m);
    expect(unit).toMatch(/^ProtectSystem=strict$/m);
    expect(unit).toMatch(/^ProtectHome=read-only$/m);
    expect(unit).toMatch(/^ReadWritePaths=%h\/datum\/data$/m);
    expect(unit).toMatch(/^PrivateTmp=yes$/m);
    expect(unit).toContain("BIND_HOST=127.0.0.1");
    expect(unit).not.toMatch(/DASH_TOKEN\s*=/);
    expect(unit).not.toMatch(/SESSION_SECRET\s*=/);
  });
});

describe("backup script (item 179)", () => {
  it("keeps the signing key, node_modules, .next and logs out of the archive", () => {
    const script = read("ops/datum-backup.sh");
    expect(script).toContain("--exclude='./data/session-secret'");
    expect(script).toContain("--exclude='./node_modules'");
    expect(script).toContain("--exclude='./.next'");
    expect(script).toMatch(/--exclude='\.\/data\/\*\.log'/);
    expect(script).toContain("chmod 600");
    expect(script).toContain("umask 077");
    expect(script).toContain("refusing to write the backup inside the project");
  });
});
