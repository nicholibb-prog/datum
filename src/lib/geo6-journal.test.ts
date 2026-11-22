import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { journal, journalPath, readJournal } from "@/lib/journal";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

describe("journal path (geo6)", () => {
  it("defaults under the desk data dir, never /tmp", () => {
    delete process.env.DATUM_JOURNAL_FILE;
    process.env.DATUM_DIR = "/home/oc/datum";
    expect(journalPath()).toBe("/home/oc/datum/data/datum-journal.jsonl");
    process.env.DATUM_JOURNAL_FILE = "/var/x/j.jsonl";
    expect(journalPath()).toBe("/var/x/j.jsonl");
  });
});

describe("journal read-back (geo6)", () => {
  it("skips a torn last line and keeps every complete pass record", async () => {
    const dir = mkdtempSync(join(tmpdir(), "geo6-j-"));
    const file = join(dir, "j.jsonl");
    writeFileSync(file, '{"kind":"pass","offered":2}\n{"kind":"pass","offered":0}\n{"kind":"pa');
    const rows = await readJournal(file);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.offered)).toEqual([2, 0]);
  });

  it("readJournal returns [] for a path that does not exist", async () => {
    const dir = mkdtempSync(join(tmpdir(), "geo6-j-"));
    expect(await readJournal(join(dir, "missing.jsonl"))).toEqual([]);
  });

  it("appends one JSON line per pass, asynchronously, to the configured file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "geo6-j-"));
    const file = join(dir, "nested", "j.jsonl");
    process.env.DATUM_JOURNAL_FILE = file;
    journal("pass", { offered: 3, deepseek: 3 });
    expect(await readJournal(file)).toEqual([]);
    await settle();
    const rows = await readJournal(file);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "pass", offered: 3, deepseek: 3 });
  });
});
