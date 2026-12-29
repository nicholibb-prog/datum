import { describe, expect, it } from "vitest";

import { listedOutlets, reportedByLabel } from "@/lib/corroboration";
import type { EventSource } from "@/lib/types";

function source(outlet: string, url: string): EventSource {
  return { outlet, url, seenAt: "2026-11-09T17:00:00.000Z", outletClass: "wire" };
}

describe("corroboration copy", () => {
  it("counts one outlet once, however its name is cased or padded", async () => {
    // Same publisher, three rows: one outlet, so the card must not claim two.
    const rows = [
      source("Reuters", "https://www.reuters.com/world/a"),
      source("reuters", "https://www.reuters.com/world/b"),
      source(" Reuters ", "https://www.reuters.com/world/c"),
    ];
    expect(listedOutlets(rows)).toEqual(["Reuters"]);
    expect(reportedByLabel(rows)).toBe("Single listed source");
  });

  it("counts distinct listed outlets and ignores unlisted hosts", async () => {
    const rows = [
      source("BBC News", "https://www.bbc.co.uk/news/a"),
      source("The Guardian", "https://www.theguardian.com/world/b"),
      source("Some Blog", "https://blog.example.org/post"),
      source("Google News", "https://news.google.com/rss/articles/c"),
    ];
    expect(listedOutlets(rows)).toEqual(["BBC News", "The Guardian"]);
    expect(reportedByLabel(rows)).toBe("Reported by 2 outlets");
  });

  it("never says a claim is confirmed", async () => {
    const rows = [
      source("Reuters", "https://www.reuters.com/world/a"),
      source("Associated Press", "https://apnews.com/article/b"),
    ];
    for (const label of [reportedByLabel(rows), reportedByLabel(rows.slice(0, 1)), reportedByLabel([])]) {
      expect(label.toLowerCase()).not.toContain("confirm");
    }
  });
});
