/** Every setting the code reads is in the README, with its real default, and nothing else is. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { JEV_BASE_URL } from "@/lib/deepseek-lane";
import * as lanes from "@/lib/triage-lane-config";
import { triageRetryMax } from "@/lib/triage-ledger";

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "artifacts" ? [] : files(path);
    return /\.(ts|tsx|mjs|mts)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

/** Set by Node, Next, the system or the CI machine, not by a person. */
const NOT_OURS = new Set(["NODE_ENV", "NODE_OPTIONS", "NEXT_PHASE", "NEXT_RUNTIME", "NEXT_TELEMETRY_DISABLED", "CI", "LD_LIBRARY_PATH"]);

const readByCode = new Set(
  [...files("src"), ...files("scripts"), ...files("e2e"), "next.config.ts", "vitest.config.mts"]
    .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/\benv(?:\.|\[")([A-Z][A-Z0-9_]+)/g)].map((match) => match[1]!))
    .filter((name) => !NOT_OURS.has(name)),
);

const readme = readFileSync("README.md", "utf8");
const rows = [...readme.matchAll(/^\| (`[A-Z][A-Z0-9_]+`(?:, `[A-Z][A-Z0-9_]+`)*) \| ([^|]+) \|/gm)].map((match) => ({
  names: [...match[1]!.matchAll(/[A-Z][A-Z0-9_]+/g)].map((name) => name[0]),
  value: match[2]!.trim(),
}));
const documented = new Map(rows.flatMap((row) => row.names.map((name) => [name, row.value] as const)));
const example = readFileSync(".env.example", "utf8");

describe("settings are documented", () => {
  it("the README lists every setting the code reads", () => {
    expect(readByCode.size).toBeGreaterThan(40);
    expect([...readByCode].filter((name) => !documented.has(name))).toEqual([]);
  });

  it("the README and .env.example list nothing the code ignores", () => {
    const offered = [...example.matchAll(/^(?:# )?([A-Z][A-Z0-9_]+)=/gm)].map((match) => match[1]!);
    expect([...documented.keys(), ...offered].filter((name) => !readByCode.has(name))).toEqual([]);
  });

  it(".env.example has every everyday setting, at its default, and no secret", () => {
    const everyday = readme.slice(readme.indexOf("## Settings"), readme.indexOf("<details>"));
    const names = [...everyday.matchAll(/^\| `([A-Z][A-Z0-9_]+)`/gm)].map((match) => match[1]!);
    expect(names).toContain("DEEPSEEK_DAILY_BUDGET_USD");
    for (const name of names) {
      const shown = new RegExp(`^(?:# )?${name}=(.*)$`, "m").exec(example);
      expect(shown, name).not.toBeNull();
      const value = documented.get(name)!;
      expect(shown![1], name).toBe(value === "none" ? "" : value.replaceAll("`", ""));
    }
  });

  it("the defaults in the README are the ones in the code", () => {
    const none = {};
    const inCode: Record<string, unknown> = {
      CREW_BASE_URL: JEV_BASE_URL,
      CREW_MODEL: lanes.deepseekModel(none),
      DEEPSEEK_DAILY_BUDGET_USD: lanes.deepseekDailyBudgetUsd(none).toFixed(2),
      DEEPSEEK_INPUT_USD_PER_M: lanes.deepseekPrice(none).inputPerM,
      DEEPSEEK_OUTPUT_USD_PER_M: lanes.deepseekPrice(none).outputPerM,
      DEEPSEEK_BATCH_SIZE: lanes.deepseekLaneBatchSize(none),
      DEEPSEEK_LANE_CONCURRENCY: lanes.deepseekLaneConcurrency(none),
      DATUM_TRIAGE_INTERVAL_MS: lanes.passIntervalMs(none),
      DATUM_TRIAGE_MAX_ROWS: lanes.triagePassMaxRows(none),
      DATUM_TRIAGE_PASS_BUDGET_MS: lanes.triagePassBudgetMs(none),
      DATUM_TRIAGE_OKKIN_BUDGET_MS: lanes.okkinPassBudgetMs(none),
      TRIAGE_LEDGER_MAX_DAYS: lanes.ledgerMaxDays(none),
      TRIAGE_LEDGER_MAX_ENTRIES: lanes.ledgerMaxEntries(none),
      TRIAGE_RETRY_MAX: triageRetryMax(none),
      OKKIN_BATCH_SIZE: lanes.okkinLaneBatchSize(none),
      OKKIN_COOLDOWN_MS: lanes.okkinLaneCooldownMs(none),
      OKKIN_RAM_LIMIT_PCT: lanes.okkinRamLimitPct(none),
      OKKIN_KEEP_ALIVE: lanes.okkinKeepAlive(none),
      OKKIN_NUM_CTX: lanes.okkinNumCtx(none),
      OKKIN_NUM_PREDICT: lanes.okkinNumPredict(none),
    };
    for (const [name, value] of Object.entries(inCode)) expect(documented.get(name), name).toBe(`\`${value}\``);
    // The example file as it stands changes nothing.
    const asShipped = Object.fromEntries([...example.matchAll(/^([A-Z][A-Z0-9_]+)=(.*)$/gm)].map((match) => [match[1]!, match[2]!]));
    expect(lanes.cloudOff(asShipped)).toBe(false);
    expect(lanes.triagePrimaryLane(asShipped)).toBe("deepseek");
    expect(lanes.okkinFallbackOn(asShipped)).toBe(true);
  });

  it("the README uses only npm commands that exist, and its links lead somewhere", async () => {
    const scripts = Object.keys((JSON.parse(readFileSync("package.json", "utf8")) as { scripts: object }).scripts);
    const used = [...readme.matchAll(/npm(?:\.cmd)? run ([a-z:0-9]+)/g)].map((match) => match[1]!);
    expect([...new Set(used)].filter((name) => !scripts.includes(name))).toEqual([]);
    for (const [, target] of readme.matchAll(/\]\((?!http|#)([^)]+)\)/g)) expect(readFileSync(target!, "utf8").length, target).toBeGreaterThan(0);
    const anchors = [...readme.matchAll(/^#{2,3} (.+)$/gm)].map((match) => match[1]!.toLowerCase().replace(/[^a-z0-9 -]/g, "").replaceAll(" ", "-"));
    for (const [, anchor] of readme.matchAll(/\]\(#([^)]+)\)/g)) expect(anchors).toContain(anchor);
  });
});
