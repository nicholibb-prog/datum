// Load check for the Datum desk. Loopback only.
//
//   node --experimental-strip-types scripts/load-check.ts [--base URL]
//        [--burst 200] [--rounds 3] [--connections 50] [--duration 15] [--p95 1500]
//
// Part 1, burst: 200 requests fired at once at "/" and at "/api/events", three
//   rounds, a fresh connection per request (the shape Nick asked for).
// Part 2, keep-alive: 50 sockets reading back to back for 15 s on each route.
// Part 3, autocannon: the same 50 connections, as a cross-check.
// p95 is the linear-interpolation 95th percentile of per-request wall time.
//
// Geometry measured in this WSL (2026-11-14): 200 fresh connections alone take
// ~6-7 s to cycle through the kernel's TCP table, and a static 3 KB file
// answers in ~220 ms p50 under that storm. So the fresh-connection burst has
// its own budget; the keep-alive and autocannon rows use --p95.
import { Agent, request } from "node:http";
// autocannon ships no types; the callback params below are intentionally `any`.
// @ts-expect-error -- untyped CommonJS package
import autocannon from "autocannon";

const args = process.argv.slice(2);
function arg(name: string, fallback: string): string {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const base = arg("base", "http://127.0.0.1:43123");
const burst = Number(arg("burst", "200"));
const rounds = Number(arg("rounds", "3"));
const sockets = Number(arg("connections", "50"));
const duration = Number(arg("duration", "15"));
const p95Budget = Number(arg("p95", "1500"));
const burstBudget = Number(arg("burst-p95", "8000"));
const target = new URL(base);

interface Row {
  mode: string;
  route: string;
  requests: number;
  ok: number;
  errors: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

function once(path: string, agent: Agent | false): Promise<number> {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const req = request(
      { host: target.hostname, port: target.port, path, method: "GET", agent },
      (response) => {
        response.resume();
        response.on("end", () => resolve(Number(process.hrtime.bigint() - started) / 1e6));
      },
    );
    req.on("error", () => resolve(Number.POSITIVE_INFINITY));
    req.end();
  });
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = (sorted.length - 1) * p;
  const low = Math.floor(index);
  const high = Math.ceil(index);
  return Math.round(sorted[low] + (sorted[high] - sorted[low]) * (index - low));
}

function toRow(mode: string, route: string, times: number[]): Row {
  const good = times.filter(Number.isFinite).sort((a, b) => a - b);
  return {
    mode,
    route,
    requests: times.length,
    ok: good.length,
    errors: times.length - good.length,
    p50: percentile(good, 0.5),
    p95: percentile(good, 0.95),
    p99: percentile(good, 0.99),
    max: Math.round(good.at(-1) ?? 0),
  };
}

async function burstRun(route: string, path: string): Promise<Row> {
  const times: number[] = [];
  for (let round = 0; round < rounds; round += 1) {
    times.push(...(await Promise.all(Array.from({ length: burst }, () => once(path, false)))));
  }
  return toRow("burst", route, times);
}

async function keptRun(route: string, path: string): Promise<Row> {
  const agent = new Agent({ keepAlive: true, maxSockets: sockets });
  const times: number[] = [];
  const until = Date.now() + duration * 1000;
  await Promise.all(
    Array.from({ length: sockets }, async () => {
      while (Date.now() < until) times.push(await once(path, agent));
    }),
  );
  agent.destroy();
  return toRow("keepalive", route, times);
}

function sustained(route: string, path: string): Promise<Row> {
  type AutocannonResult = {
    errors?: number;
    non2xx?: number;
    requests: { total: number };
    latency: { p50: number; p95?: number; p97_5?: number; p99: number; max: number };
  };
  return new Promise((resolve, reject) => {
    autocannon({ url: `${base}${path}`, connections: sockets, duration, pipelining: 1, timeout: 20 }, (error: Error | null, result: AutocannonResult) => {
      if (error) {
        reject(error);
        return;
      }
      const errors = (result.errors ?? 0) + (result.non2xx ?? 0);
      resolve({
        mode: "autocannon",
        route,
        requests: result.requests.total,
        ok: result.requests.total - errors,
        errors,
        p50: result.latency.p50,
        p95: result.latency.p97_5 ?? result.latency.p95 ?? 0,
        p99: result.latency.p99,
        max: result.latency.max,
      });
    });
  });
}

const routes: Array<[string, string]> = [
  ["/", "/"],
  ["/api/events", "/api/events"],
];

process.stdout.write(`burst: ${burst} concurrent x ${rounds} rounds, fresh connection each\n`);
const rows: Row[] = [];
for (const [label, path] of routes) rows.push(await burstRun(label, path));

process.stdout.write(`keepalive: ${sockets} sockets for ${duration}s\n`);
for (const [label, path] of routes) rows.push(await keptRun(label, path));

process.stdout.write(`autocannon: ${sockets} connections for ${duration}s\n`);
for (const [label, path] of routes) rows.push(await sustained(label, path));

console.log(["mode", "route", "req", "ok", "errors", "p50", "p95", "p99", "max"].join("\t"));
for (const row of rows) console.log([row.mode, row.route, row.requests, row.ok, row.errors, row.p50, row.p95, row.p99, row.max].join("\t"));

const failed = rows.filter((row) => row.errors > 0);
const slow = rows.filter((row) => row.p95 > (row.mode === "burst" ? burstBudget : p95Budget));
for (const row of failed) console.log(`FAIL: ${row.errors} failed requests on ${row.mode} ${row.route}`);
for (const row of slow) console.log(`FAIL: p95 ${row.p95} ms over budget on ${row.mode} ${row.route}`);
console.log(failed.length === 0 && slow.length === 0 ? "LOAD-PASS" : "LOAD-FAIL");
process.exit(failed.length === 0 && slow.length === 0 ? 0 : 1);
