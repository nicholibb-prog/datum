import { readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../../", import.meta.url);

function read(path: string): string {
  return readFileSync(new URL(path, root), "utf8");
}

describe("ISS-056 ops scripts", () => {
  it("stops the whole process group, not just the loop's direct children", () => {
    const script = read("ops/datum-user.sh");
    expect(script).toMatch(/setsid/);
    expect(script).toMatch(/kill -TERM -- "-\$pg"/);
    expect(script).toMatch(/kill -KILL -- "-\$pg"/);
    // The old stop only did pkill -P, which left next-server orphaned.
    expect(script).not.toMatch(/^\s*pkill -P/m);
    // Loopback only.
    expect(script).toContain("BIND_HOST=127.0.0.1");
  });

  it("ships an executable smoke that uses 43199 and proves the stop", () => {
    const smoke = read("ops/datum-smoke.sh");
    expect(smoke).toContain("43199");
    expect(smoke).toContain("/api/events");
    expect(smoke).toContain("PASS-ISS-056");
    const mode = statSync(new URL("ops/datum-smoke.sh", root)).mode;
    expect(mode & 0o111).not.toBe(0);
  });

  it("documents chmod +x after unzip", () => {
    expect(read("ops/DATUM-USER-INSTALL.md")).toMatch(/chmod \+x/);
  });
});
