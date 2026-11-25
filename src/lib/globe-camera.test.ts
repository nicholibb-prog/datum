import { describe, expect, it } from "vitest";

import { cameraToStore, parseCamera } from "@/lib/globe-camera";

describe("stored camera (item 116)", () => {
  it("round-trips a camera inside the bounds", () => {
    const camera = { lat: 12.5, lng: -34.25, altitude: 1.8 };
    expect(parseCamera(cameraToStore(camera))).toEqual(camera);
  });

  it("returns null for missing, broken or hostile input", () => {
    expect(parseCamera(null)).toBeNull();
    expect(parseCamera("")).toBeNull();
    expect(parseCamera("{")).toBeNull();
    expect(parseCamera("null")).toBeNull();
    expect(parseCamera(JSON.stringify({ lat: 200, lng: 0, altitude: 2 }))).toBeNull();
    expect(parseCamera(JSON.stringify({ lat: 0, lng: 0, altitude: 0 }))).toBeNull();
    expect(parseCamera(JSON.stringify({ lat: "1", lng: 2, altitude: 3 }))).toBeNull();
  });

  it("clamps an extreme altitude instead of refusing the view", () => {
    const parsed = parseCamera(JSON.stringify({ lat: 1, lng: 2, altitude: 9999 }));
    expect(parsed).not.toBeNull();
    expect(parsed!.altitude).toBeLessThan(9999);
  });
});
