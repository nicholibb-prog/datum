#!/usr/bin/env node
/**
 * Says so when the desk stops working properly. It reads the two cheap JSON
 * routes and prints one ALERT line when something breaks and one OK line when
 * it recovers, not a line per check.
 *
 *   npm run watch                                   check once a minute, until closed
 *   node scripts/datum-alert.mjs [baseUrl] [stateFile]   check once
 *
 * Exit code is always 0, so a scheduled task that runs it never looks broken.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import "./load-env.mjs";

/** Three consecutive bad checks (about three minutes) before a line. */
export const STRIKES = 3;
export const FEED_FAIL_LIMIT = 5;
/**
 * A desk that answers HTTP but stops publishing is the quietest failure of all:
 * the process is healthy, the supervisor sees 200, and every page shows the
 * same old rows. Ten minutes is ~20 poll cycles; anything longer is not a slow
 * build (the chunked build publishes in about two seconds).
 */
export const DESK_STALE_MS = 10 * 60_000;

/**
 * Pure decision function so the alerting can be tested without HTTP.
 * `prev` is the persisted state: { feedStrikes, feedAlert, laneStrikes, laneAlert,
 * deskStrikes, deskAlert }.
 */
export function evaluate(now, prev = {}) {
  const feedStrikes = now.feedsFailed > FEED_FAIL_LIMIT ? (prev.feedStrikes ?? 0) + 1 : 0;
  // The status route sets `error` only while the model lane in use is down.
  const laneBad = Boolean(now.triageError);
  const laneStrikes = laneBad ? (prev.laneStrikes ?? 0) + 1 : 0;
  const deskBad = now.deskWarm === false || (now.deskAgeMs ?? 0) > DESK_STALE_MS;
  const deskStrikes = deskBad ? (prev.deskStrikes ?? 0) + 1 : 0;
  const alerts = [];
  let feedAlert = prev.feedAlert ?? false;
  let laneAlert = prev.laneAlert ?? false;
  let deskAlert = prev.deskAlert ?? false;

  if (!feedAlert && feedStrikes >= STRIKES) {
    feedAlert = true;
    alerts.push(`ALERT feeds: ${now.feedsFailed} failing (${now.feedIds.slice(0, 8).join(", ")})`);
  } else if (feedAlert && feedStrikes === 0) {
    feedAlert = false;
    alerts.push(`OK feeds: ${now.feedsOk} answering again`);
  }

  if (!laneAlert && laneStrikes >= STRIKES) {
    laneAlert = true;
    alerts.push(`ALERT sorting: ${now.triageError}`);
  } else if (laneAlert && laneStrikes === 0) {
    laneAlert = false;
    alerts.push("OK sorting: headlines are being sorted again");
  }

  if (!deskAlert && deskStrikes >= STRIKES) {
    deskAlert = true;
    const minutes = Math.round((now.deskAgeMs ?? 0) / 60_000);
    alerts.push(`ALERT desk: no new snapshot for ${minutes} min${now.deskPhase ? ` (phase ${now.deskPhase})` : ""}`);
  } else if (deskAlert && deskStrikes === 0) {
    deskAlert = false;
    alerts.push("OK desk: publishing again");
  }

  return { state: { feedStrikes, feedAlert, laneStrikes, laneAlert, deskStrikes, deskAlert }, alerts };
}

async function readJson(url) {
  // R-05: /api/health answers the full detail only to a token holder or a
  // loopback caller; /api/triage/status is gated like every other API. This
  // script runs on the host, so pass the token when one is configured.
  const token = (process.env.DASH_TOKEN ?? "").trim();
  const response = await fetch(url, {
    signal: AbortSignal.timeout(4_000),
    headers: token ? { "x-datum-token": token } : undefined,
  });
  if (!response.ok) throw new Error(`${url} -> ${response.status}`);
  return response.json();
}

async function check(base, stateFile) {
  let prev = {};
  try {
    prev = JSON.parse(readFileSync(stateFile, "utf8"));
  } catch {
    prev = {};
  }
  const [health, triage] = await Promise.all([readJson(`${base}/api/health`), readJson(`${base}/api/triage/status`)]);
  const { state, alerts } = evaluate(
    {
      feedsOk: health.feedsOk ?? 0,
      feedsFailed: Array.isArray(health.feedsFailed) ? health.feedsFailed.length : 0,
      feedIds: Array.isArray(health.feedsFailed) ? health.feedsFailed : [],
      triageError: triage.error ?? null,
      deskWarm: health.warm === true,
      deskAgeMs: typeof health.ageMs === "number" ? health.ageMs : null,
      deskPhase: health.phase ?? null,
    },
    prev,
  );
  try {
    writeFileSync(stateFile, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  } catch {
    /* state is advisory */
  }
  for (const line of alerts) console.log(`${new Date().toISOString()} ${line}`);
}

async function main() {
  const args = process.argv.slice(2);
  const watch = args.includes("--watch");
  const [base = `http://127.0.0.1:${(process.env.PORT ?? "").trim() || "43123"}`, stateFile = "data/datum-alert-state.json"] = args.filter((arg) => arg !== "--watch");
  let silent = false;
  do {
    try {
      await check(base.replace(/\/$/, ""), stateFile);
      if (silent) console.log(`${new Date().toISOString()} OK desk: answering again`);
      silent = false;
    } catch (error) {
      if (!silent) console.log(`${new Date().toISOString()} ALERT desk: not answering at ${base} (${error instanceof Error ? error.message : String(error)})`);
      silent = true;
    }
    if (watch) await new Promise((done) => setTimeout(done, 60_000));
  } while (watch);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
