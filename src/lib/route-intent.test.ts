import { describe, expect, it } from "vitest";

import { routeIntent } from "@/lib/route-intent";

describe("routeIntent: private contact shapes (W04)", () => {
  it("catches a number written with a parenthesised area code", () => {
    // "(555) 010-9999" matched none of the three old phone shapes and left the
    // machine as an ordinary headline.
    expect(routeIntent("Aide called (555) 010-9999 after the vote", "Wire")).toEqual({ model: "okkin", reason: "private" });
    expect(routeIntent("Tip line (020) 7946 0958 rang twice", "Wire")).toEqual({ model: "okkin", reason: "private" });
  });

  it("catches an international number written with spaces", () => {
    expect(routeIntent("Hotline 0044 20 7946 0958 rang", "Wire")).toEqual({ model: "okkin", reason: "private" });
    expect(routeIntent("Desk 020 7946 0958 answered", "Wire")).toEqual({ model: "okkin", reason: "private" });
  });

  it("still catches the plain shapes", () => {
    for (const title of ["Call 555-010-9999 now", "Call 555.010.9999 now", "Ring 07700900123 today", "Dial +1 555 010 9999"]) {
      expect(routeIntent(title, "Wire"), title).toEqual({ model: "okkin", reason: "private" });
    }
  });

  it("does not turn an ordinary count, date or score into a phone number", () => {
    for (const title of [
      "Census shows 3 million residents",
      "Parliament approves the 2027 budget",
      "Final score 3-2 after extra time",
      "Turnout was 63.4 per cent on 2026-11-03",
    ]) {
      expect(routeIntent(title, "Wire"), title).toEqual({ model: "deepseek", reason: null });
    }
  });
});

describe("routeIntent: violence words (W04)", () => {
  it("keeps a vaccination or one-off 'shot' out of the controversial lane", () => {
    // "shot" alone sent "booster shot" copy to Okkin, which is paid per row.
    expect(routeIntent("Booster shot campaign begins in the north", "Wire")).toEqual({ model: "deepseek", reason: null });
    expect(routeIntent("A shot in the arm for the economy", "Wire")).toEqual({ model: "deepseek", reason: null });
  });

  it("still sends real gun violence to Okkin", () => {
    for (const title of ["Two shot dead in raid", "Shots fired near the border", "Man shot at by guards", "Police shooting under review"]) {
      expect(routeIntent(title, "Wire"), title).toEqual({ model: "okkin", reason: "controversial" });
    }
  });
});
