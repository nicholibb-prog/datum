// @vitest-environment jsdom
/** A model's label reaches the reader: on the row, on the item's page, and through the poll. */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EventCard, sameCard } from "@/components/event-card";
import { buildDesk } from "@/lib/assemble";
import { snapshot } from "@/lib/cache";
import { eventId } from "@/lib/drop-log";
import { FEEDS } from "@/lib/feeds";
import { toRailEntry } from "@/lib/rail-entry";
import { laneAsTriage, type OkkinLane } from "@/lib/triage-lane";
import { TriageLedger } from "@/lib/triage-ledger";
import type { RawItem, Triage } from "@/lib/types";
import { canonicalUrl } from "@/lib/url";
import { verdictLabel, verdictSentence } from "@/lib/verdict-label";
import { jsonResponse } from "@/lib/wire-payload";

const NOW = Date.parse("2026-11-15T18:00:00Z");

function raw(title: string, url: string, seenAt = NOW - 60_000): RawItem {
  return {
    title, url, seenAt: new Date(seenAt).toISOString(), outlet: "Test Wire", outletCountry: "USA", outletClass: "wire", language: "en",
    layer: "political", locationName: null, lat: null, lon: null, countryIso3: null, datasetAlert: false,
  };
}
const idOf = (item: RawItem) => eventId(canonicalUrl(item.url) || item.url);
const say = (lane: OkkinLane, by: "deepseek" | "local" = "deepseek", why = "Talks between governments"): Triage => laneAsTriage({ lane, summary: why }, by);
const TALKS = raw("Turkey and NATO hold Black Sea military talks", "https://example.org/talks");
const OLD = raw("Germany and France sign a defence treaty", "https://example.org/treaty", NOW - 3 * 24 * 60 * 60_000);

type Desk = { slots: Map<string, unknown>; triage: TriageLedger };
/** The real snapshot over two stored headlines, one of them only in the 7-day depth. */
function desk(ledger: TriageLedger): void {
  const bag = (globalThis as unknown as { __datum: Desk }).__datum;
  bag.slots.set(FEEDS[0]!.id, { items: [TALKS, OLD], fetchedAt: NOW, nextAt: NOW + 60_000, error: null, etag: null, modified: null });
  bag.triage = ledger;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a label is part of the page", () => {
  it("a changed label changes the revision, so an open page gets the new row", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await snapshot(NOW);
    const seen = new Set<string>();
    const step = async (rail?: Triage, depth?: Triage) => {
      const ledger = new TriageLedger(null);
      if (rail) ledger.markDone(idOf(TALKS), NOW, rail);
      if (depth) ledger.markDone(idOf(OLD), NOW, depth);
      desk(ledger);
      const snap = await snapshot(NOW);
      return { revision: snap.revision, row: snap.events.find((event) => event.id === idOf(TALKS))!, deep: snap.depth.find((event) => event.id === idOf(OLD))! };
    };
    const rules = await step();
    expect(verdictLabel(rules.row)).toBeNull();
    const major = await step(say("escalate"));
    expect(verdictLabel(major.row)).toBe("DeepSeek: Major");
    const routine = await step(say("other"));
    expect(verdictLabel(routine.row)).toBe("DeepSeek: Routine");
    const local = await step(say("other", "local"));
    expect(verdictLabel(local.row)).toBe("Local model: Routine");
    const deep = await step(say("other", "local"), say("important"));
    expect(verdictLabel(deep.deep)).toBe("DeepSeek: Important");
    for (const { revision } of [rules, major, routine, local, deep]) seen.add(revision);
    expect(seen.size).toBe(5);
    expect((await step(say("other", "local"), say("important"))).revision).toBe(deep.revision);

    // The poll an open page makes: the old revision no longer answers "nothing new".
    const ask = (tag: string) => new Request("http://127.0.0.1/api/events", { headers: { "if-none-match": `"${tag}"` } });
    expect((await jsonResponse(ask(major.revision), {}, routine.revision)).status).toBe(200);
    expect((await jsonResponse(ask(routine.revision), {}, routine.revision)).status).toBe(304);
  });

  it("the row shows the label and who gave it, and redraws when it changes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const entry = async (verdict?: Triage) => {
      const built = await buildDesk([TALKS], [], NOW, undefined, undefined, new Map(verdict ? [[idOf(TALKS), verdict]] : []));
      return toRailEntry(built.rail[0]!, "UTC", () => ({ utc: "17:59 UTC", local: "" }));
    };
    const onOpen = () => undefined;
    const before = { event: await entry(), fresh: false, onOpen };
    const after = { event: await entry(say("escalate")), fresh: false, onOpen };
    expect(sameCard(before, after)).toBe(false);
    const view = render(<EventCard {...before} />);
    expect(screen.queryByText(/DeepSeek/)).toBeNull();
    view.rerender(<EventCard {...after} />);
    expect(screen.getByText("DeepSeek: Major")).toBeTruthy();
  });

  it("the item's page adds the reason, and says so when only the word rules looked", () => {
    expect(verdictSentence({ classification: "deepseek", category: "local", summary: "A football result." })).toBe(
      "DeepSeek: Not world news. Reason given: A football result. A label never hides a headline or makes it must see.",
    );
    expect(verdictSentence({ classification: "local", category: "other", summary: "other" })).toBe("Local model: Routine. A label never hides a headline or makes it must see.");
    expect(verdictSentence({ classification: "rules", category: "conflict", summary: "x" })).toMatch(/^Sorted by word rules/);
  });
});

describe("a label never takes a headline away", () => {
  it.each(["escalate", "important", "ambiguous", "other", "local", "duplicate"] as const)("%s keeps the row where the word rules put it, unsealed", async (lane) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const plain = await buildDesk([TALKS, OLD], [], NOW);
    const labelled = await buildDesk([TALKS, OLD], [], NOW, undefined, undefined, new Map([[idOf(TALKS), say(lane)], [idOf(OLD), say(lane)]]));
    const place = (built: typeof plain) => ({ rail: built.rail.map((e) => [e.id, e.mustSee]), depth: built.depth.map((e) => [e.id, e.mustSee]), rejected: built.ledger.rejected });
    expect(place(labelled)).toEqual(place(plain));
    expect(plain.rail).toHaveLength(1);
  });
});

describe("a label survives a restart", () => {
  it("is read back from the ledger, before and after it is compacted", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "datum-verdict-")), "ledger.jsonl");
    const first = new TriageLedger(path);
    first.markDone("a", 1_000, say("escalate"));
    first.markDone("b", 1_000, say("local", "local", 'odd "quotes"\nand lines'));
    first.markDone("c", 1_000);
    const second = new TriageLedger(path);
    expect(second.verdict("a")).toEqual(say("escalate"));
    expect(second.verdict("b")).toEqual(say("local", "local", 'odd "quotes"\nand lines'));
    // A row an older version answered has no label on file. It is still not asked again.
    expect(second.verdict("c")).toBeUndefined();
    expect(second.isDone("c")).toBe(true);
    second.touch();
    await second.compactAsync();
    expect(new TriageLedger(path).verdict("a")).toEqual(say("escalate"));
  });
});
