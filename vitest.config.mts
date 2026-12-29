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
export default defineConfig({
  resolve: { alias: { "@/": fileURLToPath(new URL("./src", import.meta.url)) + "/" } },
  test: {
    environment: "node",
    // R10: component interaction tests are .tsx; R01 owns the coverage block.
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    setupFiles: ["src/test/no-network.ts"],
    // `npm run coverage` (and CI) fail when coverage drops. The floors sit just
    // under the measured numbers (December 2026: lines 92.9, branches 87.4,
    // functions 93.8). The files listed one by one carry the desk's promises.
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary", "lcov"],
      reportsDirectory: "coverage",
      include: ["src/**"],
      exclude: ["src/**/*.test.ts", "src/**/*.test.tsx", "src/test/**", "src/lib/seed-fixture.ts"],
      thresholds: {
        lines: 92,
        statements: 92,
        functions: 92,
        branches: 86,
        "src/lib/assemble.ts": { lines: 98, branches: 88 },
        "src/lib/cache.ts": { lines: 93, branches: 84 },
        "src/lib/deepseek-lane.ts": { lines: 98, branches: 87 },
        "src/lib/must-see.ts": { lines: 98, branches: 95 },
        "src/lib/offline.ts": { lines: 98, branches: 95 },
        "src/lib/places.ts": { lines: 98, branches: 82 },
        "src/lib/privacy-gate.ts": { lines: 98, branches: 95 },
        "src/lib/rail-status.ts": { lines: 98, branches: 95 },
        "src/lib/sanitize.ts": { lines: 98, branches: 95 },
        "src/lib/triage-ledger.ts": { lines: 90, branches: 80 },
        "src/proxy.ts": { lines: 93, branches: 88 },
      },
    },
  },
});
