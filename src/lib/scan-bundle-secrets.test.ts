import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = "scripts/scan-bundle-secrets.mjs";

function run(dist: string) {
  const result = spawnSync(process.execPath, [SCRIPT, dist], {
    encoding: "utf8",
    env: { ...process.env, DASH_TOKEN: "", SESSION_SECRET: "", ANTHROPIC_API_KEY: "" },
  });
  return { code: result.status, body: result.stdout, err: result.stderr };
}

function fixture(files: Record<string, string>): string {
  const dist = mkdtempSync(join(tmpdir(), "datum-bundle-"));
  for (const [name, body] of Object.entries(files)) {
    const path = join(dist, "static", "chunks", name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, body);
  }
  return dist;
}

/**
 * G17: the bundle scan is the gate that proves no secret reaches the browser.
 * A scanner that cannot fail is worthless, so the negative case is tested as
 * hard as the positive one.
 */
describe("bundle secret scan (G17)", () => {
  it("passes a clean bundle", () => {
    const dist = fixture({ "app.js": "self.webpackChunk=[];function render(){return 1}" });
    const { code, body } = run(dist);
    expect(code).toBe(0);
    expect(JSON.parse(body).hits).toBe(0);
  });

  it("fails on every secret name and shape", () => {
    const cases = [
      "const t = process.env.DASH_TOKEN",
      "ANTHROPIC_API_KEY",
      "SESSION_SECRET",
      'fetch("/x", { headers: { authorization: "Bearer abc123" } })',
      'const k = "sk-abcdefghijklmnopqrstuvwx"',
    ];
    for (const source of cases) {
      const dist = fixture({ "leak.js": source });
      const { code, body } = run(dist);
      expect(code, source).toBe(1);
      expect(JSON.parse(body).hits, source).toBeGreaterThan(0);
    }
  });

  it("ignores the Tailwind mask-composite false positive", () => {
    const dist = fixture({ "app.css": ".mask{--tw-mask:sk-composite}" });
    expect(run(dist).code).toBe(0);
  });

  it("exits 2 when the dist directory is missing", () => {
    expect(run(join(tmpdir(), "datum-bundle-does-not-exist")).code).toBe(2);
  });

  // The real evidence run: present only after a build in this worktree.
  it("finds nothing in the built .next-r12/static", () => {
    if (!existsSync(".next-r12/static")) return;
    const { code, body } = run(".next-r12");
    expect(code, body).toBe(0);
  });
});
