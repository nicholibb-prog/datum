import { describe, expect, it } from "vitest";

import { CAMERA_RESET_MS, cameraResetMs, cameraToStore, parseCamera } from "@/lib/globe-camera";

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

describe("reset view motion", () => {
  it("flies back in 700 ms, or not at all when motion is reduced", () => {
    expect(cameraResetMs(false)).toBe(CAMERA_RESET_MS);
    expect(CAMERA_RESET_MS).toBeGreaterThan(0);
    expect(cameraResetMs(true)).toBe(0);
  });
});
