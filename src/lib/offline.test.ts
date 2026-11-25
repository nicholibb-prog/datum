import { describe, expect, it } from "vitest";

import { nextPollHealth, OFFLINE_AFTER_MISSES, offlineLine, ONLINE } from "@/lib/offline";

describe("poll health (item 97)", () => {
  it("stays online until the third consecutive miss", () => {
    let health = ONLINE;
    health = nextPollHealth(health, "miss");
    expect(health).toEqual({ misses: 1, offline: false });
    health = nextPollHealth(health, "miss");
    expect(health).toEqual({ misses: 2, offline: false });
    health = nextPollHealth(health, "miss");
    expect(health).toEqual({ misses: OFFLINE_AFTER_MISSES, offline: true });
  });

  it("returns the same object for a healthy poll while online, so no re-render", () => {
    expect(nextPollHealth(ONLINE, "ok")).toBe(ONLINE);
  });

  it("one success clears the count and the flag", () => {
    let health = ONLINE;
    for (let index = 0; index < 4; index += 1) health = nextPollHealth(health, "miss");
    expect(health.offline).toBe(true);
    expect(nextPollHealth(health, "ok")).toEqual(ONLINE);
  });

  it("counts the attempt in the offline line and clamps the wait at zero", () => {
    const offline = { misses: 5, offline: true };
    expect(offlineLine(offline, 4_200)).toBe("Offline — retrying in 5s (attempt 5)");
    expect(offlineLine(offline, 0)).toBe("Offline — retrying in 0s (attempt 5)");
    expect(offlineLine({ misses: 1, offline: false }, 1_000)).toBe("");
  });
});
