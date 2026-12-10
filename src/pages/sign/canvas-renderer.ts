/**
 * 无限画布签名展板 2D 高清渲染器与小地图渲染器
 * - 高分屏 DPR 自适应绘制
 * - 无限点阵 / 方格 / 纯纸底随主题自适应明暗与原点标尺
 * - 三种笔刷（锋芒钢笔 / 圆头马克笔 / 半透明荧光笔）
 * - 视口包围盒裁剪 + 橡皮擦高亮环 + 雷达小地图 + 视野 PNG 导出
 */

import type { SignStroke } from "@shared/types";
import {
  type CameraState,
  type StrokeBounds,
  boundsIntersect,
  computeStrokeBounds,
  hitTestStrokeAt,
  screenToWorld,
} from "./stroke-math";

export type SignPaperStyle = "dots" | "grid" | "blank";

export interface CachedStroke {
  stroke: SignStroke;
  bounds: StrokeBounds;
}

export interface EraserHoverState {
  wx: number;
  wy: number;
  radiusWorld: number;
  hitId: string | null;
}

export class SignCanvasRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly minimapCanvas: HTMLCanvasElement | null;
  private readonly minimapCtx: CanvasRenderingContext2D | null;

  readonly strokes = new Map<string, CachedStroke>();
  private orderedStrokes: CachedStroke[] = [];
  private activeStroke: CachedStroke | null = null;
  private eraserHover: EraserHoverState | null = null;

  private paperStyle: SignPaperStyle = "dots";
  private cssWidth = 800;
  private cssHeight = 520;
  private dpr = 1;
  private dirty = true;
  private rafId: number | null = null;

  private camera: CameraState = { x: 0, y: 0, zoom: 1 };

  constructor(canvas: HTMLCanvasElement, minimapCanvas: HTMLCanvasElement | null) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("无法创建 2D Canvas 上下文");
    }
    this.ctx = ctx;
    this.minimapCanvas = minimapCanvas;
    this.minimapCtx = minimapCanvas ? minimapCanvas.getContext("2d") : null;
  }

  getSize(): { width: number; height: number } {
    return { width: this.cssWidth, height: this.cssHeight };
  }

  getCamera(): CameraState {
    return { ...this.camera };
  }

  setCamera(cam: CameraState): void {
    this.camera = { ...cam };
    this.requestRedraw();
  }

  setPaperStyle(style: SignPaperStyle): void {
    this.paperStyle = style;
    this.requestRedraw();
  }

  getPaperStyle(): SignPaperStyle {
    return this.paperStyle;
  }

  setEraserHover(hover: EraserHoverState | null): void {
    this.eraserHover = hover;
    this.requestRedraw();
  }

  setActiveStroke(stroke: SignStroke | null): void {
    if (!stroke) {
      this.activeStroke = null;
    } else {
      this.activeStroke = {
        stroke,
        bounds: computeStrokeBounds(stroke.points, stroke.size),
      };
    }
    this.requestRedraw();
  }

  replaceAllStrokes(list: readonly SignStroke[]): void {
    this.strokes.clear();
    for (const s of list) {
      this.strokes.set(s.id, {
        stroke: s,
        bounds: computeStrokeBounds(s.points, s.size),
      });
    }
    this.rebuildOrder();
    this.requestRedraw();
  }

  upsertStrokes(list: readonly SignStroke[]): void {
    let changed = false;
    for (const s of list) {
      this.strokes.set(s.id, {
        stroke: s,
        bounds: computeStrokeBounds(s.points, s.size),
      });
      changed = true;
    }
    if (changed) {
      this.rebuildOrder();
      this.requestRedraw();
    }
  }

  deleteStrokesByIds(ids: readonly string[]): number {
    let removed = 0;
    for (const id of ids) {
      if (this.strokes.delete(id)) {
        removed += 1;
      }
    }
    if (removed > 0) {
      this.rebuildOrder();
      this.requestRedraw();
    }
    return removed;
  }

  getStroke(id: string): SignStroke | undefined {
    return this.strokes.get(id)?.stroke;
  }

  getAllStrokes(): SignStroke[] {
    return this.orderedStrokes.map((item) => item.stroke);
  }

  /** 从最上层（最新）笔迹开始反向检测被橡皮擦命中的整笔 ID */
  findTopStrokeAt(wx: number, wy: number, radiusWorld: number): SignStroke | null {
    for (let i = this.orderedStrokes.length - 1; i >= 0; i--) {
      const item = this.orderedStrokes[i];
      if (!item) continue;
      if (hitTestStrokeAt(item.stroke, item.bounds, wx, wy, radiusWorld)) {
        return item.stroke;
      }
    }
    return null;
  }

  /** 计算全画布所有笔迹总包围盒（用于「全览墨迹」） */
  getWorldInkBounds(): StrokeBounds | null {
    if (this.orderedStrokes.length === 0) return null;
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const item of this.orderedStrokes) {
      if (item.bounds.minX < minX) minX = item.bounds.minX;
      if (item.bounds.minY < minY) minY = item.bounds.minY;
      if (item.bounds.maxX > maxX) maxX = item.bounds.maxX;
      if (item.bounds.maxY > maxY) maxY = item.bounds.maxY;
    }
    return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
  }

  /** 将屏幕小地图坐标映射到世界坐标，供点击/拖拽小地图快速跳转 */
  minimapPointToWorld(mx: number, my: number): { x: number; y: number } {
    const box = this.getMinimapWorldRect();
    const mw = this.minimapCanvas?.clientWidth || 168;
    const mh = this.minimapCanvas?.clientHeight || 112;
    const nx = Math.max(0, Math.min(1, mx / mw));
    const ny = Math.max(0, Math.min(1, my / mh));
    return {
      x: box.minX + nx * (box.maxX - box.minX),
      y: box.minY + ny * (box.maxY - box.minY),
    };
  }

  resize(width: number, height: number): void {
    this.cssWidth = Math.max(1, Math.floor(width));
    this.cssHeight = Math.max(1, Math.floor(height));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.cssWidth * this.dpr);
    this.canvas.height = Math.round(this.cssHeight * this.dpr);
    this.requestRedraw();
  }

  requestRedraw(): void {
    this.dirty = true;
    if (this.rafId === null) {
      this.rafId = window.requestAnimationFrame(() => {
        this.rafId = null;
        if (this.dirty) {
          this.dirty = false;
          this.drawNow();
        }
      });
    }
  }

  /** 将当前画布视野导出为高清 PNG Blob URL 并触发下载 */
  exportViewportPng(filename: string): void {
    const out = document.createElement("canvas");
    out.width = this.canvas.width;
    out.height = this.canvas.height;
    const octx = out.getContext("2d");
    if (!octx) return;
    this.renderSceneToContext(octx, this.cssWidth, this.cssHeight, this.dpr, false);
    const dataUrl = out.toDataURL("image/png");
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = filename;
    link.click();
  }

  dispose(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private rebuildOrder(): void {
    this.orderedStrokes = Array.from(this.strokes.values()).sort((a, b) => {
      if (a.stroke.created_at !== b.stroke.created_at) {
        return a.stroke.created_at - b.stroke.created_at;
      }
      return a.stroke.id < b.stroke.id ? -1 : a.stroke.id > b.stroke.id ? 1 : 0;
    });
  }

  private isDarkTheme(): boolean {
    return document.documentElement.dataset.theme === "dark";
  }

  private resolveColor(raw: string, dark: boolean): string {
    if (raw === "ink") {
      return dark ? "#eceae3" : "#191817";
    }
    return raw;
  }

  private drawNow(): void {
    this.renderSceneToContext(this.ctx, this.cssWidth, this.cssHeight, this.dpr, true);
    this.renderMinimap();
  }

  private renderSceneToContext(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    dpr: number,
    includeHudHints: boolean,
  ): void {
    const dark = this.isDarkTheme();
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. 纸张底色
    ctx.fillStyle = dark ? "#242321" : "#faf9f5";
    ctx.fillRect(0, 0, width, height);

    // 计算当前视野世界坐标边界
    const topLeft = screenToWorld(0, 0, width, height, this.camera);
    const bottomRight = screenToWorld(width, height, width, height, this.camera);
    const viewBounds: StrokeBounds = {
      minX: topLeft.x,
      minY: topLeft.y,
      maxX: bottomRight.x,
      maxY: bottomRight.y,
    };

    // 进入世界坐标系
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(this.camera.zoom, this.camera.zoom);
    ctx.translate(-this.camera.x, -this.camera.y);

    // 2. 无限平铺纸纹（点阵 / 方格）与世界原点微标
    this.drawInfinitePaperPattern(ctx, viewBounds, dark);

    // 3. 视口剔除并绘制笔迹
    const highlightId = includeHudHints ? (this.eraserHover?.hitId ?? null) : null;
    for (const item of this.orderedStrokes) {
      if (!boundsIntersect(viewBounds, item.bounds)) continue;
      this.drawStroke(ctx, item.stroke, dark, item.stroke.id === highlightId);
    }

    // 4. 绘制正在落笔中的当前笔迹
    if (this.activeStroke) {
      this.drawStroke(ctx, this.activeStroke.stroke, dark, false);
    }

    // 5. 橡皮擦光标圆环
    if (includeHudHints && this.eraserHover) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(
        this.eraserHover.wx,
        this.eraserHover.wy,
        this.eraserHover.radiusWorld,
        0,
        Math.PI * 2,
      );
      ctx.strokeStyle = this.eraserHover.hitId
        ? "#d97757"
        : dark
          ? "rgba(236, 234, 227, 0.55)"
          : "rgba(25, 24, 23, 0.5)";
      ctx.lineWidth = 1.5 / this.camera.zoom;
      ctx.fillStyle = this.eraserHover.hitId
        ? "rgba(217, 119, 87, 0.14)"
        : "rgba(128, 128, 128, 0.08)";
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
    ctx.restore();
  }

  private drawInfinitePaperPattern(
    ctx: CanvasRenderingContext2D,
    view: StrokeBounds,
    dark: boolean,
  ): void {
    // 根据缩放动态选合适步长，避免缩小后过密卡顿
    const step = this.camera.zoom < 0.38 ? 160 : this.camera.zoom < 0.8 ? 80 : 40;
    const startX = Math.floor(view.minX / step) * step;
    const endX = Math.ceil(view.maxX / step) * step;
    const startY = Math.floor(view.minY / step) * step;
    const endY = Math.ceil(view.maxY / step) * step;

    if (this.paperStyle === "dots") {
      ctx.fillStyle = dark ? "rgba(244, 242, 236, 0.16)" : "rgba(25, 24, 23, 0.15)";
      const r = 1.25 / this.camera.zoom;
      for (let x = startX; x <= endX; x += step) {
        for (let y = startY; y <= endY; y += step) {
          ctx.fillRect(x - r, y - r, r * 2, r * 2);
        }
      }
    } else if (this.paperStyle === "grid") {
      ctx.strokeStyle = dark ? "rgba(244, 242, 236, 0.075)" : "rgba(25, 24, 23, 0.07)";
      ctx.lineWidth = 1 / this.camera.zoom;
      ctx.beginPath();
      for (let x = startX; x <= endX; x += step) {
        ctx.moveTo(x, view.minY);
        ctx.lineTo(x, view.maxY);
      }
      for (let y = startY; y <= endY; y += step) {
        ctx.moveTo(view.minX, y);
        ctx.lineTo(view.maxX, y);
      }
      ctx.stroke();
    }

    // 若 (0, 0) 在视野附近，画一处克制优雅的世界原点锚点
    if (view.minX <= 60 && view.maxX >= -60 && view.minY <= 60 && view.maxY >= -60) {
      const arm = 12 / this.camera.zoom;
      ctx.save();
      ctx.strokeStyle = dark ? "rgba(224, 134, 103, 0.45)" : "rgba(217, 119, 87, 0.48)";
      ctx.lineWidth = 1.5 / this.camera.zoom;
      ctx.beginPath();
      ctx.moveTo(-arm, 0);
      ctx.lineTo(arm, 0);
      ctx.moveTo(0, -arm);
      ctx.lineTo(0, arm);
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawStroke(
    ctx: CanvasRenderingContext2D,
    stroke: SignStroke,
    dark: boolean,
    eraserPreview: boolean,
  ): void {
    const pts = stroke.points;
    if (pts.length < 3) return;

    const color = this.resolveColor(stroke.color, dark);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    let baseAlpha = 1;
    if (stroke.brush === "highlighter") {
      baseAlpha = 0.36;
    }
    if (eraserPreview) {
      baseAlpha *= 0.28;
    }
    ctx.globalAlpha = baseAlpha;

    // 单点墨迹（点击点一下）
    if (pts.length === 3) {
      const x = pts[0] ?? 0;
      const y = pts[1] ?? 0;
      const w = pts[2] ?? 1;
      const radius =
        stroke.brush === "highlighter"
          ? stroke.size * 0.9
          : Math.max(0.8, (stroke.size * (stroke.brush === "fountain" ? w : 1)) / 2);
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    if (stroke.brush === "fountain") {
      // 锋芒钢笔：按每段插值宽度绘制流畅变宽墨迹
      for (let i = 0; i <= pts.length - 6; i += 3) {
        const x0 = pts[i] ?? 0;
        const y0 = pts[i + 1] ?? 0;
        const w0 = pts[i + 2] ?? 1;
        const x1 = pts[i + 3] ?? x0;
        const y1 = pts[i + 4] ?? y0;
        const w1 = pts[i + 5] ?? w0;

        // 对单段拆 2 个子段让粗细过渡更均匀自然
        const midX = (x0 + x1) * 0.5;
        const midY = (y0 + y1) * 0.5;
        const midW = (w0 + w1) * 0.5;

        ctx.beginPath();
        ctx.lineWidth = Math.max(0.8, stroke.size * ((w0 + midW) * 0.5));
        ctx.moveTo(x0, y0);
        ctx.lineTo(midX, midY);
        ctx.stroke();

        ctx.beginPath();
        ctx.lineWidth = Math.max(0.8, stroke.size * ((midW + w1) * 0.5));
        ctx.moveTo(midX, midY);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    // 马克笔 / 荧光笔：使用中点二次贝塞尔曲线平滑走笔
    ctx.lineWidth = stroke.brush === "highlighter" ? stroke.size * 1.85 : stroke.size;
    ctx.beginPath();
    const firstX = pts[0] ?? 0;
    const firstY = pts[1] ?? 0;
    ctx.moveTo(firstX, firstY);

    if (pts.length === 6) {
      ctx.lineTo(pts[3] ?? firstX, pts[4] ?? firstY);
    } else {
      for (let i = 3; i <= pts.length - 6; i += 3) {
        const cx = pts[i] ?? 0;
        const cy = pts[i + 1] ?? 0;
        const nx = pts[i + 3] ?? cx;
        const ny = pts[i + 4] ?? cy;
        ctx.quadraticCurveTo(cx, cy, (cx + nx) * 0.5, (cy + ny) * 0.5);
      }
      const lastX = pts[pts.length - 3] ?? firstX;
      const lastY = pts[pts.length - 2] ?? firstY;
      ctx.lineTo(lastX, lastY);
    }
    ctx.stroke();
    ctx.restore();
  }

  private getMinimapWorldRect(): StrokeBounds {
    const viewTL = screenToWorld(0, 0, this.cssWidth, this.cssHeight, this.camera);
    const viewBR = screenToWorld(
      this.cssWidth,
      this.cssHeight,
      this.cssWidth,
      this.cssHeight,
      this.camera,
    );
    let minX = Math.min(-1400, viewTL.x - 300);
    let maxX = Math.max(1400, viewBR.x + 300);
    let minY = Math.min(-950, viewTL.y - 300);
    let maxY = Math.max(950, viewBR.y + 300);

    for (const item of this.orderedStrokes) {
      if (item.bounds.minX < minX) minX = item.bounds.minX - 180;
      if (item.bounds.maxX > maxX) maxX = item.bounds.maxX + 180;
      if (item.bounds.minY < minY) minY = item.bounds.minY - 180;
      if (item.bounds.maxY > maxY) maxY = item.bounds.maxY + 180;
    }

    // 保持约 3:2 比例避免小地图变形
    const mw = this.minimapCanvas?.clientWidth || 168;
    const mh = this.minimapCanvas?.clientHeight || 112;
    const targetAspect = mw / mh;
    const curW = maxX - minX;
    const curH = maxY - minY;
    if (curW / curH < targetAspect) {
      const nextW = curH * targetAspect;
      const cx = (minX + maxX) * 0.5;
      minX = cx - nextW * 0.5;
      maxX = cx + nextW * 0.5;
    } else {
      const nextH = curW / targetAspect;
      const cy = (minY + maxY) * 0.5;
      minY = cy - nextH * 0.5;
      maxY = cy + nextH * 0.5;
    }
    return { minX, minY, maxX, maxY };
  }

  private renderMinimap(): void {
    const canvas = this.minimapCanvas;
    const ctx = this.minimapCtx;
    if (!canvas || !ctx) return;

    const w = canvas.clientWidth || 168;
    const h = canvas.clientHeight || 112;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    const dark = this.isDarkTheme();
    const box = this.getMinimapWorldRect();
    const scaleX = w / (box.maxX - box.minX);
    const scaleY = h / (box.maxY - box.minY);

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = dark ? "rgba(28, 27, 25, 0.9)" : "rgba(250, 249, 245, 0.92)";
    ctx.fillRect(0, 0, w, h);

    // 原点十字
    const ox = (0 - box.minX) * scaleX;
    const oy = (0 - box.minY) * scaleY;
    ctx.strokeStyle = dark ? "rgba(244, 242, 236, 0.16)" : "rgba(25, 24, 23, 0.15)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(ox - 5, oy);
    ctx.lineTo(ox + 5, oy);
    ctx.moveTo(ox, oy - 5);
    ctx.lineTo(ox, oy + 5);
    ctx.stroke();

    // 绘制所有笔迹的简化轨迹
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const item of this.orderedStrokes) {
      const pts = item.stroke.points;
      if (pts.length < 3) continue;
      ctx.strokeStyle = this.resolveColor(item.stroke.color, dark);
      ctx.lineWidth = Math.max(1, item.stroke.size * scaleX);
      ctx.globalAlpha = item.stroke.brush === "highlighter" ? 0.38 : 0.9;
      ctx.beginPath();
      ctx.moveTo(((pts[0] ?? 0) - box.minX) * scaleX, ((pts[1] ?? 0) - box.minY) * scaleY);
      if (pts.length === 3) {
        ctx.lineTo(((pts[0] ?? 0) - box.minX) * scaleX + 0.5, ((pts[1] ?? 0) - box.minY) * scaleY);
      } else {
        const stride = pts.length > 90 ? 6 : 3;
        for (let i = 3; i < pts.length; i += stride) {
          ctx.lineTo(((pts[i] ?? 0) - box.minX) * scaleX, ((pts[i + 1] ?? 0) - box.minY) * scaleY);
        }
        ctx.lineTo(
          ((pts[pts.length - 3] ?? 0) - box.minX) * scaleX,
          ((pts[pts.length - 2] ?? 0) - box.minY) * scaleY,
        );
      }
      ctx.stroke();
    }

    // 当前视野红框
    ctx.globalAlpha = 1;
    const viewTL = screenToWorld(0, 0, this.cssWidth, this.cssHeight, this.camera);
    const viewBR = screenToWorld(
      this.cssWidth,
      this.cssHeight,
      this.cssWidth,
      this.cssHeight,
      this.camera,
    );
    const vx = (viewTL.x - box.minX) * scaleX;
    const vy = (viewTL.y - box.minY) * scaleY;
    const vw = (viewBR.x - viewTL.x) * scaleX;
    const vh = (viewBR.y - viewTL.y) * scaleY;
    ctx.strokeStyle = dark ? "#e08667" : "#d97757";
    ctx.fillStyle = "rgba(217, 119, 87, 0.12)";
    ctx.lineWidth = 1.4;
    ctx.fillRect(vx, vy, vw, vh);
    ctx.strokeRect(vx, vy, vw, vh);
    ctx.restore();
  }
}
