import { feature } from "topojson-client";

import world from "world-atlas/countries-110m.json";
import { iso3FromName, iso3FromNumeric } from "@/lib/iso-numeric";

export interface CountryShape {
  iso3: string | null;
  name: string;
  feature: {
    id?: string | number;
    properties: { name: string };
    geometry: { type: string; coordinates: unknown };
    __id?: string;
  };
}

let shapes: CountryShape[] | null = null;

export function countryShapes(): CountryShape[] {
  if (shapes) return shapes;
  const collection = feature(
    world as never,
    (world as { objects: { countries: unknown } }).objects.countries,
  ) as { features: CountryShape["feature"][] };
  shapes = collection.features.map((entry) => {
    const name = entry.properties?.name ?? "Unknown";
    const iso3 = iso3FromNumeric(entry.id) ?? iso3FromName(name);
    entry.__id = String(entry.id ?? name);
    return { iso3, name, feature: entry };
  });
  return shapes;
}

export function countryName(iso3: string | null | undefined): string {
  if (!iso3) return "Unlisted place";
  return countryShapes().find((shape) => shape.iso3 === iso3)?.name ?? iso3;
}
