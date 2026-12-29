import { describe, expect, it } from "vitest";

import { DESK_STALE_MS, evaluate, FEED_FAIL_LIMIT, STRIKES } from "../../scripts/datum-alert.mjs";

const healthy = {
  feedsOk: 127,
  feedsFailed: 0,
  feedIds: [],
  triageError: null,
  triageClassified: 40,
  triageModel: "okkin-lite:latest",
  deskWarm: true,
  deskAgeMs: 30_000,
  deskPhase: "settled",
};
const deskStale = { ...healthy, deskAgeMs: DESK_STALE_MS + 60_000, deskPhase: "fetching" };
const feedBad = { ...healthy, feedsOk: 120, feedsFailed: 7, feedIds: ["a", "b", "c"] };
const laneBad = { ...healthy, triageError: "unparsable lane reply", triageClassified: 0 };

function run(inputs: object[]) {
  let state = {};
  const lines: string[] = [];
  for (const input of inputs) {
    const next = evaluate(input, state);
    state = next.state;
    lines.push(...next.alerts);
  }
  return { lines, state };
}

describe("failure alerting (transition only)", () => {
  it("stays quiet while the desk is healthy", () => {
    const { lines } = run(Array.from({ length: STRIKES + 2 }, () => healthy));
    expect(lines).toEqual([]);
  });

  it("alerts once after three consecutive feed failures, not every probe", () => {
    const { lines } = run([feedBad, feedBad, feedBad, feedBad, feedBad]);
    expect(lines.filter((line) => line.includes("ALERT feeds"))).toHaveLength(1);
    expect(lines[0]).toContain(String(FEED_FAIL_LIMIT + 2));
  });

  it("ignores a single blip", () => {
    const { lines } = run([feedBad, feedBad, healthy, feedBad, healthy]);
    expect(lines).toEqual([]);
  });

  it("alerts on a dead triage lane and says OK when it recovers", () => {
    const { lines } = run([laneBad, laneBad, laneBad, laneBad, healthy]);
    expect(lines[0]).toContain("ALERT triage");
    expect(lines[1]).toContain("OK triage");
    expect(lines).toHaveLength(2);
  });

  it("says why the cloud lane is down, also while the local model fills in", () => {
    const filling = { ...healthy, triageError: "DeepSeek is out of credit. The local model is filling in." };
    const { lines } = run([filling, filling, filling]);
    expect(lines).toEqual(["ALERT triage: DeepSeek is out of credit. The local model is filling in."]);
  });

  it("alerts when the desk stops publishing, and says OK when it recovers", () => {
    const { lines } = run([deskStale, deskStale, deskStale, deskStale, healthy]);
    expect(lines[0]).toContain("ALERT desk: no new snapshot for");
    expect(lines[0]).toContain("phase fetching");
    expect(lines[1]).toContain("OK desk");
    expect(lines).toHaveLength(2);
  });

  it("stays quiet through a cold start that has not warmed yet", () => {
    const booting = { ...healthy, deskWarm: false, deskAgeMs: null };
    const { lines } = run([booting, booting, healthy]);
    expect(lines).toEqual([]);
  });

  it("alerts on a process that never warms", () => {
    const never = { ...healthy, deskWarm: false, deskAgeMs: null };
    const { lines } = run([never, never, never]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("ALERT desk");
  });

  it("alerts on feeds and lane independently", () => {
    const both = { ...feedBad, triageError: "timeout", triageClassified: 0 };
    const { lines } = run([both, both, both]);
    expect(lines.some((line) => line.includes("ALERT feeds"))).toBe(true);
    expect(lines.some((line) => line.includes("ALERT triage"))).toBe(true);
  });
});

describe("alert CLI runs when invoked by the supervisor (item 190)", () => {
  it("writes the state file and stays quiet while both routes are healthy", async () => {
    const { execFile } = await import("node:child_process");
    const { createServer } = await import("node:http");
    const { existsSync, mkdtempSync, readFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join, resolve } = await import("node:path");
    const { promisify } = await import("node:util");

    const body = (value: object) => JSON.stringify(value);
    const server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/health") {
        res.end(body({ warm: true, ageMs: 30_000, phase: "settled", feedsOk: 127, feedsFailed: [] }));
      } else if (req.url === "/api/triage/status") {
        res.end(body({ error: null, classified: 12, model: "okkin-lite:latest" }));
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
      expect(JSON.parse(readFileSync(stateFile, "utf8"))).toMatchObject({ feedAlert: false, laneAlert: false });
      expect(out.trim()).toBe("");
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
