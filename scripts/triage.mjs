/**
 * Controls for sorting headlines by model. Works while the desk runs.
 *
 *   npm run triage -- status              is it working, and if not why
 *   npm run triage -- pause | resume      stop and start all sorting by model
 *   npm run triage -- local | cloud       let the local model do the work, or the cloud model
 *   npm run triage -- reopen 2026-12-08   ask again about rows that ran out of tries since that day
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import "./load-env.mjs";
import { TriageLedger } from "../src/lib/triage-ledger.ts";
import { ledgerPathFor } from "../src/lib/triage-paths.ts";

const [command = "status", since] = process.argv.slice(2);
const data = join((process.env.DATUM_DIR ?? "").trim() || process.cwd(), "data");
const base = `http://127.0.0.1:${(process.env.PORT ?? "").trim() || "43123"}`;

/** The desk looks for these two marker files before every pass. */
function mark(name, on) {
  mkdirSync(data, { recursive: true });
  if (on) writeFileSync(join(data, name), "");
  else rmSync(join(data, name), { force: true });
}

async function status() {
  const token = (process.env.DASH_TOKEN ?? "").trim();
  const response = await fetch(`${base}/api/triage/status`, {
    signal: AbortSignal.timeout(4_000),
    headers: token ? { "x-datum-token": token } : undefined,
  }).catch(() => null);
  if (!response?.ok) {
    console.log(`The desk is not answering at ${base}. Start it with: npm start`);
    return;
  }
  const body = await response.json();
  console.log(body.message);
  for (const lane of body.lanes) console.log(`  ${lane.message}.`);
  console.log(`  ${body.waiting} headlines are waiting to be sorted.`);
  console.log(`  Spent today: $${body.spend.spentUsd.toFixed(4)} of $${body.spend.budgetUsd.toFixed(2)}.`);
}

if (command === "status") await status();
else if (command === "pause" || command === "resume") {
  mark("OKKIN_PAUSE", command === "pause");
  console.log(command === "pause" ? "Sorting is paused. Headlines still arrive." : "Sorting is on again.");
} else if (command === "local" || command === "cloud") {
  mark("OKKIN_TAKEOVER", command === "local");
  console.log(command === "local" ? "The local model does the sorting from the next pass." : "The cloud model does the sorting from the next pass.");
} else if (command === "reopen") {
  const at = since ? Date.parse(since) : 0;
  const file = ledgerPathFor(process.env);
  if (Number.isNaN(at)) console.log("Give a day like 2026-12-08.");
  else if (!existsSync(file)) console.log("There is no record of sorted headlines yet, so nothing to reopen.");
  else console.log(`${new TriageLedger(file).reopenExhausted(at)} headlines will be asked again. Restart the desk to pick them up.`);
} else {
  console.log("Use one of: status, pause, resume, local, cloud, reopen <day>.");
  process.exitCode = 1;
}
