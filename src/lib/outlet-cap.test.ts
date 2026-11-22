import { describe, expect, it } from "vitest";

import { OUTLET_CAP, capPerOutlet } from "@/lib/outlet-cap";

describe("per-outlet view cap", () => {
  it("keeps at most 8 items from any one outlet and preserves earlier rows", () => {
    const rows = [
      ...Array.from({ length: 10 }, (_, index) => ({ outlet: "BBC News", id: `bbc-${index}`, must: index === 0 })),
      { outlet: "Reuters", id: "reu-1", must: false },
      { outlet: "Associated Press", id: "ap-1", must: true },
    ];
    const view = capPerOutlet(rows);
    expect(OUTLET_CAP).toBe(8);
    expect(view.filter((row) => row.outlet === "BBC News")).toHaveLength(8);
    expect(view.filter((row) => row.outlet === "Reuters")).toHaveLength(1);
    expect(view.filter((row) => row.outlet === "Associated Press")).toHaveLength(1);
    expect(view[0]?.id).toBe("bbc-0");
    expect(view.some((row) => row.id === "bbc-9")).toBe(false);
    expect(view.at(-1)?.id).toBe("ap-1");
  });
});
