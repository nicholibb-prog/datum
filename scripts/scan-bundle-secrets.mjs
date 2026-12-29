#!/usr/bin/env node
/**
 * G17: no secret may reach the client bundle. Run after `next build`:
 *
 *   node scripts/scan-bundle-secrets.mjs [distDir]      # default .next
 *
 * Scans `<dist>/static` (the only directory the browser can download) for the
 * names and shapes of the secrets this app uses, plus the live values when the
 * environment carries them. Exit 1 on any hit, so CI can gate on it.
 *
 * Why names and not just values: a name in the bundle means the value is one
 * `NEXT_PUBLIC_` slip away, and it tells an attacker which variable to hunt
 * for. Zero is the only acceptable count.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const PATTERNS = [
  { id: "DASH_TOKEN", re: /DASH_TOKEN/g },
  { id: "ANTHROPIC_API_KEY", re: /ANTHROPIC_API_KEY/g },
  { id: "SESSION_SECRET", re: /SESSION_SECRET/g },
  // A key shape, not the bare prefix: minified Tailwind CSS contains
  // `mask-composite`, which matched a bare `sk-` 18 times and taught us
  // nothing. Real OpenAI-style keys are 20+ characters after the prefix.
  { id: "sk-", re: /sk-[A-Za-z0-9_-]{20,}/g },
  { id: "Bearer ", re: /Bearer /g },
  // A value that is present in the environment must not appear either.
  ...["DASH_TOKEN", "SESSION_SECRET", "ANTHROPIC_API_KEY"].flatMap((name) => {
    const value = (process.env[name] ?? "").trim();
    return value.length >= 8
      ? [{ id: `value:${name}`, re: new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g") }]
      : [];
  }),
];

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

function main() {
  const dist = (process.argv[2] ?? ".next").replace(/\/$/, "");
  const root = join(dist, "static");
  let files;
  try {
    if (!statSync(root).isDirectory()) throw new Error("not a directory");
    files = walk(root);
  } catch {
    console.error(`scan-bundle-secrets: ${root} not found — run the build first`);
    process.exit(2);
  }

  const hits = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const { id, re } of PATTERNS) {
      re.lastIndex = 0;
      let match;
      while ((match = re.exec(text)) !== null) {
        const line = text.slice(0, match.index).split("\n").length;
        hits.push({ pattern: id, file: relative(dist, file), line, sample: match[0].slice(0, 40) });
      }
    }
  }

  const bytes = files.reduce((sum, file) => sum + statSync(file).size, 0);
  console.log(
    JSON.stringify(
      {
        dist,
        files: files.length,
        bytes,
        patterns: PATTERNS.map((pattern) => pattern.id),
        hits: hits.length,
        detail: hits.slice(0, 50),
      },
      null,
      2,
    ),
  );
  process.exit(hits.length === 0 ? 0 : 1);
}

main();
