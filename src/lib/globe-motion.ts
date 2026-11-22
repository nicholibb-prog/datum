export function globeAutoRotate(prefersReducedMotion: boolean): boolean {
  return !prefersReducedMotion;
}

// The globe paints at 1:1 true scale: the sphere diameter on screen is the
// slot's short side, never a plate carrée / Mercator stretch. The camera pulls
// back from altitude 1.0 (sphere fills the slot) by the padding constant.
export const GLOBE_ALTITUDE = 1.16;
export const GLOBE_MIN_ALTITUDE = 1.02;
export const GLOBE_MAX_ALTITUDE = 3.2;

export function globeView(altitude = GLOBE_ALTITUDE): { lat: number; lng: number; altitude: number } {
  return { lat: 16, lng: 18, altitude };
}

export const GLOBE_ATMOSPHERE_ALTITUDE = 0.12;

// react-globe.gl is a proxy: its canvas is an off-range render target stretched
// to the slot, so give it the slot's real pixel box (floor, min 200px).
export function globeProxySize(width: number, height: number): { width: number; height: number } {
  return {
    width: Math.max(200, Math.floor(Number.isFinite(width) ? width : 0)),
    height: Math.max(200, Math.floor(Number.isFinite(height) ? height : 0)),
  };
}

export function clampAltitude(altitude: number): number {
  if (!Number.isFinite(altitude)) return GLOBE_ALTITUDE;
  return Math.min(GLOBE_MAX_ALTITUDE, Math.max(GLOBE_MIN_ALTITUDE, altitude));
}
