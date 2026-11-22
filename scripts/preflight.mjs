#!/usr/bin/env node
/**
 * Item 192: this box's default `node` is 18.19.1 (the project needs >= 22.6
 * for `--experimental-strip-types`). Before this check, `npm start` from a
 * fresh shell died with a stack trace; now it says what is wrong and how to fix
 * it. Wired as `prestart`/`predev`/`prebuild`, which npm runs with the same
 * interpreter the real command would use.
 */
import { fileURLToPath } from "node:url";

export const MIN_NODE = "22.6.0";

/** True when `version` (e.g. "v22.12.0") satisfies the floor. */
export function nodeOk(version) {
  const parts = String(version).replace(/^v/, "").split(".").map(Number);
  const [major = 0, minor = 0, patch = 0] = parts;
  if (![major, minor, patch].every(Number.isFinite)) return false;
  const floor = MIN_NODE.split(".").map(Number);
  if (major !== floor[0]) return major > floor[0];
  if (minor !== floor[1]) return minor > floor[1];
  return patch >= floor[2];
}

function main() {
  // `--check <version>` lets the test suite exercise the floor without needing
  // a second Node install (`node scripts/preflight.mjs --check 18.19.1`).
  if (process.argv[2] === "--check" && process.argv[3]) {
    process.exit(nodeOk(process.argv[3]) ? 0 : 1);
  }
  if (nodeOk(process.versions.node)) return;
  console.error(
    `Node ${MIN_NODE}+ required; found v${process.versions.node}.\n` +
      "Use ops/datum-env.sh (it selects ~/.local/node-v22.12.0-linux-x64/bin) " +
      "or put that bin directory first on PATH.",
  );
  process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
