/**
 * The seeded desk the browser checks run against: the production build
 * (`npm run build` first) on its own port, with DATUM_SEED=1, so no feed and no
 * model is ever called.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);

/** The live desk's port. A check must never talk to it by accident. */
export const LIVE_PORT = 43123;

export function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

export function hasBuild(root) {
  return existsSync(join(root, (process.env.DATUM_DIST_DIR ?? "").trim() || ".next", "BUILD_ID"));
}

export function startServer({ root, port, log = [] }) {
  if (port === LIVE_PORT) throw new Error(`port ${port} is the live desk; pick another`);
  const env = { ...process.env, DATUM_SEED: "1", NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production" };
  // The checks open the page without a token, and must not reach a model.
  for (const name of ["DASH_TOKEN", "CREW_BRIDGE_TOKEN"]) delete env[name];
  const child = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let exited = false;
  const gone = new Promise((done) => {
    child.on("exit", () => {
      exited = true;
      done();
    });
    child.on("error", (error) => {
      log.push(`${error.message}\n`);
      exited = true;
      done();
    });
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      log.push(chunk);
      if (log.length > 4000) log.shift();
    });
  }
  return {
    base: `http://127.0.0.1:${port}`,
    log,
    exited: () => exited,
    async stop() {
      if (exited) return;
      child.kill("SIGTERM");
      await Promise.race([gone, sleep(3000)]);
      if (!exited) child.kill("SIGKILL");
    },
  };
}

/** Wait until `path` answers 200. Returns the time it took, or throws with the server's last lines. */
export async function waitForServer(server, path = "/api/health?probe=1", timeoutMs = 60_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs && !server.exited()) {
    try {
      const response = await fetch(`${server.base}${path}`, { signal: AbortSignal.timeout(3000) });
      await response.arrayBuffer();
      if (response.status === 200) return Date.now() - started;
    } catch {
      /* not up yet */
    }
    await sleep(100);
  }
  throw new Error(`the desk did not answer on ${server.base}\n${server.log.join("").split("\n").slice(-15).join("\n")}`);
}

/** Nearest-rank percentile of a numeric sample (q in 0..1). */
export function percentile(values, q) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
}
