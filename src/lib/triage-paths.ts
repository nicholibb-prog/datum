/**
 * t2548: where the cheap lane keeps its state. Under DATUM_DIR/data so a
 * restart finds it; tests point TRIAGE_LEDGER_FILE / TRIAGE_BUDGET_FILE at a
 * file and never touch the live desk.
 */
type Env = Record<string, string | undefined>;

/** No process.cwd(): the Edge bundle imports this too; DATUM_DIR is set by ops. */
export function dataDir(env: Env = process.env): string {
  return (env.DATUM_DIR ?? "").trim() || ".";
}

export function ledgerPathFor(env: Env = process.env): string {
  const raw = (env.TRIAGE_LEDGER_FILE ?? "").trim();
  if (raw) return raw;
  return `${dataDir(env)}/data/triage-ledger.jsonl`;
}

export function budgetPathFor(env: Env = process.env): string {
  const raw = (env.TRIAGE_BUDGET_FILE ?? "").trim();
  if (raw) return raw;
  return `${dataDir(env)}/data/triage-budget.jsonl`;
}
