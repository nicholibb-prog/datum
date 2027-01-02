import { describe, expect, it } from "vitest";

import { accountRows, rowKey } from "@/lib/accounting";

/**
 * `accountRows` is the t2397 ledger identity
 *
 *   ingested = shown + duplicates + rejected
 *
 * and it is the desk build's census (src/lib/assemble.ts calls it). It used to
 * be exported, tested and never called; these tests now exercise the function
 * the ledger actually runs.
 */
describe("accountRows (t2397 identity)", () => {
  it("puts one surviving row, one duplicate, and one rejected row in their buckets", () => {
    const accounting = accountRows({
      ingested: [
        { outlet: "BBC News", url: "https://bbc.co.uk/a" },
        { outlet: "BBC News", url: "https://bbc.co.uk/a" },
        { outlet: "TASS", url: "https://tass.ru/b" },
      ],
      surviving: ["https://bbc.co.uk/a"],
      rejected: [rowKey("TASS", "https://tass.ru/b")],
    });
    expect(accounting).toMatchObject({
      ingested: 3,
      shown: 1,
      duplicates: 1,
      rejected: 1,
      reconciled: true,
    });
    expect(accounting.lost).toEqual([]);
  });

  it("names an unclaimed row by outlet and URL and reports the gap", () => {
    const accounting = accountRows({
      ingested: [
        { outlet: "BBC News", url: "https://bbc.co.uk/a" },
        { outlet: "TASS", url: "https://tass.ru/b" },
        { outlet: "Wire", url: "https://wire.test/c" },
      ],
      surviving: ["https://bbc.co.uk/a"],
      rejected: [rowKey("TASS", "https://tass.ru/b")],
    });
    expect(accounting.shown).toBe(1);
    expect(accounting.rejected).toBe(1);
    expect(accounting.lost).toEqual([{ outlet: "Wire", url: "https://wire.test/c" }]);
    expect(accounting.reconciled).toBe(false);
  });

  it("counts rows, not canonical URLs, in `ingested`", () => {
    const accounting = accountRows({
      ingested: [
        { outlet: "BBC News", url: "https://bbc.co.uk/a" },
        { outlet: "BBC News", url: "https://bbc.co.uk/a" },
        { outlet: "BBC News", url: "https://bbc.co.uk/a" },
      ],
      surviving: ["https://bbc.co.uk/a"],
      rejected: [],
    });
    expect(accounting.ingested).toBe(3);
    expect(accounting.shown).toBe(1);
    expect(accounting.duplicates).toBe(2);
    expect(accounting.reconciled).toBe(true);
  });

  it("rejects a row the reject pass named even when its URL is also on the desk", () => {
    const accounting = accountRows({
      ingested: [
        { outlet: "BBC News", url: "https://bbc.co.uk/a" },
        { outlet: "TASS", url: "https://bbc.co.uk/a" },
      ],
      surviving: ["https://bbc.co.uk/a"],
      rejected: [rowKey("TASS", "https://bbc.co.uk/a")],
    });
    // The reject pass named TASS's row; BBC's copy is the one on the desk.
    expect(accounting.shown).toBe(1);
    expect(accounting.rejected).toBe(1);
    expect(accounting.reconciled).toBe(true);
  });

  it("rowKey trims both sides so a padded feed value cannot split an identity", () => {
    expect(rowKey(" BBC News ", " https://bbc.co.uk/a ")).toBe(rowKey("BBC News", "https://bbc.co.uk/a"));
    expect(rowKey("BBC News", "https://bbc.co.uk/a")).not.toBe(rowKey("BBC News", "https://bbc.co.uk/b"));
  });
});
