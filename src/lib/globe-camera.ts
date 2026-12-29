import { clampAltitude } from "@/lib/globe-motion";

/**
 * Item 116: every reload reframed the sphere, so a view the reader had found was
 * lost. The camera is stored per tab (sessionStorage), not per machine.
 */
export const CAMERA_KEY = "datum.globe.view";

export interface Camera {
  lat: number;
  lng: number;
  altitude: number;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Parses a stored camera. Anything malformed, out of range, or from another
 * schema returns null and the default framing is used.
 */
export function parseCamera(text: string | null | undefined): Camera | null {
  if (!text) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  const lat = finite(record.lat);
  const lng = finite(record.lng);
  const altitude = finite(record.altitude);
  if (lat == null || lng == null || altitude == null) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  if (altitude <= 0) return null;
  return { lat, lng, altitude: clampAltitude(altitude) };
}

export function cameraToStore(camera: Camera): string {
  return JSON.stringify({ lat: camera.lat, lng: camera.lng, altitude: clampAltitude(camera.altitude) });
}

/** The "Reset view" fly-back is 700 ms of camera motion. */
export const CAMERA_RESET_MS = 700;

/**
 * Reduced motion gets the destination frame with no fly-back. The setting is
 * read at click time, so a reader who turns motion off mid-session is honoured.
 */
export function cameraResetMs(prefersReducedMotion: boolean): number {
  return prefersReducedMotion ? 0 : CAMERA_RESET_MS;
}
