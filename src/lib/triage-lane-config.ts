/**
 * t2548: every tunable of the cheap triage lane, read from the environment
 * with the brief's defaults. The brief is the source of truth:
 *
 *   pass interval   every 15 min, configurable, and never slower than 20 min
 *                   freshness (TRIAGE_PASS_INTERVAL_MS, default 900000);
 *   Okkin lane      ALL new rows, free local Ollama, small batches, cool-down
 *                   between batches (OKKIN_BATCH_SIZE 6, OKKIN_COOLDOWN_MS 20s,
 *                   OKKIN_NUM_CTX 2048, OKKIN_KEEP_ALIVE 60s);
 *   RAM gate        skip the Okkin lane above OKKIN_RAM_LIMIT_PCT (70%);
 *   DeepSeek lane   only rows Okkin marks escalate/important/ambiguous, many
 *                   per call (DEEPSEEK_BATCH_SIZE 25, one call in flight);
 *   budget          hard per-MT-day cap DEEPSEEK_DAILY_BUDGET_USD (0.10);
 *   ledger          rows kept TRIAGE_LEDGER_MAX_DAYS (30) of days / an entry
 *                   cap, and a kept row is never asked again.
 */
type Env = Record<string, string | undefined>;

/** Freshness goal from the brief: a row may not wait longer than this. */
export const TRIAGE_FRESHNESS_GOAL_MS = 20 * 60_000;
/**
 * t2799u/t2800u: triage is a cheap, spread-out job, not a 24/7 loop. One bounded
 * cloud (DeepSeek via Jev) pass every 2 hours; the interval may be tuned from
 * 45 s to 3 h with DATUM_TRIAGE_INTERVAL_MS (or the older TRIAGE_PASS_INTERVAL_MS).
 */
export const TRIAGE_PASS_INTERVAL_DEFAULT_MS = 2 * 3_600_000;
/** Anything past this is clamped (1-3 h is fine, all day is not). */
export const TRIAGE_PASS_INTERVAL_MAX_MS = 3 * 3_600_000;
export const TRIAGE_PASS_INTERVAL_MIN_MS = 45_000;

export const OKKIN_RAM_LIMIT_PCT_DEFAULT = 70;
export const OKKIN_BATCH_SIZE_DEFAULT = 24;
export const OKKIN_COOLDOWN_MS_DEFAULT = 2_000;
export const OKKIN_NUM_CTX_DEFAULT = 2048;
export const OKKIN_NUM_PREDICT_DEFAULT = 512;
export const OKKIN_KEEP_ALIVE_DEFAULT = "20s";

export const DEEPSEEK_DAILY_BUDGET_USD_DEFAULT = 0.1;
export const DEEPSEEK_BATCH_SIZE_DEFAULT = 25;
export const DEEPSEEK_CONCURRENCY_DEFAULT = 1;

export const TRIAGE_LEDGER_MAX_DAYS_DEFAULT = 30;
export const TRIAGE_LEDGER_MAX_ENTRIES_DEFAULT = 20_000;

function num(raw: string | undefined, fallback: number, min: number, max: number): number {
  const text = (raw ?? "").trim();
  if (text === "") return fallback;
  const value = Number(text);
  if (!Number.isFinite(value) || value < min || value > max) return fallback;
  return value;
}

/** Pass cadence, 45 s..3 h; DATUM_TRIAGE_INTERVAL_MS wins over TRIAGE_PASS_INTERVAL_MS. */
export function passIntervalMs(env: Env = process.env): number {
  const source = (env.DATUM_TRIAGE_INTERVAL_MS ?? "").trim() !== "" ? env.DATUM_TRIAGE_INTERVAL_MS : env.TRIAGE_PASS_INTERVAL_MS;
  const raw = num(source, TRIAGE_PASS_INTERVAL_DEFAULT_MS, TRIAGE_PASS_INTERVAL_MIN_MS, 24 * 3_600_000);
  return Math.floor(Math.min(TRIAGE_PASS_INTERVAL_MAX_MS, raw));
}

/** Wall-clock cap of the whole cloud pass: no new call starts after it. Default 90 s. */
export function triagePassBudgetMs(env: Env = process.env): number {
  return Math.floor(num(env.DATUM_TRIAGE_PASS_BUDGET_MS, 90_000, 5_000, 600_000));
}

/** Wall-clock cap of a local Okkin fallback/emergency pass (GPU time). Default 60 s. */
export function okkinPassBudgetMs(env: Env = process.env): number {
  return Math.floor(num(env.DATUM_TRIAGE_OKKIN_BUDGET_MS, 60_000, 5_000, 600_000));
}

/** Most rows one pass offers a model (newest first); the rest wait or age out. Default 300. */
export function triagePassMaxRows(env: Env = process.env): number {
  return Math.floor(num(env.DATUM_TRIAGE_MAX_ROWS, 300, 1, 5_000));
}

/** Cloud (DeepSeek via Jev) is the primary lane; TRIAGE_PRIMARY_LANE=okkin makes local primary. */
export function triagePrimaryLane(env: Env = process.env): "deepseek" | "okkin" {
  return (env.TRIAGE_PRIMARY_LANE ?? "").trim().toLowerCase() === "okkin" ? "okkin" : "deepseek";
}

/** Local Okkin may take over automatically when the cloud lane fails (default on). */
export function okkinFallbackOn(env: Env = process.env): boolean {
  return !["off", "0", "false", "no"].includes((env.TRIAGE_OKKIN_FALLBACK ?? "").trim().toLowerCase());
}

export function okkinRamLimitPct(env: Env = process.env): number {
  return Math.floor(num(env.OKKIN_RAM_LIMIT_PCT, OKKIN_RAM_LIMIT_PCT_DEFAULT, 10, 100));
}

export function okkinLaneBatchSize(env: Env = process.env): number {
  return Math.floor(num(env.OKKIN_BATCH_SIZE, OKKIN_BATCH_SIZE_DEFAULT, 1, 50));
}

export function okkinLaneCooldownMs(env: Env = process.env): number {
  return Math.floor(num(env.OKKIN_COOLDOWN_MS, OKKIN_COOLDOWN_MS_DEFAULT, 0, 300_000));
}

export function okkinNumCtx(env: Env = process.env): number {
  return Math.floor(num(env.OKKIN_NUM_CTX, OKKIN_NUM_CTX_DEFAULT, 512, 8192));
}

export function okkinNumPredict(env: Env = process.env): number {
  return Math.floor(num(env.OKKIN_NUM_PREDICT, OKKIN_NUM_PREDICT_DEFAULT, 16, 512));
}

export function okkinKeepAlive(env: Env = process.env): string {
  const raw = (env.OKKIN_KEEP_ALIVE ?? "").trim();
  return raw || OKKIN_KEEP_ALIVE_DEFAULT;
}

/**
 * geo-t2560: seconds one Okkin batch may take. A fixed 120 s cut off the slow
 * 24-row batches (the live log shows 808 rows answered, then a batch that
 * answered nothing: the model is answering but a long batch times out), and a
 * failed batch marks every later row "failed" (they wait a whole pass). The
 * budget is per row plus a fixed cost, clamped to 60..300 s.
 */
export function geoBatchTimeoutMs(rows: number, env: Env = process.env): number {
  const perRow = num(env.OKKIN_TIMEOUT_PER_ROW_MS, 4_000, 1_000, 30_000);
  const fixed = num(env.OKKIN_TIMEOUT_BASE_MS, 30_000, 5_000, 120_000);
  return Math.max(60_000, Math.min(300_000, fixed + perRow * Math.max(1, rows)));
}

/** Hard daily DeepSeek cap, USD per Mountain Time calendar day. */
export function deepseekDailyBudgetUsd(env: Env = process.env): number {
  return num(env.DEEPSEEK_DAILY_BUDGET_USD, DEEPSEEK_DAILY_BUDGET_USD_DEFAULT, 0, 5);
}

export function deepseekLaneBatchSize(env: Env = process.env): number {
  return Math.floor(num(env.DEEPSEEK_BATCH_SIZE, DEEPSEEK_BATCH_SIZE_DEFAULT, 1, 50));
}

/** One call in flight by default: a cheap lane, not a fan-out. */
export function deepseekLaneConcurrency(env: Env = process.env): number {
  return Math.floor(num(env.DEEPSEEK_LANE_CONCURRENCY, DEEPSEEK_CONCURRENCY_DEFAULT, 1, 4));
}

export function ledgerMaxDays(env: Env = process.env): number {
  return Math.floor(num(env.TRIAGE_LEDGER_MAX_DAYS, TRIAGE_LEDGER_MAX_DAYS_DEFAULT, 1, 365));
}

export function ledgerMaxEntries(env: Env = process.env): number {
  return Math.floor(num(env.TRIAGE_LEDGER_MAX_ENTRIES, TRIAGE_LEDGER_MAX_ENTRIES_DEFAULT, 100, 200_000));
}

/** Pricing the budget guard uses when crew-lite reports no estimate. */
export interface PriceSheet {
  /** USD per 1M prompt tokens (DeepSeek Flash list price). */
  inputPerM: number;
  /** USD per 1M completion tokens. */
  outputPerM: number;
}

export const DEEPSEEK_FLASH_PRICE: PriceSheet = { inputPerM: 0.28, outputPerM: 0.42 };

/** Volume the spend estimate uses: 1,181 new rows/hour (measured 2026-11-21 MT). */
export const MEASURED_ITEMS_PER_HOUR = 1_181;
/** Share of rows a geopolitical desk marks escalate/important/ambiguous. */
export const ASSUMED_ESCALATE_SHARE = 0.1;

export function priceSheet(env: Env = process.env): PriceSheet {
  return {
    inputPerM: num(env.DEEPSEEK_INPUT_USD_PER_M, DEEPSEEK_FLASH_PRICE.inputPerM, 0, 100),
    outputPerM: num(env.DEEPSEEK_OUTPUT_USD_PER_M, DEEPSEEK_FLASH_PRICE.outputPerM, 0, 100),
  };
}
