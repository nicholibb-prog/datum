// t2538: DeepSeek call estimate per hour after the ledger fix, from the
// journal's own pass records (data/datum-journal.jsonl).
//   drain-only (no boot): passes/hour x ceil(offered/TRIAGE_BATCH_MAX)
//   after a restart: one full slice (OKKIN_BACKLOG_CAP) lost, once.
import { readFileSync } from "node:fs";
import { OKKIN_BACKLOG_CAP } from "@/lib/cache";
import { TRIAGE_BATCH_MAX } from "@/lib/deepseek-batch";

const lines = readFileSync("data/datum-journal.jsonl", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const boots = new Set<number>();
const firstAfterBoot = new Set<number>();
const pass = lines.filter((r, i) => {
  if (r.kind === "boot") return true;
  if (lines[i - 1]?.kind === "boot") firstAfterBoot.add(r.t);
  return r.kind === "pass";
});
const hours: Record<string, number> = {};
for (const r of pass) {
  const h = new Date(r.t).toLocaleString("en-US", { timeZone: "America/Denver", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false });
  // A boot after the fix resumes the ledger, so its first pass is priced like
  // any other slice (new rows only); before the fix it was a full 1,500-row slice.
  hours[h] = (hours[h] ?? 0) + (r.kind === "boot" ? 0 : Math.ceil((r.offered ?? 0) / TRIAGE_BATCH_MAX));
}
const perHour = Object.entries(hours).filter(([k]) => k.startsWith("11/21"));
const drainOnly = perHour.reduce((a, [, v]) => a + v, 0) / Math.max(1, perHour.length);
const passPerHour = pass.filter((r) => r.kind === "pass").length / 8; // 07:00-10:17 MT
for (const [k, v] of perHour.filter(([k]) => !k.endsWith(", 10")).sort()) console.log(k, "calls", v);
console.log(JSON.stringify({
  drainCallsPerHour: Math.round(drainOnly),
  measuredPassesPerHour: Math.round(passPerHour),
  fullSliceCalls: Math.ceil(OKKIN_BACKLOG_CAP / TRIAGE_BATCH_MAX),
  callsPerHourIncludingOneRestartEvery20min: Math.round(drainOnly + Math.ceil(OKKIN_BACKLOG_CAP / TRIAGE_BATCH_MAX) * 3),
}));
