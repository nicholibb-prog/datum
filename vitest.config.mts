import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
// t2468: the tests must never write the live triage ledger (data/). Every
// vitest worker gets its own temp ledger for this run, because a single shared
// file let one run's retry state leak into the next: an id left "trying" by a
// finished run looked held-off at the start of the next and the lane offered
// nothing (item 6b records unanswered rows now).
process.env.TRIAGE_LEDGER_FILE = join(tmpdir(), `datum-triage-test-${process.pid}.jsonl`);
// Item 204: `journal()` appends a line per pass; tests used to append to the
// live data/datum-journal.jsonl and pollute the before/after measurement.
process.env.DATUM_JOURNAL_FILE = join(tmpdir(), `datum-journal-test-${process.pid}.jsonl`);
export default defineConfig({ test: { environment: "node", include: ["src/**/*.test.ts"] }, resolve: { alias: { "@/": fileURLToPath(new URL("./src", import.meta.url)) + "/" } } });
