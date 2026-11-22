import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { journal, journalPath, readJournal } from "@/lib/journal";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  delete process.env.DATUM_JOURNAL_FILE;
});

describe("journal (item 176)", () => {
  it("writes one parseable line and keeps ordinary URLs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "datum-journal-"));
    dirs.push(dir);
    process.env.DATUM_JOURNAL_FILE = join(dir, "j.jsonl");
    journal("pass", { offered: 12, feed: "https://feeds.example.org/world.xml" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const rows = await readJournal(journalPath());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "pass", offered: 12, feed: "https://feeds.example.org/world.xml" });
  });

  it("masks an auth value in a journaled URL", async () => {
    const dir = mkdtempSync(join(tmpdir(), "datum-journal-"));
    dirs.push(dir);
    process.env.DATUM_JOURNAL_FILE = join(dir, "j.jsonl");
    journal("pass", { feed: "https://h.example/rss?apikey=supersecret" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const rows = await readJournal(journalPath());
    expect(JSON.stringify(rows[0])).not.toContain("supersecret");
    expect(JSON.stringify(rows[0])).toContain("***");
  });
});
