import { describe, expect, it } from "vitest";

import { makeTicker } from "@/lib/assemble";

/**
 * Item 1: the build used to yield every 64 rows, and each yield is a trip
 * through the loop's I/O phases. On a busy desk that was ~500 trips and a
 * 1.5 s build stretched past 13 s. The ticker keeps the stall bound but makes
 * the number of trips scale with synchronous work instead of row count.
 */
describe("build ticker (item 1)", () => {
  it("does not yield while the budget has not elapsed", async () => {
    let yields = 0;
    const tick = makeTicker(() => {
      yields += 1;
    }, 50);
    for (let i = 0; i < 2_000; i += 1) await tick();
    expect(yields).toBe(0);
  });

  it("yields once the budget has elapsed, and then keeps yielding", async () => {
    let yields = 0;
    const tick = makeTicker(() => {
      yields += 1;
    }, 2);
    const start = performance.now();
    while (performance.now() - start < 30) await tick();
    // ~15 windows of 2 ms; the assertion is loose because a loaded CI box can
    // stretch either side, but it must have yielded more than once.
    expect(yields).toBeGreaterThanOrEqual(2);
  });

  it("awaits the caller's tick so a real setImmediate hands the loop back", async () => {
    const order: string[] = [];
    const tick = makeTicker(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      order.push("tick");
    }, 0);
    await tick();
    order.push("after");
    expect(order).toEqual(["tick", "after"]);
  });
});
