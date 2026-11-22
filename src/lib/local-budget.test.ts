import { describe, expect, it } from "vitest";

import { LocalBudget } from "@/lib/local-budget";

describe("local summarize budget (item 75)", () => {
  it("allows six calls a minute per caller and refuses the seventh", () => {
    const budget = new LocalBudget(6, 60_000);
    for (let i = 0; i < 6; i += 1) {
      const grant = budget.take("loopback", 1_000);
      expect(grant.ok).toBe(true);
      if (grant.ok) grant.release();
    }
    const refused = budget.take("loopback", 1_000);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.retryAfterSec).toBe(60);
  });

  it("refuses a second call while the first is still in flight", () => {
    const budget = new LocalBudget();
    const first = budget.take("loopback", 0);
    expect(first.ok).toBe(true);
    expect(budget.take("loopback", 0).ok).toBe(false);
    if (first.ok) first.release();
    expect(budget.take("loopback", 0).ok).toBe(true);
  });

  it("frees the window as time passes and keeps callers separate", () => {
    const budget = new LocalBudget(1, 20_000);
    const early = budget.take("a", 0);
    expect(early.ok).toBe(true);
    if (early.ok) early.release();
    expect(budget.take("a", 5_000).ok).toBe(false);
    // Past the window the slot is free again.
    expect(budget.take("a", 21_000).ok).toBe(true);
    // Another caller never shares the budget.
    expect(budget.take("b", 21_000).ok).toBe(true);
  });

  it("release is idempotent so a double finally cannot free a busy slot twice", () => {
    const budget = new LocalBudget(1, 60_000);
    const grant = budget.take("loopback", 0);
    if (!grant.ok) throw new Error("expected a grant");
    grant.release();
    grant.release();
    expect(budget.state("loopback", 0)).toEqual({ used: 1, inFlight: false });
    // The one slot is spent on the window; a second caller for this key waits.
    expect(budget.take("loopback", 0).ok).toBe(false);
  });
});
