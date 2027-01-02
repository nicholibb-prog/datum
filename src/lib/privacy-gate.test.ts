import { describe, expect, it } from "vitest";

import { holdsPrivateDetail } from "@/lib/privacy-gate";

describe("privacy gate: contact shapes", () => {
  it("catches a number written with a parenthesised area code", () => {
    // "(555) 010-9999" matched none of the three old phone shapes and left the
    // machine as an ordinary headline.
    expect(holdsPrivateDetail("Aide called (555) 010-9999 after the vote", "Wire")).toBe(true);
    expect(holdsPrivateDetail("Tip line (020) 7946 0958 rang twice", "Wire")).toBe(true);
  });

  it("catches an international number written with spaces", () => {
    expect(holdsPrivateDetail("Hotline 0044 20 7946 0958 rang", "Wire")).toBe(true);
    expect(holdsPrivateDetail("Desk 020 7946 0958 answered", "Wire")).toBe(true);
  });

  it("still catches the plain shapes", () => {
    for (const title of ["Call 555-010-9999 now", "Call 555.010.9999 now", "Ring 07700900123 today", "Dial +1 555 010 9999"]) {
      expect(holdsPrivateDetail(title, "Wire"), title).toBe(true);
    }
  });

  it("does not turn an ordinary count, date or score into a phone number", () => {
    for (const title of [
      "Census shows 3 million residents",
      "Parliament approves the 2027 budget",
      "Final score 3-2 after extra time",
      "Turnout was 63.4 per cent on 2026-11-03",
    ]) {
      expect(holdsPrivateDetail(title, "Wire"), title).toBe(false);
    }
  });
});

describe("privacy gate: the rest", () => {
  it("catches e-mail, ID numbers, addresses, and a contact route beside family detail", () => {
    for (const title of [
      "Write to jane.doe@example.org about the leak",
      "Leaked file lists 123-45-6789",
      "Protest outside 14 Elm Street in Leeds",
      "Letter sent to SW1A 1AA returned",
      "Phone of his wife was tapped",
    ]) {
      expect(holdsPrivateDetail(title, "Wire"), title).toBe(true);
    }
  });

  it("lets war, terror and crime news through: that is what the desk is for", () => {
    for (const title of ["Two shot dead in raid", "Suicide bomber kills 12 in Kabul", "Hostages freed after militants flee", "Fentanyl cartel leader arrested"]) {
      expect(holdsPrivateDetail(title, "Wire"), title).toBe(false);
    }
  });
});
