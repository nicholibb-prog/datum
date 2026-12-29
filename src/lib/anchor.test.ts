import { describe, expect, it } from "vitest";

import { anchorReason } from "@/lib/anchor";

const base = {
  layer: "political",
  mentioned: [] as string[],
  country: null as string | null,
  themes: [] as string[],
  reasons: [] as string[],
  datasetAlert: false,
};

describe("anchorReason: the sport/recipe veto (W04)", () => {
  it("still drops a country-name-only sport or recipe title", () => {
    expect(anchorReason({ ...base, mentioned: ["LKA"], title: "Sri Lanka cricket team wins the series" })).toBe("not_geopolitical");
    expect(anchorReason({ ...base, mentioned: ["FRA"], title: "Sourdough recipe from a Paris bakery" })).toBe("not_geopolitical");
    expect(anchorReason({ ...base, title: "Tennis results round-up" })).toBe("not_geopolitical");
  });

  it("keeps a sport title that reports an attack", () => {
    // "attack"/"killed" were not in the veto list, so a hard-news row that
    // happened to mention a stadium was dropped as not_geopolitical.
    expect(anchorReason({ ...base, mentioned: ["PAK"], title: "Rocket attack kills three at a football stadium in Pakistan" })).toBeNull();
    expect(anchorReason({ ...base, mentioned: ["IRQ"], title: "Bomb blast near Olympic venue" })).toBeNull();
    expect(anchorReason({ ...base, country: "UKR", title: "Cricket league suspended after drone strike" })).toBeNull();
  });

  it("keeps a title a named desk already matched", () => {
    // The desk match is an anchor of its own; the veto used to run first and
    // drop the row anyway.
    expect(anchorReason({ ...base, themes: ["south-china-sea"], title: "South China Sea cricket tournament opens" })).toBeNull();
    expect(anchorReason({ ...base, themes: ["kashmir"], title: "Kashmir cricket league final" })).toBeNull();
  });

  it("keeps a title a material rule already matched", () => {
    expect(anchorReason({ ...base, reasons: ["reported_fatalities"], title: "Football stadium hit, 12 killed" })).toBeNull();
  });

  it("never rejects the physical layer or a dataset alert", () => {
    expect(anchorReason({ ...base, layer: "physical", title: "Football stadium earthquake" })).toBeNull();
    expect(anchorReason({ ...base, datasetAlert: true, title: "Golf course wildfire" })).toBeNull();
  });
});
