#!/usr/bin/env node
/**
 * G21: 0 dead exports. A value export (function, const, class) that no other
 * file references is dead: either wire it or delete it. The scan also reports
 * exports that are only referenced inside their own module -- the `export` is
 * redundant there, but the code is live, so that is a warning, not a failure.
 *
 * Type-only exports (interface/type) are erased at runtime and are the module
 * contract; they are counted, not failed, for the same reason.
 *
 * Run: node scripts/dead-exports.mjs [--verbose]
 * Exit: 0 when no dead value export is found, 1 otherwise.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const SRC = join(ROOT, "src");
const verbose = process.argv.includes("--verbose");
const CODE = /\.(ts|tsx|mts|mjs)$/;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (CODE.test(name)) out.push(path);
  }
  return out;
}

const files = [...walk(SRC), ...walk(join(ROOT, "e2e")), ...walk(join(ROOT, "scripts"))];
const text = new Map(files.map((file) => [file, readFileSync(file, "utf8")]));

const declaration = /^export\s+(?:async\s+)?(function|const|let|class|interface|type|enum)\s+([A-Za-z0-9_]+)/gm;
const declared = [];
for (const [file, body] of text) {
  if (!file.startsWith(SRC)) continue;
  for (const match of body.matchAll(declaration)) {
    declared.push({ file, kind: match[1], name: match[2] });
  }
}

const dead = [];
const redundant = [];
const typeOnly = [];
for (const { file, kind, name } of declared) {
  const word = new RegExp(`\\b${name}\\b`, "g");
  let outside = 0;
  for (const [other, body] of text) {
    if (other !== file && word.test(body)) {
      outside += 1;
      break;
    }
  }
  if (outside > 0) continue;
  const entry = { file: relative(ROOT, file), name, kind };
  if (kind === "interface" || kind === "type") typeOnly.push(entry);
  else if ((text.get(file).match(word) ?? []).length > 1) redundant.push(entry);
  else dead.push(entry);
}

const show = (rows) => rows.sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name));
console.log(`dead-exports: ${declared.length} value/type exports scanned in src/`);

if (dead.length > 0) {
  console.error(`\nDEAD (no reference anywhere else; wire or delete): ${dead.length}`);
  for (const row of show(dead)) console.error(`  ${row.file}  ${row.kind} ${row.name}`);
} else {
  console.log("DEAD (no reference anywhere else): 0");
}

if (verbose) {
  console.log(`\nREDUNDANT (referenced only inside its own module): ${redundant.length}`);
  for (const row of show(redundant)) console.log(`  ${row.file}  ${row.kind} ${row.name}`);
}
console.log(`REDUNDANT (referenced only inside its own module): ${redundant.length}${verbose ? "" : " (--verbose to list)"}`);
console.log(`TYPE-ONLY (erased at runtime, module contract): ${typeOnly.length}${verbose ? "" : " (--verbose to list)"}`);
if (verbose) for (const row of show(typeOnly)) console.log(`  ${row.file}  ${row.kind} ${row.name}`);

process.exit(dead.length > 0 ? 1 : 0);
