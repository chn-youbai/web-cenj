/**
 * 在线无限画布签名展板页面入口（/sign.html）
 * - 唯一一张全站共享公共无限矢量画布
 * - 锋芒钢笔 / 马克笔 / 荧光笔 + 开放整笔橡皮擦 + 撤销/重做
 * - 滚轮定点缩放 / 空格+中右键平移 / 双指捏合漫游 + 雷达小地图
 * - Cloudflare D1 增量同步与管理员只读锁定 / 清屏兜底
 */

import "@/core/fonts";
import { postJson } from "@/core/api";
import { byId, optById } from "@/core/dom";
import { initAppShell } from "@/core/shell";
import { showToast } from "@/core/toast";
import type { SignBoardSummary, SignBrushType, SignStroke } from "@shared/types";
import { SignCanvasRenderer, type SignPaperStyle } from "./canvas-renderer";
import {
  MAX_STROKE_POINTS,
  MAX_STROKE_SPAN,
  clampCoord,
  clampZoom,
  computePointWeight,
  screenToWorld,
  zoomCameraAtScreenPoint,
} from "./stroke-math";
import { SignCloudSync, type SignSyncStatus } from "./sync";

initAppShell({ activePage: "sign" });

type ToolMode = "pen" | "pan" | "eraser";
type UndoAction = { kind: "add"; strokes: SignStroke[] } | { kind: "erase"; strokes: SignStroke[] };

const PAPER_STORAGE_KEY = "cenj_sign_paper_v1";

const viewport = byId<HTMLElement>("signViewport");
const canvas = byId<HTMLCanvasElement>("signCanvas");
const minimapCanvas = byId<HTMLCanvasElement>("signMinimap");
const minimapCard = byId<HTMLElement>("signMinimapCard");

const syncPill = byId<HTMLElement>("signSyncPill");
const syncText = byId<HTMLElement>("signSyncText");
const countChip = byId<HTMLElement>("signCountChip");
const coordChip = byId<HTMLElement>("signCoordChip");
const readonlyBanner = byId<HTMLElement>("signReadonlyBanner");

const settingsModal = byId<HTMLElement>("signSettingsModal");
const settingsBoardMeta = byId<HTMLElement>("settingsBoardMeta");
const btnSignUndo = byId<HTMLButtonElement>("btnSignUndo");
const btnSignRedo = byId<HTMLButtonElement>("btnSignRedo");
const btnHudExitFs = byId<HTMLButtonElement>("btnHudExitFs");
const btnSignFullscreen = byId<HTMLButtonElement>("btnSignFullscreen");

const inputBrushSize = byId<HTMLInputElement>("inputBrushSize");
const brushSizeVal = byId<HTMLElement>("brushSizeVal");
const customColorInput = byId<HTMLInputElement>("inputCustomColor");
const customColorPickerLabel = customColorInput.closest<HTMLElement>(".sign-color-picker");

const renderer = new SignCanvasRenderer(canvas, minimapCanvas);

// 初始化纸底样式
const savedPaper = window.localStorage.getItem(PAPER_STORAGE_KEY);
if (savedPaper === "dots" || savedPaper === "grid" || savedPaper === "blank") {
  renderer.setPaperStyle(savedPaper);
}

// 从 URL 读取视角参数 ?x=&y=&z=
const urlParams = new URLSearchParams(window.location.search);
const initX = Number(urlParams.get("x") ?? Number.NaN);
const initY = Number(urlParams.get("y") ?? Number.NaN);
const initZ = Number(urlParams.get("z") ?? Number.NaN);
if (Number.isFinite(initX) || Number.isFinite(initY) || Number.isFinite(initZ)) {
  renderer.setCamera({
    x: Number.isFinite(initX) ? clampCoord(initX) : 0,
    y: Number.isFinite(initY) ? clampCoord(initY) : 0,
    zoom: Number.isFinite(initZ) ? clampZoom(initZ) : 1,
  });
}

let toolMode: ToolMode = "pen";
let brushType: SignBrushType = "fountain";
let inkColor = "ink";
let brushSize = 5;

const undoStack: UndoAction[] = [];
const redoStack: UndoAction[] = [];

function createStrokeId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, "0");
  }
  return `s_${Date.now().toString(36)}_${hex}`;
}

function updateSyncBadge(status: SignSyncStatus, detail?: string): void {
  syncPill.dataset.state = status;
  syncText.textContent = detail || status;
}

function updateBoardCounters(board?: SignBoardSummary | null): void {
  const activeCount = renderer.strokes.size;
  countChip.textContent = `${activeCount} 笔墨迹`;
  const locked = Boolean(board?.is_locked);
  readonlyBanner.hidden = !(locked && !cloudSync.getIsAdmin());
  settingsBoardMeta.textContent = `公共无限画布 · 当前 ${activeCount} 笔墨迹${locked ? " · 已锁定只读展览" : ""}`;
  const lockBtn = optById<HTMLButtonElement>("btnAdminToggleLock");
  if (lockBtn) {
    lockBtn.textContent = locked ? "解除只读锁定" : "锁定为只读展览";
  }
}

function updateCameraChip(): void {
  const cam = renderer.getCamera();
  coordChip.textContent = `XY ${Math.round(cam.x)}, ${Math.round(cam.y)} · ${Math.round(cam.zoom * 100)}%`;
}

function refreshUndoRedoButtons(): void {
  btnSignUndo.disabled = undoStack.length === 0;
  btnSignRedo.disabled = redoStack.length === 0;
}

function refreshAdminUi(isAdmin: boolean): void {
  const unlockBox = optById("adminUnlockBox");
  const controlsBox = optById("adminControlsBox");
  if (unlockBox) unlockBox.hidden = isAdmin;
  if (controlsBox) controlsBox.hidden = !isAdmin;
}

const cloudSync = new SignCloudSync({
  onStatusChange(status, detail) {
    updateSyncBadge(status, detail);
  },
  onFullLoad(board, strokes, isAdmin) {
    undoStack.length = 0;
    redoStack.length = 0;
    refreshUndoRedoButtons();
    renderer.replaceAllStrokes(strokes);
    refreshAdminUi(isAdmin);
    updateBoardCounters(board);
  },
  onRemoteDelta(board, strokes, deletedIds, isAdmin) {
    if (strokes.length > 0) {
      renderer.upsertStrokes(strokes);
    }
    if (deletedIds.length > 0) {
      renderer.deleteStrokesByIds(deletedIds);
    }
    refreshAdminUi(isAdmin);
    updateBoardCounters(board);
  },
  onWriteRejected(message) {
    showToast(message);
    void cloudSync.loadBoard();
  },
});

function setToolMode(next: ToolMode): void {
  toolMode = next;
  viewport.dataset.tool = next;
  if (next !== "eraser") {
    renderer.setEraserHover(null);
  }
  for (const btn of document.querySelectorAll<HTMLElement>("[data-tool]")) {
    btn.classList.toggle("active", btn.dataset.tool === next);
  }
}

function setBrushType(next: SignBrushType): void {
  brushType = next;
  for (const btn of document.querySelectorAll<HTMLElement>("[data-brush]")) {
    btn.classList.toggle("active", btn.dataset.brush === next);
  }
  if (toolMode !== "pen") {
    setToolMode("pen");
  }
}

function setInkColor(color: string, isCustom = false): void {
  inkColor = color;
  for (const btn of document.querySelectorAll<HTMLElement>("[data-color]")) {
    btn.classList.toggle("active", !isCustom && btn.dataset.color === color);
  }
  customColorPickerLabel?.classList.toggle("active", isCustom);
  if (toolMode !== "pen") {
    setToolMode("pen");
  }
}

function setPaperStyle(style: SignPaperStyle): void {
  renderer.setPaperStyle(style);
  window.localStorage.setItem(PAPER_STORAGE_KEY, style);
  for (const btn of document.querySelectorAll<HTMLElement>("[data-paper]")) {
    btn.classList.toggle("active", btn.dataset.paper === style);
  }
}

setPaperStyle(renderer.getPaperStyle());

function pushUndoAction(action: UndoAction): void {
  undoStack.push(action);
  if (undoStack.length > 80) {
    undoStack.shift();
  }
  redoStack.length = 0;
  refreshUndoRedoButtons();
}

function performUndo(): void {
  const action = undoStack.pop();
  if (!action) return;
  if (cloudSync.isReadOnlyForCurrentUser()) {
    undoStack.push(action);
    showToast("当前画布已锁定为只读展览模式");
    return;
  }

  if (action.kind === "add") {
    const ids = action.strokes.map((s) => s.id);
    renderer.deleteStrokesByIds(ids);
    for (const id of ids) {
      cloudSync.queueOp({ type: "delete", id }, () => renderer.getAllStrokes());
    }
  } else {
    renderer.upsertStrokes(action.strokes);
    for (const stroke of action.strokes) {
      cloudSync.queueOp({ type: "put", stroke }, () => renderer.getAllStrokes());
    }
  }

  redoStack.push(action);
  updateBoardCounters(cloudSync.getBoard());
  refreshUndoRedoButtons();
}

function performRedo(): void {
  const action = redoStack.pop();
  if (!action) return;
  if (cloudSync.isReadOnlyForCurrentUser()) {
    redoStack.push(action);
    showToast("当前画布已锁定为只读展览模式");
    return;
  }

  if (action.kind === "add") {
    renderer.upsertStrokes(action.strokes);
    for (const stroke of action.strokes) {
      cloudSync.queueOp({ type: "put", stroke }, () => renderer.getAllStrokes());
    }
  } else {
    const ids = action.strokes.map((s) => s.id);
    renderer.deleteStrokesByIds(ids);
    for (const id of ids) {
      cloudSync.queueOp({ type: "delete", id }, () => renderer.getAllStrokes());
    }
  }

  undoStack.push(action);
  updateBoardCounters(cloudSync.getBoard());
  refreshUndoRedoButtons();
}

/* ==========================================================================
   多点触控 & 鼠标落笔 / 擦除 / 缩放 / 漫游状态机
   ========================================================================== */

interface TrackedPointer {
  x: number;
  y: number;
  startX: number;
  startY: number;
}

interface DrawingSession {
  pointerId: number;
  strokesCompleted: SignStroke[];
  current: SignStroke;
  startedAt: number;
  lastSampleTime: number;
  lastWx: number;
  lastWy: number;
  lastWeight: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface ErasingSession {
  pointerId: number;
  erased: SignStroke[];
}

interface PanSession {
  pointerId: number;
  lastX: number;
  lastY: number;
}

const activePointers = new Map<number, TrackedPointer>();
let drawingSession: DrawingSession | null = null;
let erasingSession: ErasingSession | null = null;
let panSession: PanSession | null = null;
let spaceHeld = false;

let prevPinchMidX = 0;
let prevPinchMidY = 0;
let prevPinchDist = 0;

function roundCoord(v: number): number {
  return Math.round(v * 10) / 10;
}

function getCanvasLocalXY(e: PointerEvent | WheelEvent): { sx: number; sy: number } {
  const rect = canvas.getBoundingClientRect();
  return {
    sx: e.clientX - rect.left,
    sy: e.clientY - rect.top,
  };
}

function beginNewStrokeAt(
  pointerId: number,
  wx: number,
  wy: number,
  pressure: number,
  completedSoFar: SignStroke[],
): DrawingSession {
  const rx = roundCoord(clampCoord(wx));
  const ry = roundCoord(clampCoord(wy));
  const w0 = computePointWeight(0, 16, pressure, 1, brushType);
  const stroke: SignStroke = {
    id: createStrokeId(),
    brush: brushType,
    color: inkColor,
    size: brushSize,
    points: [rx, ry, w0],
    created_at: Date.now(),
  };
  renderer.setActiveStroke(stroke);
  return {
    pointerId,
    strokesCompleted: completedSoFar,
    current: stroke,
    startedAt: performance.now(),
    lastSampleTime: performance.now(),
    lastWx: rx,
    lastWy: ry,
    lastWeight: w0,
    minX: rx,
    maxX: rx,
    minY: ry,
    maxY: ry,
  };
}

function eraseAtWorld(wx: number, wy: number, session: ErasingSession | null): void {
  const cam = renderer.getCamera();
  const radiusWorld = Math.max(8, brushSize * 1.1) / cam.zoom;
  const hit = renderer.findTopStrokeAt(wx, wy, radiusWorld);
  renderer.setEraserHover({ wx, wy, radiusWorld, hitId: hit ? hit.id : null });

  if (!session || !hit) return;
  if (cloudSync.isReadOnlyForCurrentUser()) return;

  renderer.deleteStrokesByIds([hit.id]);
  session.erased.push(hit);
  cloudSync.queueOp({ type: "delete", id: hit.id }, () => renderer.getAllStrokes());
  renderer.setEraserHover({ wx, wy, radiusWorld, hitId: null });
  updateBoardCounters(cloudSync.getBoard());
}

function finalizeDrawingSession(): void {
  if (!drawingSession) return;
  const session = drawingSession;
  drawingSession = null;
  renderer.setActiveStroke(null);

  const allStrokes = [...session.strokesCompleted, session.current];
  renderer.upsertStrokes(allStrokes);
  for (const s of allStrokes) {
    cloudSync.queueOp({ type: "put", stroke: s }, () => renderer.getAllStrokes());
  }
  pushUndoAction({ kind: "add", strokes: allStrokes });
  updateBoardCounters(cloudSync.getBoard());
}

function finalizeErasingSession(): void {
  if (!erasingSession) return;
  const erased = erasingSession.erased;
  erasingSession = null;
  if (erased.length > 0) {
    pushUndoAction({ kind: "erase", strokes: erased });
  }
}

function initPinchFromTwoPointers(): void {
  const pts = Array.from(activePointers.values());
  const p0 = pts[0];
  const p1 = pts[1];
  if (!p0 || !p1) return;
  prevPinchMidX = (p0.x + p1.x) * 0.5;
  prevPinchMidY = (p0.y + p1.y) * 0.5;
  prevPinchDist = Math.max(10, Math.hypot(p1.x - p0.x, p1.y - p0.y));
}

canvas.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  canvas.setPointerCapture(e.pointerId);
  const { sx, sy } = getCanvasLocalXY(e);
  activePointers.set(e.pointerId, { x: sx, y: sy, startX: sx, startY: sy });

  // 第二根手指按下 -> 无缝切换为双指捏合缩放 + 平移
  if (activePointers.size === 2) {
    if (drawingSession) {
      const elapsed = performance.now() - drawingSession.startedAt;
      const dx = drawingSession.maxX - drawingSession.minX;
      const dy = drawingSession.maxY - drawingSession.minY;
      // 若首指 110ms 内几乎未移动，取消误触墨点；否则保留已画笔迹
      if (
        elapsed < 110 &&
        Math.hypot(dx, dy) < 12 / renderer.getCamera().zoom &&
        drawingSession.strokesCompleted.length === 0
      ) {
        drawingSession = null;
        renderer.setActiveStroke(null);
      } else {
        finalizeDrawingSession();
      }
    }
    finalizeErasingSession();
    panSession = null;
    viewport.classList.add("is-panning");
    initPinchFromTwoPointers();
    return;
  }

  if (activePointers.size > 2) {
    return;
  }

  const wantsPan = toolMode === "pan" || spaceHeld || e.button === 1 || e.button === 2;

  if (wantsPan) {
    panSession = { pointerId: e.pointerId, lastX: sx, lastY: sy };
    viewport.classList.add("is-panning");
    return;
  }

  if (cloudSync.isReadOnlyForCurrentUser()) {
    showToast("当前签名展板已锁定为只读展览模式");
    return;
  }

  const { width, height } = renderer.getSize();
  const worldPt = screenToWorld(sx, sy, width, height, renderer.getCamera());

  if (toolMode === "eraser") {
    erasingSession = { pointerId: e.pointerId, erased: [] };
    eraseAtWorld(worldPt.x, worldPt.y, erasingSession);
    return;
  }

  drawingSession = beginNewStrokeAt(e.pointerId, worldPt.x, worldPt.y, e.pressure, []);
});

canvas.addEventListener("pointermove", (e) => {
  const { sx, sy } = getCanvasLocalXY(e);
  const tracked = activePointers.get(e.pointerId);
  if (tracked) {
    tracked.x = sx;
    tracked.y = sy;
  }

  // 双指捏合缩放 & 平移
  if (activePointers.size === 2) {
    const pts = Array.from(activePointers.values());
    const p0 = pts[0];
    const p1 = pts[1];
    if (!p0 || !p1) return;
    const midX = (p0.x + p1.x) * 0.5;
    const midY = (p0.y + p1.y) * 0.5;
    const dist = Math.max(10, Math.hypot(p1.x - p0.x, p1.y - p0.y));
    const cam = renderer.getCamera();
    const { width, height } = renderer.getSize();

    // 先平移，再以新中点为中心缩放
    const shifted: typeof cam = {
      x: clampCoord(cam.x - (midX - prevPinchMidX) / cam.zoom),
      y: clampCoord(cam.y - (midY - prevPinchMidY) / cam.zoom),
      zoom: cam.zoom,
    };
    const scaleFactor = dist / prevPinchDist;
    const nextCam = zoomCameraAtScreenPoint(
      shifted,
      midX,
      midY,
      width,
      height,
      shifted.zoom * scaleFactor,
    );
    renderer.setCamera(nextCam);
    updateCameraChip();
    prevPinchMidX = midX;
    prevPinchMidY = midY;
    prevPinchDist = dist;
    return;
  }

  // 单指/鼠标抓手平移
  if (panSession && panSession.pointerId === e.pointerId) {
    const cam = renderer.getCamera();
    const dx = (sx - panSession.lastX) / cam.zoom;
    const dy = (sy - panSession.lastY) / cam.zoom;
    panSession.lastX = sx;
    panSession.lastY = sy;
    renderer.setCamera({
      x: clampCoord(cam.x - dx),
      y: clampCoord(cam.y - dy),
      zoom: cam.zoom,
    });
    updateCameraChip();
    return;
  }

  const { width, height } = renderer.getSize();
  const worldPt = screenToWorld(sx, sy, width, height, renderer.getCamera());

  // 橡皮擦预览/擦除
  if (toolMode === "eraser") {
    if (erasingSession && erasingSession.pointerId === e.pointerId) {
      eraseAtWorld(worldPt.x, worldPt.y, erasingSession);
    } else if (!erasingSession) {
      eraseAtWorld(worldPt.x, worldPt.y, null);
    }
    return;
  }

  // 落笔采样
  if (drawingSession && drawingSession.pointerId === e.pointerId) {
    const wx = roundCoord(clampCoord(worldPt.x));
    const wy = roundCoord(clampCoord(worldPt.y));
    const dist = Math.hypot(wx - drawingSession.lastWx, wy - drawingSession.lastWy);
    const minStep = Math.max(0.8, 1.6 / renderer.getCamera().zoom);
    if (dist < minStep) return;

    const now = performance.now();
    const dtMs = Math.max(1, now - drawingSession.lastSampleTime);
    const weight = computePointWeight(dist, dtMs, e.pressure, drawingSession.lastWeight, brushType);

    const nextMinX = Math.min(drawingSession.minX, wx);
    const nextMaxX = Math.max(drawingSession.maxX, wx);
    const nextMinY = Math.min(drawingSession.minY, wy);
    const nextMaxY = Math.max(drawingSession.maxY, wy);
    const curPointCount = drawingSession.current.points.length / 3;

    // 超过单笔长度或跨度阈值时，自动无缝分段并继续下笔
    if (
      curPointCount >= MAX_STROKE_POINTS - 2 ||
      nextMaxX - nextMinX > MAX_STROKE_SPAN - 80 ||
      nextMaxY - nextMinY > MAX_STROKE_SPAN - 80
    ) {
      drawingSession.strokesCompleted.push(drawingSession.current);
      drawingSession = beginNewStrokeAt(
        e.pointerId,
        drawingSession.lastWx,
        drawingSession.lastWy,
        e.pressure,
        drawingSession.strokesCompleted,
      );
    }

    drawingSession.current.points.push(wx, wy, weight);
    drawingSession.lastSampleTime = now;
    drawingSession.lastWx = wx;
    drawingSession.lastWy = wy;
    drawingSession.lastWeight = weight;
    drawingSession.minX = Math.min(drawingSession.minX, wx);
    drawingSession.maxX = Math.max(drawingSession.maxX, wx);
    drawingSession.minY = Math.min(drawingSession.minY, wy);
    drawingSession.maxY = Math.max(drawingSession.maxY, wy);
    renderer.setActiveStroke(drawingSession.current);
  }
});

function handlePointerEnd(e: PointerEvent): void {
  activePointers.delete(e.pointerId);
  if (panSession && panSession.pointerId === e.pointerId) {
    panSession = null;
    viewport.classList.remove("is-panning");
  }
  if (activePointers.size < 2) {
    viewport.classList.remove("is-panning");
  }
  if (drawingSession && drawingSession.pointerId === e.pointerId) {
    finalizeDrawingSession();
  }
  if (erasingSession && erasingSession.pointerId === e.pointerId) {
    finalizeErasingSession();
  }
}

canvas.addEventListener("pointerup", handlePointerEnd);
canvas.addEventListener("pointercancel", handlePointerEnd);
canvas.addEventListener("pointerleave", () => {
  if (toolMode === "eraser" && !erasingSession) {
    renderer.setEraserHover(null);
  }
});
canvas.addEventListener("contextmenu", (e) => e.preventDefault());

// 桌面端滚轮缩放 / Ctrl+滚轮精细缩放
canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const { sx, sy } = getCanvasLocalXY(e);
    const cam = renderer.getCamera();
    const { width, height } = renderer.getSize();
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    renderer.setCamera(zoomCameraAtScreenPoint(cam, sx, sy, width, height, cam.zoom * factor));
    updateCameraChip();
  },
  { passive: false },
);

/* ==========================================================================
   右下角小地图拖拽瞬移
   ========================================================================== */

let minimapDragging = false;

function jumpCameraFromMinimap(e: PointerEvent): void {
  const rect = minimapCanvas.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  const worldPt = renderer.minimapPointToWorld(mx, my);
  const cam = renderer.getCamera();
  renderer.setCamera({
    x: clampCoord(worldPt.x),
    y: clampCoord(worldPt.y),
    zoom: cam.zoom,
  });
  updateCameraChip();
}

minimapCanvas.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  minimapCanvas.setPointerCapture(e.pointerId);
  minimapDragging = true;
  jumpCameraFromMinimap(e);
});

minimapCanvas.addEventListener("pointermove", (e) => {
  if (minimapDragging) jumpCameraFromMinimap(e);
});

minimapCanvas.addEventListener("pointerup", () => {
  minimapDragging = false;
});
minimapCanvas.addEventListener("pointercancel", () => {
  minimapDragging = false;
});

byId("btnToggleMinimap").addEventListener("click", () => {
  const collapsed = minimapCanvas.hidden;
  minimapCanvas.hidden = !collapsed;
  minimapCard.classList.toggle("collapsed", !collapsed);
  byId("btnToggleMinimap").textContent = collapsed ? "—" : "+";
  if (collapsed) renderer.requestRedraw();
});

/* ==========================================================================
   底部工具栏与顶部操作绑定
   ========================================================================== */

byId("signDock").addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  const toolBtn = target.closest<HTMLElement>("[data-tool]");
  if (toolBtn?.dataset.tool) {
    setToolMode(toolBtn.dataset.tool as ToolMode);
    return;
  }
  const brushBtn = target.closest<HTMLElement>("[data-brush]");
  if (brushBtn?.dataset.brush) {
    setBrushType(brushBtn.dataset.brush as SignBrushType);
    return;
  }
  const colorBtn = target.closest<HTMLElement>("[data-color]");
  if (colorBtn?.dataset.color) {
    setInkColor(colorBtn.dataset.color, false);
    return;
  }
  const paperBtn = target.closest<HTMLElement>("[data-paper]");
  if (paperBtn?.dataset.paper) {
    setPaperStyle(paperBtn.dataset.paper as SignPaperStyle);
  }
});

customColorInput.addEventListener("input", () => {
  setInkColor(customColorInput.value, true);
});

inputBrushSize.addEventListener("input", () => {
  brushSize = Number(inputBrushSize.value) || 5;
  brushSizeVal.textContent = String(brushSize);
});

btnSignUndo.addEventListener("click", performUndo);
btnSignRedo.addEventListener("click", performRedo);

// 回到原点 / 全览墨迹 / 缩放钮
byId("btnSignOrigin").addEventListener("click", () => {
  renderer.setCamera({ x: 0, y: 0, zoom: 1 });
  updateCameraChip();
  showToast("已回到画布原点 (0, 0)", 1400);
});

byId("btnSignFitAll").addEventListener("click", () => {
  const bounds = renderer.getWorldInkBounds();
  if (!bounds) {
    renderer.setCamera({ x: 0, y: 0, zoom: 1 });
    updateCameraChip();
    showToast("画布暂未落墨，已回到原点", 1400);
    return;
  }
  const { width, height } = renderer.getSize();
  const bw = Math.max(80, bounds.maxX - bounds.minX);
  const bh = Math.max(80, bounds.maxY - bounds.minY);
  const fitZoom = clampZoom(Math.min((width * 0.84) / bw, (height * 0.8) / bh));
  renderer.setCamera({
    x: (bounds.minX + bounds.maxX) * 0.5,
    y: (bounds.minY + bounds.maxY) * 0.5,
    zoom: fitZoom,
  });
  updateCameraChip();
});

byId("btnHudZoomIn").addEventListener("click", () => {
  const cam = renderer.getCamera();
  const { width, height } = renderer.getSize();
  renderer.setCamera(
    zoomCameraAtScreenPoint(cam, width / 2, height / 2, width, height, cam.zoom * 1.25),
  );
  updateCameraChip();
});

byId("btnHudZoomOut").addEventListener("click", () => {
  const cam = renderer.getCamera();
  const { width, height } = renderer.getSize();
  renderer.setCamera(
    zoomCameraAtScreenPoint(cam, width / 2, height / 2, width, height, cam.zoom / 1.25),
  );
  updateCameraChip();
});

byId("btnHudZoomReset").addEventListener("click", () => {
  const cam = renderer.getCamera();
  renderer.setCamera({ ...cam, zoom: 1 });
  updateCameraChip();
});

// 分享当前坐标视角
byId("btnSignShare").addEventListener("click", async () => {
  const cam = renderer.getCamera();
  const url = new URL(window.location.href);
  url.searchParams.set("x", String(Math.round(cam.x)));
  url.searchParams.set("y", String(Math.round(cam.y)));
  url.searchParams.set("z", String(Math.round(cam.zoom * 100) / 100));
  window.history.replaceState(null, "", url.toString());
  try {
    await navigator.clipboard.writeText(url.toString());
    showToast("已复制当前坐标视角链接，发给朋友直达这一角落");
  } catch {
    showToast(`链接：${url.toString()}`);
  }
});

// 导出当前画布视野高清 PNG
byId("btnSignExportPng").addEventListener("click", () => {
  renderer.exportViewportPng(`cenj-signboard-${Date.now()}.png`);
  showToast("已导出当前画布视野 PNG 图片");
});

/* ==========================================================================
   管理弹窗 & 全量 JSON 导出 & 管理员控制
   ========================================================================== */

function openSettingsModal(): void {
  updateBoardCounters(cloudSync.getBoard());
  refreshAdminUi(cloudSync.getIsAdmin());
  settingsModal.hidden = false;
}

function closeSettingsModal(): void {
  settingsModal.hidden = true;
}

byId("btnSignSettings").addEventListener("click", openSettingsModal);
byId("btnCloseSettingsModal").addEventListener("click", closeSettingsModal);
settingsModal.addEventListener("click", (e) => {
  if (e.target === settingsModal) closeSettingsModal();
});

byId("btnExportSignJson").addEventListener("click", () => {
  const strokes = renderer.getAllStrokes();
  const payload = {
    schema: "cenj-signboard-v1",
    exportedAt: new Date().toISOString(),
    board: cloudSync.getBoard() ?? { id: "main", active_count: strokes.length },
    strokes,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `signboard-${Date.now()}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
  showToast(`已导出 ${strokes.length} 笔墨迹 JSON 备份`);
});

byId("btnAdminUnlock").addEventListener("click", async () => {
  const pwdInput = byId<HTMLInputElement>("inputAdminPwd");
  const pwd = pwdInput.value.trim();
  if (!pwd) {
    showToast("请输入管理员密码");
    return;
  }
  try {
    await postJson("/api/auth", { password: pwd });
    cloudSync.setAdminPassword(pwd);
    pwdInput.value = "";
    refreshAdminUi(true);
    await cloudSync.loadBoard();
    showToast("管理员权限已解锁");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "密码校验失败");
  }
});

byId("btnAdminToggleLock").addEventListener("click", async () => {
  const board = cloudSync.getBoard();
  if (!board) return;
  try {
    const updated = await cloudSync.toggleLock(!board.is_locked);
    updateBoardCounters(updated);
    showToast(updated.is_locked ? "已锁定为只读展览模式" : "已重新开放公共书写");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "操作失败");
  }
});

byId("btnAdminClearBoard").addEventListener("click", async () => {
  if (!window.confirm("确定清空整张公共签名画布的所有墨迹吗？此操作无法撤销。")) return;
  try {
    await cloudSync.clearBoard();
    closeSettingsModal();
    showToast("整张画布已清空");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "清空失败");
  }
});

/* ==========================================================================
   跨端全屏切换（原生 Fullscreen / Safari WebKit / CSS 沉浸兜底）
   ========================================================================== */

type WebkitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type WebkitElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

let cssFullscreen = false;

function getNativeFullscreenEl(): Element | null {
  const doc = document as WebkitDocument;
  return document.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

function isViewportFullscreen(): boolean {
  return cssFullscreen || getNativeFullscreenEl() === viewport;
}

function resizeCanvasToViewport(): void {
  const rect = viewport.getBoundingClientRect();
  renderer.resize(rect.width, rect.height);
}

function syncFullscreenUi(): void {
  const nativeFs = getNativeFullscreenEl() === viewport;
  const active = cssFullscreen || nativeFs;
  viewport.classList.toggle("is-fullscreen", cssFullscreen && !nativeFs);
  document.body.classList.toggle("sign-fs-lock", cssFullscreen && !nativeFs);
  document.documentElement.classList.toggle("sign-fs-lock", cssFullscreen && !nativeFs);
  btnHudExitFs.hidden = !active;
  btnSignFullscreen.textContent = active ? "退出全屏" : "全屏沉浸";
  resizeCanvasToViewport();
  window.requestAnimationFrame(resizeCanvasToViewport);
  window.setTimeout(resizeCanvasToViewport, 140);
}

async function enterFullscreen(): Promise<void> {
  const el = viewport as WebkitElement;
  const req = el.requestFullscreen ?? el.webkitRequestFullscreen;
  if (!req) {
    cssFullscreen = true;
    syncFullscreenUi();
    return;
  }
  try {
    const res = req.call(el);
    if (res && typeof (res as Promise<void>).then === "function") {
      await res;
    }
    window.setTimeout(() => {
      if (getNativeFullscreenEl() !== viewport && !cssFullscreen) {
        cssFullscreen = true;
      }
      syncFullscreenUi();
    }, 160);
  } catch {
    cssFullscreen = true;
    syncFullscreenUi();
  }
}

async function exitFullscreen(): Promise<void> {
  const doc = document as WebkitDocument;
  if (getNativeFullscreenEl()) {
    try {
      const fn = document.exitFullscreen ?? doc.webkitExitFullscreen;
      const res = fn?.call(document);
      if (res && typeof (res as Promise<void>).then === "function") {
        await res;
      }
    } catch {
      // ignore exit errors
    }
  }
  cssFullscreen = false;
  syncFullscreenUi();
}

function toggleFullscreen(): void {
  if (isViewportFullscreen()) {
    void exitFullscreen();
  } else {
    void enterFullscreen();
  }
}

btnSignFullscreen.addEventListener("click", toggleFullscreen);
btnHudExitFs.addEventListener("click", toggleFullscreen);
document.addEventListener("fullscreenchange", () => {
  if (getNativeFullscreenEl() === viewport) cssFullscreen = false;
  syncFullscreenUi();
});
document.addEventListener("webkitfullscreenchange", () => {
  if (getNativeFullscreenEl() === viewport) cssFullscreen = false;
  syncFullscreenUi();
});
window.addEventListener("orientationchange", () => {
  window.setTimeout(resizeCanvasToViewport, 180);
});

/* ==========================================================================
   键盘快捷键 + 主题实时联动 + ResizeObserver 启动
   ========================================================================== */

window.addEventListener("keydown", (e) => {
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

  if (e.key === "Escape") {
    if (!settingsModal.hidden) {
      closeSettingsModal();
      return;
    }
    if (cssFullscreen) {
      void exitFullscreen();
    }
    return;
  }

  if (!settingsModal.hidden) return;

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) performRedo();
    else performUndo();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
    e.preventDefault();
    performRedo();
    return;
  }

  if (e.code === "Space" && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    spaceHeld = true;
    viewport.classList.add("is-panning");
    return;
  }

  if (!e.metaKey && !e.ctrlKey && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === "p" || k === "b") setToolMode("pen");
    else if (k === "h") setToolMode("pan");
    else if (k === "e") setToolMode("eraser");
  }
});

window.addEventListener("keyup", (e) => {
  if (e.code === "Space") {
    spaceHeld = false;
    if (!panSession) {
      viewport.classList.remove("is-panning");
    }
  }
});

const themeObserver = new MutationObserver(() => {
  renderer.requestRedraw();
});
themeObserver.observe(document.documentElement, {
  attributes: true,
  attributeFilter: ["data-theme"],
});

const resizeObserver = new ResizeObserver(resizeCanvasToViewport);
resizeObserver.observe(viewport);

resizeCanvasToViewport();
updateCameraChip();
refreshUndoRedoButtons();
void cloudSync.loadBoard();

window.addEventListener("beforeunload", () => {
  resizeObserver.disconnect();
  themeObserver.disconnect();
  cloudSync.destroy();
  renderer.dispose();
});
