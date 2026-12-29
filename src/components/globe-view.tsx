"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

import { GlobeBoundary } from "@/components/globe-boundary";
import { Button } from "@/components/ui/button";
import { indexByFeature, pinShortlist, stackPoints, usablePoint } from "@/lib/globe-points";
import { isTap, pickPinId } from "@/lib/globe-pick";
import { CAMERA_KEY, cameraResetMs, cameraToStore, parseCamera } from "@/lib/globe-camera";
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
import { PALETTE, rgba } from "@/lib/palette";
import { applyPixelRatio, probeWebgl, resetWebglProbe, type WebglSupport } from "@/lib/webgl";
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
  /** Where the cluster sits, for the keyboard list (item 112). */
  label: string;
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

/** Item 107: module constants, so globe.gl sees one function for all renders. */
const sideColor = () => rgba(PALETTE.paper, 0.08);
const strokeColor = () => rgba(PALETTE.paper, 0.72);
const pointColor = (entry: object) => ((entry as { mustSee: boolean }).mustSee ? PALETTE.seal : PALETTE.paper);
const pointRadius = (entry: object) => {
  const point = entry as { count: number; mustSee: boolean };
  const base = point.mustSee ? 0.55 : 0.32;
  return base + Math.min(0.35, Math.log2(point.count + 1) * 0.08);
};
const capOf = (mark: "event" | "must" | undefined) =>
  mark === "must" ? rgba(PALETTE.seal, 0.72) : mark === "event" ? rgba(PALETTE.brass, 0.62) : rgba("#d6cec0", 0.38);
const PIN_LIMIT = 10;

type IdleWindow = Window & {
  requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

export function GlobeView({ marked, points, onCountry, onPoint }: GlobeViewProps) {
  const box = useRef<HTMLDivElement>(null);
  const globeRef = useRef<GlobeMethods | undefined>(undefined);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hasBox, setHasBox] = useState(false);
  const [hover, setHover] = useState("Drag to turn the sphere");
  const [lost, setLost] = useState(false);
  // Item 105: the chunk loads when the loop is idle, not when the component
  // mounts, so it never races the first `/api/events` on a cold load.
  const [wantGlobe, setWantGlobe] = useState(false);

  const ocean = useMemo(() => {
    if (typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    canvas.width = 8;
    canvas.height = 8;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.fillStyle = PALETTE.ocean;
    context.fillRect(0, 0, 8, 8);
    return canvas.toDataURL("image/png");
  }, []);
  const shapes = useMemo(() => countryShapes(), []);
  const polygons = useMemo(() => shapes.map((shape) => shape.feature), [shapes]);
  const byFeature = useMemo(() => indexByFeature(shapes), [shapes]);
  // Item 110: one name lookup instead of a find() per marked country.
  const byIso3 = useMemo(() => new Map(shapes.filter((shape) => shape.iso3).map((shape) => [shape.iso3 as string, shape])), [shapes]);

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
  const [support, setSupport] = useState<WebglSupport>("unknown");
  const canDraw = support === "webgl2" || support === "webgl";
  // The chunk is async, so a ref to the globe does not exist on the commit that
  // flips `support`. Framing and pixel-ratio work wait for this flag.
  const [ready, setReady] = useState(false);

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

  // A refused context ("blocked") is not cached by the probe, so the panel can
  // try again without reloading the whole desk.
  const retrySupport = useCallback(() => {
    resetWebglProbe();
    const detected = probeWebgl();
    setSupport((prev) => (prev === detected ? prev : detected));
  }, []);

  // Item 105: the 1.9 MB three.js chunk was requested on hydration. Idle first.
  useEffect(() => {
    const view = window as IdleWindow;
    if (typeof view.requestIdleCallback === "function") {
      const handle = view.requestIdleCallback(() => setWantGlobe(true), { timeout: 2_500 });
      return () => view.cancelIdleCallback?.(handle);
    }
    const timer = window.setTimeout(() => setWantGlobe(true), 600);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      // Item 119: a 0x0 slot used to mount a 200x200 globe and resize it. Wait
      // for a real box; globeProxySize itself is unchanged (its test pins it).
      const real = rect.width > 0 && rect.height > 0;
      setHasBox((prev) => (prev === real ? prev : real));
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
    if (!ready || size.width === 0 || !canDraw) return;
    if (!globeRef.current) return;
    if (fitted.current === fitKey) return;
    const frame = window.requestAnimationFrame(() => {
      const methods = globeRef.current;
      if (!methods) return;
      // Spend the sentinel only once the frame has run: a frame cancelled by the
      // next resize used to mark a box fitted that never was.
      fitted.current = fitKey;
      const current = methods.pointOfView();
      // A resize keeps the frame close to true scale instead of drifting out.
      methods.pointOfView({ lat: current.lat, lng: current.lng, altitude: clampAltitude(current.altitude) }, 0);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [ready, size, canDraw, fitKey]);

  // three-render-objects sets the device pixel ratio once, when it builds the
  // renderer, and never refreshes it: a window dragged from a 1x panel to a 2x
  // one kept painting at the old ratio. A resolution query re-fires per change.
  useEffect(() => {
    if (!ready || !canDraw) return;
    const renderer = globeRef.current?.renderer();
    if (!renderer) return;
    let query: MediaQueryList | null = null;
    function apply() {
      applyPixelRatio(renderer, window.devicePixelRatio);
    }
    function onChange() {
      apply();
      watch();
    }
    function watch() {
      query?.removeEventListener("change", onChange);
      query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      query.addEventListener("change", onChange);
    }
    apply();
    watch();
    return () => query?.removeEventListener("change", onChange);
  }, [ready, canDraw]);

  const resetView = useCallback(() => {
    const methods = globeRef.current;
    if (!methods) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    methods.pointOfView(globeView(), cameraResetMs(reduced));
    const controls = methods.controls() as Controls | undefined;
    if (controls) controls.autoRotate = globeAutoRotate(reduced);
    try {
      window.sessionStorage.removeItem(CAMERA_KEY);
    } catch {
      // A blocked storage API must not break the button.
    }
  }, []);

  // Item 116: a camera the reader has moved is worth keeping for the tab.
  const persistView = useCallback(() => {
    const methods = globeRef.current;
    if (!methods) return;
    try {
      const view = methods.pointOfView();
      window.sessionStorage.setItem(CAMERA_KEY, cameraToStore(view));
    } catch {
      // Private mode, or a full quota: the desk still works without it.
    }
  }, []);

  // W04: globe.gl emits a click on the pointerup that ends a drag, so a turn
  // that stops over a country used to open that shell. Record where the press
  // started; a release beyond the tap slop is a rotation, not a click.
  const pressAt = useRef<{ x: number; y: number } | null>(null);
  const dragged = useRef(false);
  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    pressAt.current = { x: event.clientX, y: event.clientY };
    dragged.current = false;
    const controls = globeRef.current?.controls() as Controls | undefined;
    if (controls) controls.autoRotate = false;
  }, []);
  const onPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      dragged.current = !isTap(pressAt.current, { x: event.clientX, y: event.clientY });
      persistView();
    },
    [persistView],
  );
  /** True once, for the click that closes a rotation: that click opens nothing. */
  const swallowDragClick = useCallback(() => {
    if (!dragged.current) return false;
    dragged.current = false;
    return true;
  }, []);

  // Item 107: stable accessors, so the 1 Hz clock does not re-colour 177 polygons.
  const capColor = useCallback(
    (polygon: object) => {
      const iso3 = byFeature.get(polygon)?.iso3;
      return capOf(iso3 ? marked[iso3] : undefined);
    },
    [byFeature, marked],
  );
  const handleHover = useCallback(
    (polygon: object | null) => {
      const entry = polygon ? byFeature.get(polygon) : undefined;
      setHover(entry ? `${entry.name} · click to nest` : "Drag to turn the sphere");
    },
    [byFeature],
  );
  const handleCountry = useCallback(
    (polygon: object) => {
      if (swallowDragClick()) return;
      const entry = byFeature.get(polygon);
      if (!entry) return;
      onCountry(entry.iso3, entry.name);
    },
    [byFeature, onCountry, swallowDragClick],
  );
  // W04: a cluster opens its must-see member first (globe-points.stackPick's
  // policy); the render buffer only carries ids, so the flag comes from the
  // points prop. Clicking the dot and clicking its keyboard chip now agree.
  const mustById = useMemo(() => {
    const map: Record<string, boolean> = {};
    for (const point of points) map[point.id] = point.mustSee;
    return map;
  }, [points]);
  const handlePoint = useCallback(
    (entry: object) => {
      if (swallowDragClick()) return;
      const ids = (entry as { ids?: string[] }).ids ?? [(entry as { id: string }).id];
      const id = pickPinId(ids, mustById);
      if (id) onPoint(id);
    },
    [mustById, onPoint, swallowDragClick],
  );

  // Items 106/116: attach the context-loss listeners and restore the stored
  // camera on ready. globe.gl exposes its renderer only after mount.
  const detach = useRef<() => void>(() => undefined);
  // W03b: globe.gl fires onGlobeReady exactly once, and it can fire from the
  // globe layer's first update, which runs before React has attached this
  // component's imperative ref (measured with a cold load: ref=false on 4 of 5
  // runs). The body below then returned at the guard and never ran again, so
  // the sphere kept globe.gl's default framing, the stored camera was ignored,
  // the context-loss listeners were never attached and auto-rotation never
  // started. Retry on the next frames until the ref answers, then run the body
  // once; the texture path and the layer path cannot both claim it.
  const alive = useRef(true);
  const handledReady = useRef(false);
  const retryTimer = useRef(0);
  const runRef = useRef<() => void>(() => undefined);
  const onGlobeReady = useCallback(() => {
    let tries = 0;
    const run = () => {
      if (!alive.current || handledReady.current) return;
      const methods = globeRef.current;
      if (!methods || !methods.controls()) {
        if (++tries < 600) retryTimer.current = window.setTimeout(run, 16);
        return;
      }
      handledReady.current = true;
      const controls = methods.controls() as Controls | undefined;
      if (controls) {
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        controls.autoRotate = globeAutoRotate(reduced);
        controls.autoRotateSpeed = 0.35;
        controls.enableZoom = true;
        // OrbitControls bounds are camera *distances*, and globe.gl's altitude is
        // a multiple of the globe radius above the surface: distance = R * (1 +
        // altitude) (`getCoords`). globe.gl opens at altitude 2.5, i.e. 3.5R, so
        // bounding the distance at 3.2R made the controls clamp the opening view
        // to altitude 2.2 — the small first-paint globe — while "Reset view" ran
        // after that clamp and looked right. Both bounds are in altitude terms.
        const radius = methods.getGlobeRadius();
        controls.minDistance = radius * (1 + GLOBE_MIN_ALTITUDE);
        controls.maxDistance = radius * (1 + GLOBE_MAX_ALTITUDE);
      }
      // Item 116: a stored camera wins over the default framing; a malformed one
      // falls back to it. The fit effect only clamps altitude, so it stays put.
      let stored = null;
      try {
        stored = parseCamera(window.sessionStorage.getItem(CAMERA_KEY));
      } catch {
        stored = null;
      }
      // True-scale framing: the sphere fills the slot instead of floating as a
      // marble at altitude 2.45.
      methods.pointOfView(stored ?? globeView(), 0);
      setReady(true);

      const canvas = methods.renderer()?.domElement as HTMLCanvasElement | null;
      if (!canvas) return;
      // G11: preventDefault is what makes the loss recoverable. Without it the
      // browser never fires `webglcontextrestored`, so `restoreContext()` is a
      // no-op and the banner stays up forever — the sphere was lost for the
      // life of the tab. The event is cancelable only for this purpose.
      const wasLost = (event: Event) => {
        event.preventDefault();
        setLost(true);
      };
      const restored = () => setLost(false);
      canvas.addEventListener("webglcontextlost", wasLost, false);
      canvas.addEventListener("webglcontextrestored", restored, false);
      detach.current = () => {
        canvas.removeEventListener("webglcontextlost", wasLost);
        canvas.removeEventListener("webglcontextrestored", restored);
      };
    };
    runRef.current = run;
    run();
  }, []);
  useEffect(() => {
    // React's development StrictMode runs this cleanup once between the two
    // mount passes, so the flag has to be re-armed here, not only initialised.
    // The ready body is re-armed too: the first pass may already have attached
    // the context-loss listeners, and the cleanup above detached them. Without
    // this the dev build loses WebGL context recovery until a reload.
    alive.current = true;
    handledReady.current = false;
    retryTimer.current = window.setTimeout(() => runRef.current(), 16);
    return () => {
      alive.current = false;
      window.clearTimeout(retryTimer.current);
      detach.current();
    };
  }, []);

  const globeLabel = `${Object.keys(marked).length} countries highlighted, ${stacked.length} located ${stacked.length === 1 ? "place" : "places"}`;
  const pins = pinShortlist(stacked, PIN_LIMIT);
  const hiddenPins = stacked.length - pins.length;

  if (support === "none" || support === "blocked") {
    const markedRows = Object.entries(marked)
      .sort((a, b) => (a[1] === b[1] ? a[0].localeCompare(b[0]) : a[1] === "must" ? -1 : 1));
    const core = markedRows.slice(0, 24);
    // t2469: a highlighted code with no polygon on the 110m atlas (Somaliland,
    // Djibouti before the numeric fix) used to vanish from the fallback list
    // because its name resolved to the bare code; keep every mark visible.
    const rest = markedRows.slice(24).map(([iso3]) => byIso3.get(iso3)?.name ?? iso3);
    // role="group", not "img": the country buttons below are the pointer-free
    // path into the desk and role="img" hides every descendant from a reader.
    return (
      <div ref={box} className="globe-slot globe-fallback" role="group" aria-label="Country highlights without a sphere">
        <p className="globe-note">
          {support === "blocked"
            ? "The browser refused a graphics context, so the sphere cannot draw this time. The rail on the right still carries every item, and each row nests into its region, country, and record."
            : "This browser has no WebGL, so the sphere cannot draw. The rail on the right still carries every item, and each row nests into its region, country, and record."}
        </p>
        {support === "blocked" ? (
          <Button type="button" variant="outline" onClick={retrySupport}>
            Try the sphere again
          </Button>
        ) : null}
        <ul className="fallback-countries">
          {core.map(([iso3, mark]) => {
            const name = byIso3.get(iso3)?.name ?? iso3;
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
        {Object.keys(marked).length === 0 ? <p className="globe-note">{stacked.length} located items, no country mark yet.</p> : null}
      </div>
    );
  }

  return (
    <div ref={box} className="globe-slot" data-webgl={support} onPointerDown={onPointerDown} onPointerUp={onPointerUp}>
      {/* Item 111: the canvas is opaque to assistive tech. The label summarises
          it; the lists are siblings, because role="img" hides descendants. */}
      <div className="globe-inner" role="img" aria-label={globeLabel}>
      {wantGlobe && hasBox && size.width > 0 && canDraw ? (
        <GlobeBoundary>
          <Globe
            ref={globeRef}
            width={size.width}
            height={size.height}
            backgroundColor="rgba(0,0,0,0)"
            globeImageUrl={ocean}
            showAtmosphere
            atmosphereColor={PALETTE.brass}
            atmosphereAltitude={GLOBE_ATMOSPHERE_ALTITUDE}
            polygonsData={polygons}
            polygonAltitude={0.004}
            polygonCapCurvatureResolution={5}
            polygonsTransitionDuration={0}
            polygonCapColor={capColor}
            polygonSideColor={sideColor}
            polygonStrokeColor={strokeColor}
            onPolygonHover={handleHover}
            onPolygonClick={handleCountry}
            pointsData={pointData}
            pointLat="lat"
            pointLng="lng"
            pointAltitude={0.02}
            pointRadius={pointRadius}
            pointColor={pointColor}
            pointResolution={8}
            pointsMerge={false}
            pointsTransitionDuration={0}
            onPointClick={handlePoint}
            onGlobeReady={onGlobeReady}
          />
        </GlobeBoundary>
      ) : (
        <p className="globe-note">Loading the sphere…</p>
      )}
      <p className="globe-caption">{hover}</p>
      </div>
      {lost ? (
        <div className="globe-lost" role="alert">
          <p className="globe-note">
            The graphics context was lost, so the sphere stopped drawing. The rail still carries every item.
          </p>
          <Button type="button" variant="outline" onClick={() => window.location.reload()}>
            Reload the desk
          </Button>
        </div>
      ) : null}
      <div className="globe-actions">
        <button type="button" className="globe-reset" onClick={resetView} title="Return the sphere to its first framing">
          Reset view
        </button>
      </div>
      {/* Item 112: the pins were pointer-only. These chips are the same clusters. */}
      {pins.length > 0 ? (
        <div className="globe-pins" role="group" aria-label="Located places">
          {pins.map((entry) => (
            <button key={entry.x.id} type="button" data-must={entry.mustSee || undefined} onClick={() => { const id = pickPinId(entry.ids, mustById); if (id) onPoint(id); }}>
              {entry.x.label}
              {entry.count > 1 ? ` · ${entry.count}` : ""}
            </button>
          ))}
          {hiddenPins > 0 ? <span className="globe-note">{hiddenPins} more in the rail</span> : null}
        </div>
      ) : null}
      {/* Item 111: the marked countries, outside the role="img" wrapper so a
          screen reader can still reach them. */}
      <ul className="sr-only" aria-label="Highlighted countries">
        {Object.entries(marked).map(([iso3, mark]) => (
          <li key={iso3}>
            {byIso3.get(iso3)?.name ?? iso3}
            {mark === "must" ? " (must see)" : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}
