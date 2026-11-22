import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
// t2468: the tests must never write the live triage ledger (data/). Prime the
// process env before any test module loads, because cache.ts registers the
// real ledger on first import. The npm script sets the same value.
process.env.TRIAGE_LEDGER_FILE ||= "data/tests/triage-ledger.test.jsonl";
export default defineConfig({ test: { environment: "node", include: ["src/**/*.test.ts"] }, resolve: { alias: { "@/": fileURLToPath(new URL("./src", import.meta.url)) + "/" } } });
