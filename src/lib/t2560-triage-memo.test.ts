import { afterEach, describe, expect, it } from "vitest";

import { triageMapForTest, type TrieMapMemo } from "@/lib/cache";
import { freshStore } from "@/lib/freshness-store";

/**
 * B9/53: one build used to build the annotation map twice. The memo keeps the
 * first map for the rest of that build and throws it away when the
 * annotations change (the pass bumps `okkinAnnotationsAt`).
 */
describe("B9/53 per-build triage map memo", () => {
  afterEach(() => freshStore().aliases?.clear());

  const state = (at: number) => ({
    okkinAnnotations: { "https://e.org/a": { classified: true }, "https://e.org/b": { classified: false } },
    okkinAnnotationsAt: at,
  });

  it("returns the same map twice inside a build", () => {
    const memo: TrieMapMemo = {};
    const first = triageMapForTest(state(1), memo);
    const second = triageMapForTest(state(1), memo);
    expect(second).toBe(first);
    expect(first.get("https://e.org/a")).toBe("okkin");
    expect(first.get("https://e.org/b")).toBe("rules");
  });

  it("rebuilds when the annotations changed", () => {
    const s1 = state(1);
    const first = triageMapForTest(s1);
    const again = triageMapForTest(s1);
    expect(again).not.toBe(first);
    const memo: TrieMapMemo = {};
    triageMapForTest(state(1), memo);
    const afterChange = triageMapForTest(state(2), memo);
    expect(afterChange.get("https://e.org/a")).toBe("okkin");
  });
});
