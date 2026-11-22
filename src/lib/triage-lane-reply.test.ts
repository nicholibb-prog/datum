import { describe, expect, it } from "vitest";

import { lanePrompt, parseLaneReply, type LaneRow } from "@/lib/triage-lane";
import { okkinNumPredict } from "@/lib/triage-lane-config";

const hex = [
  "7d9913ad95720c4e",
  "425d5ecee1089473",
  "10857b768e6bb6e4",
  "f32c2d3c333e79c7",
  "50275b6ff7df5ee6",
  "bf1a2c3d4e5f6071",
];
const rows: LaneRow[] = hex.map((id, index) => ({ id, title: `Headline ${index + 1}`, outlet: "Wire" }));

describe("lane reply parsing (triage lane truncation)", () => {
  it("numbers rows in the prompt instead of spending tokens on 16-hex ids", () => {
    const prompt = lanePrompt(rows);
    expect(prompt).toContain("1 | Wire | Headline 1");
    expect(prompt).toContain("6 | Wire | Headline 6");
    expect(prompt).not.toContain(hex[0]!);
  });

  it("maps a numbered reply back to the row ids, in order", () => {
    const text = '{"lanes":{"1":"escalate","2":"important","3":"local"},"sum":{"1":"war","2":"talks"}}';
    const parsed = parseLaneReply(text, rows);
    expect(parsed.size).toBe(6);
    expect(parsed.get(hex[0]!)?.lane).toBe("escalate");
    expect(parsed.get(hex[1]!)?.lane).toBe("important");
    expect(parsed.get(hex[2]!)?.lane).toBe("local");
    expect(parsed.get(hex[5]!)?.lane).toBe("other");
    expect(parsed.get(hex[0]!)?.summary).toBe("war");
  });

  it("still accepts real ids (older replies, hand-written tests)", () => {
    const parsed = parseLaneReply(`{"lanes":{"${hex[0]}":"duplicate"}}`, rows);
    expect(parsed.get(hex[0]!)?.lane).toBe("duplicate");
  });

  it("recovers complete pairs from a reply cut by num_predict", () => {
    // Captured from okkin-lite with 16-hex ids at num_predict=96: done_reason
    // "length", cut mid-key, no closing brace at all.
    const truncated =
      '{"lanes":{"7d9913ad95720c4e":"escalate","425d5ecee1089473":"other","10857b768e6bb6e4":"important",' +
      '"f32c2d3c333e79c7":"escalate","50275b6ff7df5ee6":"important","bf1';
    const parsed = parseLaneReply(truncated, rows);
    expect(parsed.size).toBe(6);
    expect(parsed.get(hex[0]!)?.lane).toBe("escalate");
    expect(parsed.get(hex[4]!)?.lane).toBe("important");
    // The cut row defaults to "other", like any unnamed row.
    expect(parsed.get(hex[5]!)?.lane).toBe("other");
  });

  it("accepts the array form some models return", () => {
    const text = `{"lanes":[{"id":"${hex[0]}","lane":"escalate"},{"id":"2","label":"local"}]}`;
    const parsed = parseLaneReply(text, rows);
    expect(parsed.get(hex[0]!)?.lane).toBe("escalate");
    expect(parsed.get(hex[1]!)?.lane).toBe("local");
  });

  it("leaves headroom above the 96-token default that truncated a 6-row batch", () => {
    expect(okkinNumPredict({})).toBeGreaterThanOrEqual(192);
  });
});
