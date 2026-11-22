import { describe, expect, it } from "vitest";

import { heapFlag } from "@/lib/boot";

/** t2469: the app OOMed at Node's default heap right after boot on 2026-11-19. */
describe("heap pin (t2469)", () => {
  it("adds a 6 GB heap only when the caller did not choose one", () => {
    expect(heapFlag({})).toBe("--max-old-space-size=6144");
    expect(heapFlag({ NODE_OPTIONS: "--enable-source-maps" })).toBe("--max-old-space-size=6144");
    expect(heapFlag({ NODE_OPTIONS: "--max-old-space-size=3072" })).toBeNull();
  });
});
