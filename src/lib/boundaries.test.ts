import { readFileSync } from "node:fs";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * G21: the layer rules in docs/MODULES.md, as a test.
 *
 * A boundary that is only written down is a wish. These two are the ones that
 * actually break when someone is in a hurry: the domain reaching for React (and
 * becoming untestable without a DOM) and a view reaching for the server (and
 * failing at render time on the client).
 */
const SRC = new URL("../", import.meta.url).pathname;

function files(dir: string, ext: RegExp): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(SRC, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...files(rel, ext));
    else if (ext.test(entry.name)) out.push(rel);
  }
  return out;
}

const imports = (file: string): string[] =>
  [...readFileSync(join(SRC, file), "utf8").matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);

describe("module boundaries (docs/MODULES.md, G21)", () => {
  it("src/lib never imports React, Next, or a component", () => {
    const offenders: string[] = [];
    for (const file of files("lib", /\.ts$/)) {
      // Test helpers live in src/test/ for exactly this reason: the harness
      // mounts React, so it cannot be part of the domain layer.
      if (file.endsWith(".test.ts")) continue;
      for (const spec of imports(file)) {
        if (/^react($|\/)/.test(spec) || /^next(\/|$)/.test(spec) || spec.startsWith("@/components")) {
          offenders.push(`${file} -> ${spec}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("src/components never imports the server runtime or the filesystem", () => {
    const offenders: string[] = [];
    for (const file of files("components", /\.tsx?$/)) {
      if (/\.test\.tsx?$/.test(file)) continue;
      for (const spec of imports(file)) {
        if (/^next\/server$/.test(spec) || /^node:(fs|child_process|net|dns)$/.test(spec)) {
          offenders.push(`${file} -> ${spec}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
