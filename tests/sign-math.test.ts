import {
  MAX_ZOOM,
  MIN_ZOOM,
  boundsIntersect,
  computePointWeight,
  computeStrokeBounds,
  distToSegmentSq,
  hitTestStrokeAt,
  screenToWorld,
  worldToScreen,
  zoomCameraAtScreenPoint,
} from "@/pages/sign/stroke-math";
import { describe, expect, it } from "vitest";

describe("Sign Board stroke-math helpers", () => {
  it("converts cleanly between screen and world coordinates", () => {
    const camera = { x: 120, y: -45, zoom: 1.8 };
    const vw = 1280;
    const vh = 720;

    const centerWorld = screenToWorld(vw / 2, vh / 2, vw, vh, camera);
    expect(centerWorld.x).toBeCloseTo(120, 6);
    expect(centerWorld.y).toBeCloseTo(-45, 6);

    const worldPt = screenToWorld(340, 510, vw, vh, camera);
    const roundTrip = worldToScreen(worldPt.x, worldPt.y, vw, vh, camera);
    expect(roundTrip.x).toBeCloseTo(340, 6);
    expect(roundTrip.y).toBeCloseTo(510, 6);
  });

  it("keeps the cursor anchor world coordinate stationary when zooming", () => {
    const initial = { x: -30, y: 80, zoom: 1.2 };
    const vw = 1280;
    const vh = 720;
    const sx = 310;
    const sy = 240;

    const anchorBefore = screenToWorld(sx, sy, vw, vh, initial);
    const zoomedIn = zoomCameraAtScreenPoint(initial, sx, sy, vw, vh, 2.75);
    const anchorAfter = screenToWorld(sx, sy, vw, vh, zoomedIn);

    expect(zoomedIn.zoom).toBeCloseTo(2.75, 6);
    expect(anchorAfter.x).toBeCloseTo(anchorBefore.x, 5);
    expect(anchorAfter.y).toBeCloseTo(anchorBefore.y, 5);

    const clampedLow = zoomCameraAtScreenPoint(initial, sx, sy, vw, vh, 0.01);
    const clampedHigh = zoomCameraAtScreenPoint(initial, sx, sy, vw, vh, 20);
    expect(clampedLow.zoom).toBe(MIN_ZOOM);
    expect(clampedHigh.zoom).toBe(MAX_ZOOM);
  });

  it("weights fountain strokes by velocity or stylus pressure while keeping fixed brushes uniform", () => {
    expect(computePointWeight(40, 10, 0.9, 1, "marker")).toBe(1);
    expect(computePointWeight(40, 10, 0.1, 1, "highlighter")).toBe(1);

    const slowWeight = computePointWeight(2, 40, 0.5, 1, "fountain");
    const fastWeight = computePointWeight(80, 16, 0.5, 1, "fountain");
    expect(slowWeight).toBeGreaterThan(fastWeight);
    expect(slowWeight).toBeGreaterThan(1);
    expect(fastWeight).toBeLessThan(0.9);

    const highPressure = computePointWeight(10, 16, 0.95, 1, "fountain");
    const lowPressure = computePointWeight(10, 16, 0.1, 1, "fountain");
    expect(highPressure).toBeGreaterThan(lowPressure);
  });

  it("computes stroke bounds and detects bounding-box intersections", () => {
    expect(computeStrokeBounds([], 6)).toEqual({ minX: 0, minY: 0, maxX: 0, maxY: 0 });

    const a = computeStrokeBounds([0, 0, 1, 100, 50, 1], 6);
    const b = computeStrokeBounds([90, 40, 1, 160, 120, 1], 6);
    const c = computeStrokeBounds([500, 500, 1, 600, 600, 1], 6);

    expect(boundsIntersect(a, b)).toBe(true);
    expect(boundsIntersect(a, c)).toBe(false);
  });

  it("hit-tests segments and single-point strokes accurately for the whole-stroke eraser", () => {
    const polyline = {
      id: "s_polyline_01",
      brush: "fountain" as const,
      color: "ink",
      size: 6,
      points: [0, 0, 1, 100, 0, 1, 100, 80, 1],
      created_at: 1700000000000,
    };
    const polyBounds = computeStrokeBounds(polyline.points, polyline.size);

    expect(distToSegmentSq(50, 3, 0, 0, 100, 0)).toBeCloseTo(9, 6);
    expect(hitTestStrokeAt(polyline, polyBounds, 50, 4, 6)).toBe(true);
    expect(hitTestStrokeAt(polyline, polyBounds, 97, 45, 6)).toBe(true);
    expect(hitTestStrokeAt(polyline, polyBounds, 50, 30, 6)).toBe(false);

    const dotStroke = {
      id: "s_dot_01",
      brush: "marker" as const,
      color: "#d97757",
      size: 6,
      points: [20, 30, 1],
      created_at: 1700000001000,
    };
    const dotBounds = computeStrokeBounds(dotStroke.points, dotStroke.size);
    expect(hitTestStrokeAt(dotStroke, dotBounds, 24, 33, 6)).toBe(true);
    expect(hitTestStrokeAt(dotStroke, dotBounds, 40, 30, 6)).toBe(false);

    const wideHighlighter = {
      ...dotStroke,
      id: "s_hi_01",
      brush: "highlighter" as const,
      size: 20,
    };
    const hiBounds = computeStrokeBounds(wideHighlighter.points, wideHighlighter.size);
    expect(hitTestStrokeAt(wideHighlighter, hiBounds, 38, 30, 2)).toBe(true);
  });
});
