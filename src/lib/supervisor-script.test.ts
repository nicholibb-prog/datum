import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const OPS = resolve(__dirname, "../../ops");
const supervise = readFileSync(resolve(OPS, "datum-supervise.sh"), "utf8");
const env = readFileSync(resolve(OPS, "datum-env.sh"), "utf8");
const user = readFileSync(resolve(OPS, "datum-user.sh"), "utf8");

describe("datum-env.sh", () => {
  it("pins the loopback bind and the port", () => {
    expect(env).toMatch(/export PORT=43123/);
    expect(env).toMatch(/export BIND_HOST=127\.0\.0\.1/);
    expect(env).not.toMatch(/0\.0\.0\.0/);
  });

  it("requires Node 22 or newer and sorts nvm versions numerically", () => {
    expect(env).toMatch(/experimental-strip-types|Node >= 22|>= 22/);
    expect(env).toMatch(/sort -V \| tail -1/);
    expect(env).toMatch(/exit 78/);
  });
});

describe("datum-user.sh", () => {
  it("sources the shared environment before reading PORT", () => {
    expect(user.indexOf("datum-env.sh")).toBeGreaterThan(0);
    expect(user.indexOf("datum-env.sh")).toBeLessThan(user.indexOf("PIDFILE="));
  });
});

describe("datum-supervise.sh", () => {
  it("offers run, ensure, status, stop, resume, and restart", () => {
    for (const verb of ["run", "ensure", "status", "stop", "resume", "restart"]) expect(supervise).toContain(verb);
    expect(supervise).toMatch(/usage: \$0 run\|ensure\|status\|stop\|resume\|restart/);
  });

  it("restart is stop+resume, and stop also kills an app whose pidfile is gone (geo6)", () => {
    expect(supervise).toMatch(/restart\)/);
    const stopBody = supervise.slice(supervise.indexOf("stop_app() {"), supervise.indexOf("run_loop() {"));
    // The port's own pid is added to the kill list, so a missing pidfile cannot
    // leave the old server on :43123 (a "run loop is booting" livelock).
    expect(stopBody).toMatch(/port_owner_pid/);
    expect(stopBody.indexOf("port_owner_pid")).toBeLessThan(stopBody.indexOf("kill -TERM"));
    const restart = supervise.slice(supervise.indexOf("  restart)"), supervise.indexOf("\nesac"));
    expect(restart).toMatch(/stop_all/);
    expect(restart).toMatch(/ensure/);
  });

  it("is idempotent: ensure returns before starting when the supervisor group lives", () => {
    const ensureBody = supervise.slice(supervise.indexOf("ensure() {"), supervise.indexOf("status() {"));
    expect(ensureBody).toMatch(/already running/);
    expect(ensureBody.indexOf("already running")).toBeLessThan(ensureBody.indexOf("setsid nohup"));
  });

  it("caps restarts: budget per span then a cool-down", () => {
    expect(supervise).toMatch(/BUDGET="\$\{DATUM_BUDGET:-6\}"/);
    expect(supervise).toMatch(/SPAN="\$\{DATUM_SPAN:-300\}"/);
    expect(supervise).toMatch(/COOL="\$\{DATUM_COOL:-180\}"/);
    expect(supervise).toMatch(/restart budget .*exhausted/);
  });

  it("does not fight a port it does not own", () => {
    expect(supervise).toMatch(/port_owner_pid/);
    expect(supervise).toMatch(/not starting another/);
  });

  it("restarts a hung app only after HANG_LIMIT misses", () => {
    expect(supervise).toMatch(/HANG_LIMIT="\$\{DATUM_HANG_LIMIT:-3\}"/);
    expect(supervise).toMatch(/hung; killing group/);
  });

  it("probes the cheap health route, not the page (item 181)", () => {
    const probe = supervise.slice(supervise.indexOf("http_code() {"), supervise.indexOf("group_alive() {"));
    expect(probe).toContain("/api/health");
    expect(probe).toMatch(/--max-time 5/);
    expect(probe).not.toMatch(/\$PORT\/"/);
  });

  it("respects an operator stop marker", () => {
    expect(supervise).toMatch(/datum-stopped/);
    expect(supervise).toMatch(/stopped on purpose/);
  });
});
