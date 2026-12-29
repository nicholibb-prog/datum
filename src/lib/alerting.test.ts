import { describe, expect, it } from "vitest";

import { DESK_STALE_MS, deskStatus, FEED_FAIL_LIMIT, START_LIMIT_MS, type StatusInput } from "@/lib/desk-status";
import { evaluate, STRIKES } from "../../scripts/datum-alert.mjs";

const healthy: StatusInput = {
  warm: true,
  ageMs: 30_000,
  upMs: 60 * 60_000,
  headlines: 512,
  stale: false,
  sources: 118,
  failed: ["one-is-always-down"],
  synthetic: false,
  triage: { state: "ok", message: "Claude is sorting headlines." },
};
const deskStale: StatusInput = { ...healthy, ageMs: DESK_STALE_MS + 60_000 };
const feedBad: StatusInput = { ...healthy, failed: Array.from({ length: FEED_FAIL_LIMIT + 1 }, (_, index) => `feed-${index}`) };
const laneBad: StatusInput = { ...healthy, triage: { state: "down", message: "Claude is out of credit. New headlines keep their word-rule labels until then." } };

describe("the traffic light", () => {
  it.each<[string, StatusInput, "green" | "amber" | "red", RegExp]>([
    ["everything works", healthy, "green", /up to date with 512 headlines/],
    ["sample headlines", { ...healthy, synthetic: true, ageMs: 99 * 60_000 }, "green", /sample headlines/],
    ["just started", { ...healthy, warm: false, ageMs: null, upMs: 20_000 }, "amber", /is starting/],
    ["never got going", { ...healthy, warm: false, ageMs: null, upMs: START_LIMIT_MS + 1 }, "red", /No headlines have arrived in the 3 minutes/],
    ["stopped publishing", deskStale, "red", /not been updated for 11 minutes/],
    ["no internet", { ...healthy, stale: true, failed: ["a"] }, "red", /No news source is answering/],
    ["many sources down", feedBad, "amber", /6 of 118 sources are not answering \(feed-0, feed-1/],
    ["the model is down", laneBad, "amber", /^Claude is out of credit/],
    ["the owner paused sorting", { ...healthy, triage: { state: "paused", message: "Sorting is paused." } }, "green", /up to date/],
    ["no model was ever set up", { ...healthy, triage: { state: "off", message: "No model is set up." } }, "green", /up to date/],
    ["the worst of several counts", { ...laneBad, ageMs: DESK_STALE_MS * 2 }, "red", /not been updated/],
  ])("%s", (_name, input, light, reason) => {
    const answer = deskStatus(input);
    expect(answer.status).toBe(light);
    expect(answer.reason).toMatch(reason);
    expect(answer.checks.map((check) => check.id)).toEqual(["desk", "sources", "sorting"]);
  });
});

function run(inputs: StatusInput[]) {
  let state = {};
  const lines: string[] = [];
  for (const input of inputs) {
    const next = evaluate(deskStatus(input).checks, state);
    state = next.state;
    lines.push(...next.alerts);
  }
  return { lines, state };
}

describe("failure alerting (transition only)", () => {
  it("stays quiet while the desk is healthy", () => {
    expect(run(Array.from({ length: STRIKES + 2 }, () => healthy)).lines).toEqual([]);
  });

  it("alerts once after three consecutive bad looks, not every time", () => {
    const { lines } = run([feedBad, feedBad, feedBad, feedBad, feedBad]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`ALERT sources: ${FEED_FAIL_LIMIT + 1} of 118`);
  });

  it("ignores a single blip", () => {
    expect(run([feedBad, feedBad, healthy, feedBad, healthy]).lines).toEqual([]);
  });

  it("alerts on a dead triage lane and says OK when it recovers", () => {
    const { lines } = run([laneBad, laneBad, laneBad, laneBad, healthy]);
    expect(lines).toEqual([`ALERT sorting: ${laneBad.triage.message}`, "OK sorting: Claude is sorting headlines."]);
  });

  it("alerts when the desk stops publishing, and says OK when it recovers", () => {
    const { lines } = run([deskStale, deskStale, deskStale, deskStale, healthy]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("ALERT desk: The page has not been updated for 11 minutes");
    expect(lines[1]).toContain("OK desk");
  });

  it("stays quiet through a cold start, and alerts on a process that never warms", () => {
    const booting: StatusInput = { ...healthy, warm: false, ageMs: null, upMs: 30_000 };
    const never: StatusInput = { ...booting, upMs: 10 * 60_000 };
    expect(run([booting, booting, healthy]).lines).toEqual([]);
    const { lines } = run([never, never, never]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("ALERT desk");
  });

  it("alerts on sources and lane independently", () => {
    const both: StatusInput = { ...feedBad, triage: laneBad.triage };
    const { lines } = run([both, both, both]);
    expect(lines.some((line) => line.startsWith("ALERT sources"))).toBe(true);
    expect(lines.some((line) => line.startsWith("ALERT sorting"))).toBe(true);
  });

  it("starts afresh from a state file an older version wrote", () => {
    expect(evaluate(deskStatus(feedBad).checks, { feedStrikes: 9, feedAlert: true, sources: null }).alerts).toEqual([]);
  });
});

describe("alert CLI runs when run on its own", () => {
  it("writes the state file and stays quiet while the desk is healthy", async () => {
    const { execFile } = await import("node:child_process");
    const { createServer } = await import("node:http");
    const { existsSync, mkdtempSync, readFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join, resolve } = await import("node:path");
    const { promisify } = await import("node:util");

    const body = (value: object) => JSON.stringify(value);
    const server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/status") {
        res.end(body(deskStatus(healthy)));
      } else {
        res.statusCode = 404;
        res.end(body({ error: "not found" }));
      }
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const port = (server.address() as { port: number }).port;
    const dir = mkdtempSync(join(tmpdir(), "datum-alert-"));
    const stateFile = join(dir, "state.json");
    try {
      // Async on purpose: the mock server lives in this process, so a sync
      // spawn would block the accept loop and the child's fetch would time out.
      const { stdout: out } = await promisify(execFile)(
        process.execPath,
        [resolve("scripts/datum-alert.mjs"), `http://127.0.0.1:${port}`, stateFile],
        { encoding: "utf8", timeout: 20_000 },
      );
      // A relative argv[1] used to skip main() entirely; the state file proves
      // the CLI body actually ran.
      expect(existsSync(stateFile)).toBe(true);
      expect(JSON.parse(readFileSync(stateFile, "utf8"))).toMatchObject({ sources: { alerted: false }, sorting: { alerted: false } });
      expect(out.trim()).toBe("");
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
