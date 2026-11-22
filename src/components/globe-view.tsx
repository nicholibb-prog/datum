"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";

import { indexByFeature, stackPoints, usablePoint } from "@/lib/globe-points";
import { countryShapes } from "@/lib/countries";
import {
  GLOBE_ATMOSPHERE_ALTITUDE,
  GLOBE_MAX_ALTITUDE,
  GLOBE_MIN_ALTITUDE,
  clampAltitude,
  globeAutoRotate,
  globeProxySize,
  globeView,
} from "@/lib/globe-motion";
import { probeWebgl } from "@/lib/webgl";
import type { GlobeMethods } from "react-globe.gl";

// The globe.gl bundle touches window and WebGL, so it is client-only. The
// probe runs before the chunk is needed; on a machine without WebGL the panel
// never downloads three.js and paints a static fallback instead.
const Globe = dynamic(() => import("react-globe.gl"), {
  ssr: false,
  loading: () => <p className="globe-note">Loading the sphere…</p>,
});

export interface GlobePoint {
  id: string;
  lat: number;
  lng: number;
  mustSee: boolean;
}

interface GlobeViewProps {
  marked: Record<string, "event" | "must">;
  points: GlobePoint[];
  onCountry: (iso3: string | null, name: string) => void;
  onPoint: (id: string) => void;
}

type Controls = {
  autoRotate?: boolean;
  autoRotateSpeed?: number;
  enableZoom?: boolean;
  minDistance?: number;
  maxDistance?: number;
};

export function GlobeView({ marked, points, onCountry, onPoint }: GlobeViewProps) {
  const box = useRef<HTMLDivElement>(null);
  const globeRef = useRef<GlobeMethods | undefined>(undefined);
  const [size, setSize] = useState({ width: 0, height: 0 });

  const [hover, setHover] = useState("Drag to turn the sphere");
  const ocean = useMemo(() => {
    if (typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    canvas.width = 8;
    canvas.height = 8;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.fillStyle = "#1a242b";
    context.fillRect(0, 0, 8, 8);
    return canvas.toDataURL("image/png");
  }, []);
  const shapes = useMemo(() => countryShapes(), []);
  const polygons = useMemo(() => shapes.map((shape) => shape.feature), [shapes]);
  const byFeature = useMemo(() => indexByFeature(shapes), [shapes]);
  const unmapped = shapes.filter((shape) => !shape.iso3);

  // t2469: drop a null fix (0,0) and any off-sphere pair before they reach the
  // buffer; they used to draw as a phantom stack in the Gulf of Guinea.
  const stacked = useMemo(() => stackPoints(points.filter((point) => usablePoint(point.lat, point.lng))), [points]);
  // Keep the camera fit the same when the slot is re-measured: refit only when
  // the globe first mounts or the slot actually changes size, never on every
  // data tick (a refit during a drag snapped the view back).
  const fitKey = `${size.width}x${size.height}`;
  const fitted = useRef("");
  // Points are memoised on the stack itself; re-creating the array on every
  // render is what makes globe.gl re-upload the whole buffer.
  const pointData = useMemo(
    () =>
      stacked.map((entry) => ({
        id: entry.x.id,
        ids: entry.ids,
        count: entry.count,
        mustSee: entry.mustSee,
        lat: entry.x.lat,
        lng: entry.x.lng,
      })),
    [stacked],
  );

  // Lazy initialiser: the probe runs during the first client render, so the
  // component never paints a loader it cannot yet justify and never sets state
  // from an effect. The server render reports "unknown" and paints a placeholder.
  // (See the probe effect below: the initial state must match the server.)
  const [support, setSupport] = useState<"unknown" | "webgl2" | "webgl" | "none">("unknown");

  // The probe must run after mount. Running it inside useState() would give the
  // client a different first render than the server ("unknown"), and React 19
  // resolves that mismatch in the server tree's favour: data-webgl stayed
  // "unknown" and the globe never drew.
  useEffect(() => {
    // Deferred one frame: probeWebgl() is synchronous, and setting state
    // directly in an effect body is a cascading render (React 19 lint). The
    // probe result is needed only after paint, so a frame costs nothing.
    const frame = window.requestAnimationFrame(() => {
      const detected = probeWebgl();
      setSupport((prev) => (prev === detected ? prev : detected));
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const next = globeProxySize(rect.width, rect.height);
      setSize((prev) => (prev.width === next.width && prev.height === next.height ? prev : next));
    };
    measure();
    const frame = window.requestAnimationFrame(measure);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  // Re-assert the camera after the globe is ready and only when the slot's box
  // actually changes (t2469). globe.gl keeps its own renderer size, so a panel
  // change must move the view too; an unchanged box must not.
  useEffect(() => {
    if (size.width === 0 || support === "none") return;
    if (fitted.current === fitKey) return;
    fitted.current = fitKey;
    const frame = window.requestAnimationFrame(() => {
      const methods = globeRef.current;
      if (!methods) return;
      const current = methods.pointOfView();
      // A resize keeps the frame close to true scale instead of drifting out.
      methods.pointOfView({ lat: current.lat, lng: current.lng, altitude: clampAltitude(current.altitude) }, 0);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [size, support, fitKey]);

  if (support === "none") {
    const markedRows = Object.entries(marked)
      .sort((a, b) => (a[1] === b[1] ? a[0].localeCompare(b[0]) : a[1] === "must" ? -1 : 1));
    const core = markedRows.slice(0, 24);
    // t2469: a highlighted code with no polygon on the 110m atlas (Somaliland,
    // Djibouti before the numeric fix) used to vanish from the fallback list
    // because its name resolved to the bare code; keep every mark visible.
    const rest = markedRows.slice(24).map(([iso3]) => shapes.find((shape) => shape.iso3 === iso3)?.name ?? iso3);
    return (
      <div ref={box} className="globe-slot globe-fallback" role="img" aria-label="Country highlights without WebGL">
        <p className="globe-note">
          This browser has no WebGL, so the sphere cannot draw. The rail on the right still carries every item, and each
          row nests into its region, country, and record.
        </p>
        <ul className="fallback-countries">
          {core.map(([iso3, mark]) => {
            const name = shapes.find((shape) => shape.iso3 === iso3)?.name ?? iso3;
            return (
              <li key={iso3} className={mark === "must" ? "must" : undefined}>
                <button type="button" onClick={() => onCountry(iso3, name)}>
                  {name}
                  {mark === "must" ? " · must see" : ""}
                </button>
              </li>
            );
          })}
        </ul>
        {rest.length > 0 ? (
          <p className="globe-note">
            {rest.length} more marked: {rest.join(", ")}
          </p>
        ) : null}
        {Object.keys(marked).length === 0 ? <p className="globe-note">{points.length} located items, no country mark yet.</p> : null}
        {unmapped.length > 0 ? (
          <p className="globe-note">No country code on the atlas for: {unmapped.map((shape) => shape.name).join(", ")}.</p>
        ) : null}
      </div>
    );
  }

  return (
    <div
      ref={box}
      className="globe-slot"
      data-webgl={support}
      onPointerDown={() => {
        const controls = globeRef.current?.controls() as Controls | undefined;
        if (controls) controls.autoRotate = false;
      }}
    >
      {size.width > 0 && support !== "unknown" ? (
        <Globe
          ref={globeRef}
          width={size.width}
          height={size.height}
          backgroundColor="rgba(0,0,0,0)"
          globeImageUrl={ocean}
          showAtmosphere
          atmosphereColor="#c6a15b"
          atmosphereAltitude={GLOBE_ATMOSPHERE_ALTITUDE}
          polygonsData={polygons}
          polygonAltitude={0.004}
          polygonCapCurvatureResolution={5}
          polygonsTransitionDuration={0}
          polygonCapColor={(polygon) => {
            const iso3 = byFeature.get(polygon)?.iso3;
            const mark = iso3 ? marked[iso3] : undefined;
            if (mark === "must") return "rgba(143, 45, 50, 0.72)";
            if (mark === "event") return "rgba(198, 161, 91, 0.62)";
            return "rgba(214, 206, 192, 0.38)";
          }}
          polygonSideColor={() => "rgba(244, 239, 230, 0.08)"}
          polygonStrokeColor={() => "rgba(244, 239, 230, 0.72)"}
          onPolygonHover={(polygon) => {
            const entry = byFeature.get(polygon);
            setHover(entry ? `${entry.name} · click to nest` : "Drag to turn the sphere");
          }}
          onPolygonClick={(polygon) => {
            const entry = byFeature.get(polygon);
            if (!entry) return;
            onCountry(entry.iso3, entry.name);
          }}
          pointsData={pointData}
          pointLat="lat"
          pointLng="lng"
          pointAltitude={0.02}
          pointRadius={(entry) => {
            const point = entry as { count: number; mustSee: boolean };
            const base = point.mustSee ? 0.55 : 0.32;
            return base + Math.min(0.35, Math.log2(point.count + 1) * 0.08);
          }}
          pointColor={(entry) => ((entry as { mustSee: boolean }).mustSee ? "#8f2d32" : "#f4efe6")}
          pointResolution={8}
          pointsMerge={false}
          pointsTransitionDuration={0}
          onPointClick={(entry) => {
            const ids = (entry as { ids?: string[] }).ids ?? [(entry as { id: string }).id];
            onPoint(ids[0]);
          }}
          onGlobeReady={() => {
            const methods = globeRef.current;
            if (!methods) return;
            const controls = methods.controls() as Controls | undefined;
            if (controls) {
              const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
              controls.autoRotate = globeAutoRotate(reduced);
              controls.autoRotateSpeed = 0.35;
              controls.enableZoom = true;
              // Distance bounds around a unit sphere: ~1.02x (close) to 3.2x (far).
              controls.minDistance = 100 * GLOBE_MIN_ALTITUDE;
              controls.maxDistance = 100 * GLOBE_MAX_ALTITUDE;
            }
            // True-scale framing: the sphere fills the slot instead of floating
            // as a marble at altitude 2.45, which is what Nick saw.
            methods.pointOfView(globeView(), 0);
          }}
        />
      ) : (
        <p className="globe-note">Loading the sphere…</p>
      )}
      <p className="globe-caption">{hover}</p>
    </div>
  );
}
