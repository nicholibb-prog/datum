/**
 * The browser suite: one command, its own seeded desk, a real browser.
 *
 *   npm run build
 *   npm run test:e2e:all
 *   node e2e/run-all.mjs axe keyboard      # only the named checks
 *
 * It starts the production build on DATUM_E2E_PORT (43127 by default), runs each
 * check below against it, writes logs and screenshots to e2e/artifacts/, stops
 * the server, and exits 1 if anything failed.
 */
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { hasBuild, startServer, waitForServer } from "./lib/server.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const ARTIFACTS = join(HERE, "artifacts");
const PORT = Number(process.env.DATUM_E2E_PORT ?? 43127);
/** A stuck browser must not hold CI for ever. Every check finishes in well under half of this. */
const CHECK_TIMEOUT_MS = 180_000;

const ALL = ["nest", "keyboard", "webgl", "visual", "contrast", "sr-order", "axe"];
const wanted = process.argv.slice(2);
const unknown = wanted.filter((name) => !ALL.includes(name));
if (unknown.length > 0) {
  console.error(`e2e/run-all: no check called ${unknown.join(", ")}. Known: ${ALL.join(", ")}`);
  process.exit(2);
}
const checks = wanted.length > 0 ? wanted : ALL;

if (!hasBuild(ROOT)) {
  console.error("e2e/run-all: no production build found. Run `npm run build` first.");
  process.exit(2);
}
rmSync(ARTIFACTS, { recursive: true, force: true });
mkdirSync(ARTIFACTS, { recursive: true });

async function run(name, base) {
  const started = Date.now();
  const output = [];
  const child = spawn(process.execPath, [join(HERE, `${name}.mjs`), "--base", base], {
    cwd: ROOT,
    env: { ...process.env, DATUM_E2E_ARTIFACTS: ARTIFACTS },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      output.push(chunk);
      process.stdout.write(chunk);
    });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, CHECK_TIMEOUT_MS);
  // "close", not "exit", so the piped output is complete before it is written.
  const exitCode = await new Promise((done) => child.on("close", done));
  clearTimeout(timer);
  writeFileSync(join(ARTIFACTS, `${name}.log`), output.join(""));
  return { name, exitCode, timedOut, seconds: (Date.now() - started) / 1000 };
}

const server = startServer({ root: ROOT, port: PORT });
const results = [];
try {
  await waitForServer(server);
  for (const name of checks) {
    console.log(`\n== ${name}`);
    results.push(await run(name, server.base));
  }
} catch (error) {
  console.error(`e2e/run-all: ${error.message}`);
  results.push({ name: "server", exitCode: 2, timedOut: false, seconds: 0 });
} finally {
  await server.stop();
  writeFileSync(join(ARTIFACTS, "server.log"), server.log.join(""));
}

console.log("");
for (const result of results) {
  const verdict = result.exitCode === 0 ? "PASS" : result.timedOut ? "FAIL (timeout)" : "FAIL";
  console.log(`  ${result.name.padEnd(10)} ${result.seconds.toFixed(1).padStart(6)}s  ${verdict}`);
}
const ok = results.every((result) => result.exitCode === 0);
console.log(ok ? "e2e/run-all: PASS" : "e2e/run-all: FAIL (logs in e2e/artifacts/)");
process.exit(ok ? 0 : 1);
