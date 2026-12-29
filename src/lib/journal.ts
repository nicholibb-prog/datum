/**
 * Local journal: one line per pass, so "before vs after" calls/hr is measured,
 * not guessed. Async appends only: a synchronous fs call here blocked the
 * event loop long enough that work started inside a 4 min budget ran for 2 h.
 */
import { appendFile, mkdir, readFile } from "node:fs";
import { dirname } from "node:path";

import { redactText } from "@/lib/redact";

/** Under the desk's own data/ dir: /tmp is not writable for the service user. */
export function journalPath(env: Record<string, string | undefined> = process.env): string {
  const raw = (env.DATUM_JOURNAL_FILE ?? "").trim();
  if (raw) return raw;
  const dir = (env.DATUM_DIR ?? process.cwd()).trim() || process.cwd();
  return `${dir}/data/datum-journal.jsonl`;
}

export function journal(kind: "pass" | "boot" | "seed", fields: Record<string, unknown>): void {
  const file = journalPath();
  // Item 176: a journal row can carry a URL (feeds, errors) and the file is
  // read by scripts and shipped in backups; mask auth material at the boundary.
  const line = redactText(JSON.stringify({ t: Date.now(), kind, ...fields })) + "\n";
  mkdir(dirname(file), { recursive: true }, () => {
    appendFile(file, line, () => undefined);
  });
}

/** Read back (tests and the metrics script). A torn last line is skipped. */
export function readJournal(file = journalPath()): Promise<Record<string, unknown>[]> {
  return new Promise((resolve) => {
    // The path is known only at run time; without the hint the build traces every file here.
    readFile(/* turbopackIgnore: true */ file, "utf8", (error, text) => {
      if (error) return resolve([]);
      const rows: Record<string, unknown>[] = [];
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          rows.push(JSON.parse(line));
        } catch {
          // torn line
        }
      }
      resolve(rows);
    });
  });
}
