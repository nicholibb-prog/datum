#!/usr/bin/env node
/**
 * Says so when the desk stops working properly. It reads /api/status, which
 * decides what is wrong, and prints one ALERT line when something breaks and
 * one OK line when it recovers, not a line per check.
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

/**
 * Pure decision function so the alerting can be tested without HTTP.
 * `checks` is what /api/status answers; `prev` is the kept state: for each check,
 * the bad looks in a row and whether an ALERT line is out.
 */
export function evaluate(checks, prev = {}) {
  const state = {};
  const alerts = [];
  for (const check of checks) {
    const before = prev?.[check.id] ?? {};
    const strikes = check.status === "green" ? 0 : (before.strikes ?? 0) + 1;
    let alerted = before.alerted === true;
    if (!alerted && strikes >= STRIKES) {
      alerted = true;
      alerts.push(`ALERT ${check.id}: ${check.message}`);
    } else if (alerted && strikes === 0) {
      alerted = false;
      alerts.push(`OK ${check.id}: ${check.message}`);
    }
    state[check.id] = { strikes, alerted };
  }
  return { state, alerts };
}

async function readJson(url) {
  // With DASH_TOKEN set every route needs it. This runs on the same computer and
  // reads the same settings file, so it can send it.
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
  const answer = await readJson(`${base}/api/status`);
  const { state, alerts } = evaluate(answer.checks, prev);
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
