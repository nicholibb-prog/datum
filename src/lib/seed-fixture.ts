import type { RawItem } from "@/lib/types";

export function isSeedMode(env: Record<string, string | undefined> = process.env): boolean {
  return env.DATUM_SEED === "1";
}

/** Labeled fixture. Used only when DATUM_SEED=1. Not a live feed. */
export function seedRawItems(now: number): RawItem[] {
  const seen = new Date(now - 60 * 60 * 1000).toISOString();
  const row = (partial: Pick<RawItem, "title" | "url" | "outlet" | "outletClass"> & Partial<RawItem>): RawItem => ({
    seenAt: seen,
    outletCountry: null,
    language: "en",
    layer: "political",
    locationName: null,
    lat: null,
    lon: null,
    countryIso3: null,
    datasetAlert: false,
    ...partial,
  });
  return [
    row({
      title: "Russian bombing kills 12 people in Kharkiv, Ukraine says",
      url: "https://www.bbc.co.uk/news/seed-kharkiv",
      outlet: "BBC News",
      outletClass: "broadcaster",
      outletCountry: "GBR",
    }),
    row({
      title: "Russian bombing kills 12 people in Kharkiv, Ukraine says",
      url: "https://www.theguardian.com/world/seed-kharkiv",
      outlet: "The Guardian",
      outletClass: "local_press",
    }),
    row({
      title: "Turkey and NATO hold Black Sea military talks",
      url: "https://www.bbc.co.uk/news/seed-turkey",
      outlet: "BBC News",
      outletClass: "broadcaster",
      outletCountry: "GBR",
    }),
    row({
      title: "Turkey and NATO hold Black Sea military talks",
      url: "https://www.reuters.com/world/seed-turkey",
      outlet: "Reuters",
      outletClass: "wire",
    }),
    row({
      title: "Jared Kushner envoy discusses the Abraham Accords",
      url: "https://www.bbc.co.uk/news/seed-kushner",
      outlet: "BBC News",
      outletClass: "broadcaster",
      outletCountry: "GBR",
    }),
    row({
      title: "Jared Kushner envoy discusses the Abraham Accords",
      url: "https://www.theguardian.com/world/seed-kushner",
      outlet: "The Guardian",
      outletClass: "local_press",
    }),
    row({
      title: "Taiwan Strait PLA drills near Taipei draw a US statement",
      url: "https://www.bbc.co.uk/news/seed-taiwan",
      outlet: "BBC News",
      outletClass: "broadcaster",
      outletCountry: "GBR",
    }),
    row({
      title: "Taiwan Strait PLA drills near Taipei draw a US statement",
      url: "https://www.reuters.com/world/seed-taiwan",
      outlet: "Reuters",
      outletClass: "wire",
    }),
    row({
      title: "Bureau of Industry and Security issues an export control rule for NVIDIA chips",
      url: "https://www.federalregister.gov/documents/seed/nvidia",
      outlet: "Federal Register",
      outletClass: "official",
      outletCountry: "USA",
    }),
    row({
      title: "M 6.6 earthquake, 40 km SE of Fiji",
      url: "https://earthquake.usgs.gov/earthquakes/eventpage/seed",
      outlet: "USGS",
      outletClass: "dataset",
      outletCountry: "USA",
      layer: "physical",
      lat: -18.1,
      lon: 178.2,
      locationName: "Fiji region",
      datasetAlert: true,
    }),
  ];
}

/** Model labels for the fixture, as [story, label, who, why]: both lanes, and rows left to the word rules. */
export const SEED_VERDICTS = [
  ["seed-kharkiv", "escalate", "deepseek", "Air attack with many dead"],
  ["seed-turkey", "important", "deepseek", "Military talks between governments"],
  ["seed-kushner", "other", "local", "routine diplomacy"],
] as const;
