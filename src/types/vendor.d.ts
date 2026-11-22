declare module "topojson-client" {
  export function feature(
    topology: unknown,
    object: unknown,
  ): {
    features: Array<{
      id?: string | number;
      properties: { name: string };
      geometry: { type: string; coordinates: unknown };
      __id?: string;
    }>;
  };
}

declare module "world-atlas/countries-110m.json" {
  const value: { objects: { countries: unknown } };
  export default value;
}
