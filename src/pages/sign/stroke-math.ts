/**
 * 无限画布数学与笔锋几何纯函数模块（零 DOM 依赖）
 * - 世界坐标 ↔ 屏幕坐标转换与以指针为中心的平滑缩放
 * - 速度 + 压感动态笔锋权重计算
 * - 包围盒视锥裁剪与线段级精准橡皮擦碰撞检测
 */

import type { SignBrushType, SignStroke } from "@shared/types";

export const MIN_ZOOM = 0.15;
export const MAX_ZOOM = 4.0;
export const MAX_COORD = 100000;
export const MAX_STROKE_POINTS = 600;
export const MAX_STROKE_SPAN = 4000;

export interface CameraState {
  x: number;
  y: number;
  zoom: number;
}

export interface WorldPoint {
  x: number;
  y: number;
}

export interface StrokeBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function clampCoord(val: number): number {
  return Math.max(-MAX_COORD, Math.min(MAX_COORD, val));
}

export function clampZoom(zoom: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

export function screenToWorld(
  sx: number,
  sy: number,
  viewportWidth: number,
  viewportHeight: number,
  camera: CameraState,
): WorldPoint {
  return {
    x: camera.x + (sx - viewportWidth / 2) / camera.zoom,
    y: camera.y + (sy - viewportHeight / 2) / camera.zoom,
  };
}

export function worldToScreen(
  wx: number,
  wy: number,
  viewportWidth: number,
  viewportHeight: number,
  camera: CameraState,
): WorldPoint {
  return {
    x: (wx - camera.x) * camera.zoom + viewportWidth / 2,
    y: (wy - camera.y) * camera.zoom + viewportHeight / 2,
  };
}

/** 保持屏幕指针 (sx, sy) 下方的世界坐标点不动完成缩放 */
export function zoomCameraAtScreenPoint(
  camera: CameraState,
  sx: number,
  sy: number,
  viewportWidth: number,
  viewportHeight: number,
  nextZoomRaw: number,
): CameraState {
  const nextZoom = clampZoom(nextZoomRaw);
  const anchor = screenToWorld(sx, sy, viewportWidth, viewportHeight, camera);
  const nextX = clampCoord(anchor.x - (sx - viewportWidth / 2) / nextZoom);
  const nextY = clampCoord(anchor.y - (sy - viewportHeight / 2) / nextZoom);
  return { x: nextX, y: nextY, zoom: nextZoom };
}

/** 计算当前笔触采样点权重（支持速度出锋 + 手写笔压感） */
export function computePointWeight(
  distWorld: number,
  dtMs: number,
  pressure: number,
  prevWeight: number,
  brush: SignBrushType,
): number {
  if (brush !== "fountain") {
    return 1;
  }

  let target: number;
  if (Number.isFinite(pressure) && pressure > 0 && Math.abs(pressure - 0.5) > 0.02) {
    target = 0.35 + Math.min(1, pressure) * 1.15;
  } else {
    const velocity = dtMs > 0 ? distWorld / dtMs : 0; // world px / ms
    target = Math.max(0.32, Math.min(1.42, 1.38 - velocity * 0.48));
  }

  const smoothed = prevWeight * 0.62 + target * 0.38;
  return Math.round(Math.max(0.25, Math.min(1.8, smoothed)) * 100) / 100;
}

export function computeStrokeBounds(points: readonly number[], size: number): StrokeBounds {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < points.length; i += 3) {
    const x = points[i] ?? 0;
    const y = points[i + 1] ?? 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }

  const pad = Math.max(4, size * 1.35);
  return {
    minX: minX - pad,
    minY: minY - pad,
    maxX: maxX + pad,
    maxY: maxY + pad,
  };
}

export function boundsIntersect(a: StrokeBounds, b: StrokeBounds): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

export function distToSegmentSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-8) {
    const ux = px - ax;
    const uy = py - ay;
    return ux * ux + uy * uy;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const rx = px - projX;
  const ry = py - projY;
  return rx * rx + ry * ry;
}

/** 检测世界坐标 (wx, wy) 是否命中给定笔迹（用于整笔橡皮擦与悬浮高亮） */
export function hitTestStrokeAt(
  stroke: SignStroke,
  bounds: StrokeBounds,
  wx: number,
  wy: number,
  radiusWorld: number,
): boolean {
  if (
    wx < bounds.minX - radiusWorld ||
    wx > bounds.maxX + radiusWorld ||
    wy < bounds.minY - radiusWorld ||
    wy > bounds.maxY + radiusWorld
  ) {
    return false;
  }

  const pts = stroke.points;
  if (pts.length < 3) return false;

  const hitRadius =
    radiusWorld + (stroke.brush === "highlighter" ? stroke.size * 0.85 : stroke.size * 0.5);
  const hitRadiusSq = hitRadius * hitRadius;

  if (pts.length === 3) {
    const dx = wx - (pts[0] ?? 0);
    const dy = wy - (pts[1] ?? 0);
    return dx * dx + dy * dy <= hitRadiusSq;
  }

  for (let i = 0; i <= pts.length - 6; i += 3) {
    const ax = pts[i] ?? 0;
    const ay = pts[i + 1] ?? 0;
    const bx = pts[i + 3] ?? ax;
    const by = pts[i + 4] ?? ay;
    if (distToSegmentSq(wx, wy, ax, ay, bx, by) <= hitRadiusSq) {
      return true;
    }
  }

  return false;
}
