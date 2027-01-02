import { describe, expect, it } from "vitest";

import {
  deskStateLine,
  nextPollHealth,
  OFFLINE_AFTER_MISSES,
  offlineAnnouncement,
  offlineCountdown,
  offlineLine,
  ONLINE,
} from "@/lib/offline";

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

  it("keeps the alert text stable while the one-second countdown ticks", () => {
    const offline = { misses: 4, offline: true };
    // Same announcement on every attempt, so role="alert" is not re-read as
    // the countdown changes.
    expect(offlineAnnouncement(offline)).toBe(offlineAnnouncement({ misses: 9, offline: true }));
    expect(offlineAnnouncement(offline)).toBe("Offline — the desk cannot get a fresh snapshot.");
    expect(offlineAnnouncement(offline)).not.toContain("retrying");
    expect(offlineCountdown(offline, 4_200)).toBe("Retrying in 5s (attempt 4).");
    expect(offlineCountdown(offline, 900)).not.toBe(offlineCountdown(offline, 4_200));
    // The scheduled time has passed: the retry is due/in flight, not "0s".
    expect(offlineCountdown(offline, 0, false)).toBe("Retrying now (attempt 4).");
    expect(offlineAnnouncement({ misses: 0, offline: false })).toBe("");
    expect(offlineCountdown({ misses: 0, offline: false }, 1_000)).toBe("");
  });
});

describe("stale and partial snapshot state (W12)", () => {
  it("says nothing answered and the desk will try again", () => {
    expect(deskStateLine({ stale: true, partial: false, failed: 41, listed: 41 })).toBe(
      "No listed source answered. The rows below are the last items kept; the desk will try again.",
    );
  });

  it("names a partial feed from the server flag and from the counts", () => {
    expect(deskStateLine({ stale: false, partial: true, failed: 2, listed: 41 })).toContain(
      "Partial feed: 2 of 41 listed sources did not answer",
    );
    // A never-fetched feed is not ok but carries no error, so the server's
    // any-error flag alone would call this desk complete.
    expect(deskStateLine({ stale: false, partial: false, failed: 1, listed: 41 })).toContain(
      "Partial feed: 1 of 41",
    );
  });

  it("stays quiet when every listed source answered", () => {
    expect(deskStateLine({ stale: false, partial: false, failed: 0, listed: 41 })).toBeNull();
  });
});
