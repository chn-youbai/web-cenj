/**
 * 方块世界页面入口（/voxel.html）
 * 集成统一侧边栏 Shell、Three.js 体素渲染引擎、双端操控与 Cloudflare D1 公共沙盒云同步
 */

import "@/core/fonts";
import { postJson } from "@/core/api";
import { byId, escapeHtml, optById } from "@/core/dom";
import { initAppShell } from "@/core/shell";
import { getJsonStorage, setJsonStorage } from "@/core/storage";
import { showToast } from "@/core/toast";
import type { VoxelWorldSummary } from "@shared/types";
import { BUILDABLE_BLOCKS, type BlockId, DEFAULT_HOTBAR, getBlockDef } from "./blocks";
import { readHotbar } from "./builder";
import { type TouchControlElements, VoxelControls } from "./controls";
import { hash2D } from "./noise";
import { VoxelEngine } from "./renderer";
import { DEFAULT_WORLD_ID, DEFAULT_WORLD_SEED, type SyncStatus, VoxelCloudSync } from "./sync";

initAppShell({ activePage: "voxel" });

const viewport = byId<HTMLElement>("voxelViewport");
// 在低分辨率画布上生成可平铺的石粒纹理。
function createStoneTile() {
  const tile = document.createElement("canvas");
  tile.width = 64;
  tile.height = 16;
  const ctx = tile.getContext("2d");
  if (!ctx) return;
  for (let x = 0; x < 64; x++) {
    for (let y = 0; y < 16; y++) {
      const shade = Math.round(110 + hash2D(122, x, y) * 17 + hash2D(133, x >> 1, y >> 1) * 12);
      ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
      ctx.fillRect(x, y, 1, 1);
    }
  }
  viewport.style.setProperty("--mc-stone-bg", `url("${tile.toDataURL()}") 0 0 / 192px 48px`);
}
createStoneTile();
const worldSelect = byId<HTMLSelectElement>("voxelWorldSelect");
const syncPill = byId<HTMLElement>("voxelSyncPill");
const syncText = byId<HTMLElement>("voxelSyncText");

const waterOverlay = byId<HTMLElement>("voxelWaterOverlay");
const hudCoords = byId<HTMLElement>("hudCoords");
const hudMode = byId<HTMLElement>("hudMode");
const hudDebugPanel = byId<HTMLElement>("hudDebugPanel");
const btnHudDebug = byId<HTMLButtonElement>("btnHudDebug");
const f3LinePerf = byId<HTMLElement>("f3LinePerf");
const f3LinePos = byId<HTMLElement>("f3LinePos");
const f3LineWorld = byId<HTMLElement>("f3LineWorld");

const startOverlay = byId<HTMLElement>("voxelStartOverlay");
const enterButton = byId<HTMLButtonElement>("btnVoxelResume");
const overlayWorldMeta = byId<HTMLElement>("overlayWorldMeta");

const hotbarEl = byId<HTMLElement>("voxelHotbar");
const blockCaptionEl = byId<HTMLElement>("voxelBlockCaption");
const touchHudEl = byId<HTMLElement>("voxelTouchHud");
const touchBtnFly = byId<HTMLButtonElement>("touchBtnFly");
const touchBtnDescend = byId<HTMLButtonElement>("touchBtnDescend");
const btnHudExitFs = byId<HTMLButtonElement>("btnHudExitFs");

const inventoryModal = byId<HTMLElement>("voxelInventoryModal");
const inventoryGrid = byId<HTMLElement>("voxelInventoryGrid");
const invHotbarEl = byId<HTMLElement>("voxelInvHotbar");
const invTooltipEl = byId<HTMLElement>("mcInvTooltip");
const createModal = byId<HTMLElement>("voxelCreateModal");
const settingsModal = byId<HTMLElement>("voxelSettingsModal");
const settingsWorldMeta = byId<HTMLElement>("settingsWorldMeta");

const hotbarKey = "cenj_voxel_hotbar_v1";
const hotbarSlots = readHotbar(getJsonStorage(hotbarKey, null));
let entered = false;
let ready = false;
let selectedSlot = 0;
let captionTimer: number | undefined;
let touchModeActive = false;
let debugVisible = false;

const initialWorldId = new URLSearchParams(window.location.search).get("world") || DEFAULT_WORLD_ID;

const touchEls: TouchControlElements = {
  joystickZone: byId<HTMLElement>("touchJoystickZone"),
  joystickKnob: byId<HTMLElement>("touchJoystickKnob"),
  btnBreak: byId<HTMLButtonElement>("touchBtnBreak"),
  btnPlace: byId<HTMLButtonElement>("touchBtnPlace"),
  btnJump: byId<HTMLButtonElement>("touchBtnJump"),
  btnFly: touchBtnFly,
  btnDescend: touchBtnDescend,
};

function getSelectedBlockId(): BlockId {
  return hotbarSlots[selectedSlot] ?? DEFAULT_HOTBAR[0]!;
}

function updateUrlWorldParam(worldId: string): void {
  const url = new URL(window.location.href);
  if (worldId === DEFAULT_WORLD_ID) {
    url.searchParams.delete("world");
  } else {
    url.searchParams.set("world", worldId);
  }
  window.history.replaceState(null, "", url.toString());
}

function updateSyncBadge(status: SyncStatus, detail?: string): void {
  ready = status !== "loading";
  enterButton.disabled = !ready;
  const busy = !ready || status === "syncing" || status === "error";
  worldSelect.disabled = busy;
  byId<HTMLButtonElement>("btnMenuSettings").disabled = !ready;
  byId<HTMLButtonElement>("btnMenuShare").disabled = !ready;
  engine.previewEnabled = ready && preview.checked && !cloudSync.isReadOnlyForCurrentUser();
  const world = cloudSync.getWorld();
  if (ready && world) updateWorldMetaDisplay(world);
  byId<HTMLButtonElement>("btnMenuNewWorld").disabled = busy;
  byId<HTMLButtonElement>("btnMenuRespawn").disabled = !ready;
  syncPill.dataset.state = status;
  syncText.textContent = detail || status;
}

function isAnyModalOpen(): boolean {
  return !inventoryModal.hidden || !createModal.hidden || !settingsModal.hidden;
}

function syncModalBlockState(): void {
  const modal = isAnyModalOpen();
  const blocked = !startOverlay.hidden || modal;
  startOverlay.inert = modal;
  controls.setUiBlocked(blocked);
  if (blocked) controls.exitPointerLock();
  viewport.classList.toggle("playing", !blocked);
  touchHudEl.hidden = !touchModeActive || blocked;
  engine.setMode(!entered ? "panorama" : blocked ? "paused" : "playing");
}

function openPause() {
  if (!entered || isAnyModalOpen() || !startOverlay.hidden) return;
  startOverlay.hidden = false;
  syncModalBlockState();
}

function showBlockCaption(text: string): void {
  blockCaptionEl.textContent = text;
  blockCaptionEl.style.opacity = "1";
  if (captionTimer !== undefined) {
    window.clearTimeout(captionTimer);
  }
  captionTimer = window.setTimeout(() => {
    blockCaptionEl.style.opacity = "0";
  }, 2200);
}

function toggleDebugOverlay(): void {
  debugVisible = !debugVisible;
  hudDebugPanel.hidden = !debugVisible;
  btnHudDebug.classList.toggle("active", debugVisible);
}

function renderHotbar(): void {
  setJsonStorage(hotbarKey, hotbarSlots);
  hotbarEl.innerHTML = hotbarSlots
    .map((blockId, index) => {
      const def = getBlockDef(blockId);
      const active = index === selectedSlot;
      const iconUrl = engine.atlas.getIconDataUrl(blockId);
      return `<button type="button" class="mc-slot ${active ? "active" : ""}" role="option" aria-selected="${active ? "true" : "false"}" data-slot-index="${index}" title="${escapeHtml(def.name)} (${index + 1})"><img src="${iconUrl}" alt="${escapeHtml(def.name)}"><span class="mc-slot-num">${index + 1}</span></button>`;
    })
    .join("");
  const currentId = getSelectedBlockId();
  engine.setHeldBlock(currentId);
  showBlockCaption(getBlockDef(currentId).name);
}

function renderInventoryGrid(): void {
  const currentId = getSelectedBlockId();
  inventoryGrid.innerHTML = BUILDABLE_BLOCKS.map((blockId) => {
    const def = getBlockDef(blockId);
    const equipped = blockId === currentId;
    const iconUrl = engine.atlas.getIconDataUrl(blockId);
    return `<button type="button" class="mc-inv-slot ${equipped ? "equipped" : ""}" data-block-id="${blockId}" data-block-name="${escapeHtml(def.name)}" title="${escapeHtml(def.name)}"><img src="${iconUrl}" alt=""><span>${escapeHtml(def.name)}</span></button>`;
  }).join("");

  invHotbarEl.innerHTML = hotbarSlots
    .map((blockId, index) => {
      const def = getBlockDef(blockId);
      const active = index === selectedSlot;
      const iconUrl = engine.atlas.getIconDataUrl(blockId);
      return `<button type="button" class="mc-inv-slot ${active ? "equipped" : ""}" data-inv-slot="${index}" data-block-name="${escapeHtml(def.name)}" title="快捷栏 ${index + 1}：${escapeHtml(def.name)}"><img src="${iconUrl}" alt="${escapeHtml(def.name)}"><span class="mc-inv-slot-num">${index + 1}</span></button>`;
    })
    .join("");

  invTooltipEl.textContent = `${getBlockDef(currentId).name} · 当前选中 ${selectedSlot + 1} 号快捷栏槽位`;
}

function selectSlot(index: number): void {
  const next = ((index % hotbarSlots.length) + hotbarSlots.length) % hotbarSlots.length;
  selectedSlot = next;
  renderHotbar();
}

function openInventoryModal(): void {
  renderInventoryGrid();
  inventoryModal.hidden = false;
  syncModalBlockState();
}

function closeInventoryModal(): void {
  inventoryModal.hidden = true;
  syncModalBlockState();
  if (startOverlay.hidden && !touchModeActive) controls.requestPointerLock();
}

function updateWorldMetaDisplay(world: VoxelWorldSummary): void {
  const lockText = world.is_locked ? "只读展览模式" : "自由建造";
  overlayWorldMeta.textContent = `${lockText} · 种子 ${world.seed} · ${world.block_count} 处改动`;
  settingsWorldMeta.textContent = `当前世界：${world.name}（种子 ${world.seed}，${world.block_count} 块已改动）`;

  const lockBtn = optById<HTMLButtonElement>("btnAdminToggleLock");
  if (lockBtn) {
    lockBtn.textContent = world.is_locked ? "解除只读锁定" : "锁定为只读展览";
  }
  const delBtn = optById<HTMLButtonElement>("btnAdminDeleteWorld");
  if (delBtn) {
    delBtn.disabled = world.id === DEFAULT_WORLD_ID;
  }
}

function renderWorldSelector(worlds: VoxelWorldSummary[]): void {
  const current = cloudSync.getWorld();
  const options =
    current && !worlds.some((w) => w.id === current.id) ? [current, ...worlds] : worlds;
  const currentId = current?.id || initialWorldId;
  worldSelect.innerHTML = options
    .map((w) => {
      const lockMark = w.is_locked ? " [只读]" : "";
      const selected = w.id === currentId ? " selected" : "";
      return `<option value="${escapeHtml(w.id)}"${selected}>${escapeHtml(w.name)}${lockMark}</option>`;
    })
    .join("");
}

function refreshAdminUi(isAdmin: boolean): void {
  const unlockBox = optById("adminUnlockBox");
  const controlsBox = optById("adminControlsBox");
  if (unlockBox) unlockBox.hidden = isAdmin;
  if (controlsBox) controlsBox.hidden = !isAdmin;
}

const cloudSync = new VoxelCloudSync({
  onStatusChange(status, detail) {
    updateSyncBadge(status, detail);
  },
  onWorldLoaded(world, blocks) {
    updateUrlWorldParam(world.id);
    engine.reloadWorld(world.seed, blocks, true);
    updateWorldMetaDisplay(world);
    renderWorldSelector(cloudSync.getWorlds().length ? cloudSync.getWorlds() : [world]);
  },
  onRemoteDeltas(world, blocks, fullSync) {
    updateWorldMetaDisplay(world);
    if (fullSync) {
      engine.reloadWorld(world.seed, blocks, false);
      showToast("管理员已重置当前世界，画面已同步更新");
    } else if (blocks.length > 0) {
      engine.applyRemoteBlocks(blocks);
    }
  },
  onWorldListChange(worlds, isAdmin) {
    renderWorldSelector(worlds);
    refreshAdminUi(isAdmin);
  },
  onWriteRejected(message) {
    openPause();
    showToast(message);
    void cloudSync.loadWorld(cloudSync.getWorld()?.id || DEFAULT_WORLD_ID);
  },
});

const isMobileViewport = window.matchMedia("(max-width: 768px), (pointer:coarse)").matches;
const initialRadius = isMobileViewport ? 3 : 4;
const radiusInput = optById<HTMLInputElement>("inputRenderRadius");
const radiusValEl = optById("renderRadiusVal");
if (radiusInput) radiusInput.value = String(initialRadius);
if (radiusValEl) radiusValEl.textContent = String(initialRadius);

const engine: VoxelEngine = new VoxelEngine({
  container: viewport,
  seed: DEFAULT_WORLD_SEED,
  renderRadius: initialRadius,
  getMoveInput: () => controls.getMoveInput(),
  onTelemetry(t) {
    hudCoords.textContent = `位置: ${t.x}, ${t.y}, ${t.z}`;
    waterOverlay.hidden = !t.inWater;

    if (t.flying) {
      hudMode.hidden = false;
      hudMode.textContent = "[飞行中]";
    } else if (t.inWater) {
      hudMode.hidden = false;
      hudMode.textContent = "[游泳中]";
    } else {
      hudMode.hidden = true;
    }

    if (debugVisible) {
      f3LinePerf.textContent = `${t.fps} fps · Chunks: ${t.loadedChunks} · Render: ${engine.getRenderRadius()}`;
      f3LinePos.textContent = `XYZ: ${t.x} / ${t.y} / ${t.z} · 朝向: ${t.facing}`;
      f3LineWorld.textContent = `时间: ${t.timeLabel} · 目标: ${t.targetName ?? "空气"}`;
    }

    touchBtnFly.classList.toggle("active", t.flying);
    touchBtnDescend.hidden = !t.flying;
  },
});

function handleBreakBlock(): void {
  if (!ready) return;
  if (cloudSync.isReadOnlyForCurrentUser()) {
    showToast("当前世界已锁定为只读展览模式");
    return;
  }
  const op = engine.tryBreakTargetedBlock();
  if (op) {
    cloudSync.queueBlockOp(op, engine.world.deltas);
  }
}

function handlePlaceBlock(): void {
  if (!ready) return;
  if (cloudSync.isReadOnlyForCurrentUser()) {
    showToast("当前世界已锁定为只读展览模式");
    return;
  }
  const op = engine.tryPlaceBlock(getSelectedBlockId());
  if (op) {
    cloudSync.queueBlockOp(op, engine.world.deltas);
  }
}

function handlePickBlock(): void {
  const hit = engine.getCurrentHit();
  if (!hit) return;
  const def = getBlockDef(hit.blockId);
  if (!BUILDABLE_BLOCKS.includes(hit.blockId)) return;
  const existingIdx = hotbarSlots.indexOf(hit.blockId);
  if (existingIdx >= 0) {
    selectSlot(existingIdx);
  } else {
    hotbarSlots[selectedSlot] = hit.blockId;
    renderHotbar();
  }
  showBlockCaption(`已吸取：${def.name}`);
}

const controls: VoxelControls = new VoxelControls(
  engine.canvas,
  {
    onLookDelta(dx, dy) {
      engine.applyLookDelta(dx, dy);
    },
    onBreakBlock: handleBreakBlock,
    onPlaceBlock: handlePlaceBlock,
    onPickBlock: handlePickBlock,
    onToggleFly() {
      const flying = engine.toggleFlight();
      showToast(flying ? "飞行模式已开启（空格上升 / Shift 下降）" : "已切换为步行模式", 1800);
    },
    onSelectSlot(idx) {
      selectSlot(idx);
    },
    onStepSlot(delta) {
      selectSlot(selectedSlot + delta);
    },
    onToggleInventory() {
      if (!createModal.hidden || !settingsModal.hidden) return;
      if (inventoryModal.hidden) {
        openInventoryModal();
      } else {
        closeInventoryModal();
      }
    },
    onToggleDebug: toggleDebugOverlay,
    onPointerLockChange(locked) {
      if (locked && (!startOverlay.hidden || isAnyModalOpen())) controls.exitPointerLock();
      if (!locked && !touchModeActive) openPause();
    },
    onTouchModeDetected(isTouch) {
      touchModeActive = isTouch;
      touchHudEl.hidden = !isTouch || !startOverlay.hidden || isAnyModalOpen();
    },
  },
  touchEls,
);

const quality = byId<HTMLInputElement>("autoQuality");
const preview = byId<HTMLInputElement>("preview");
const look = byId<HTMLInputElement>("lookScale");
quality.checked = getJsonStorage("cenj_voxel_quality", true);
preview.checked = getJsonStorage("cenj_voxel_preview", true);
look.value = String(getJsonStorage("cenj_voxel_look", 100));
engine.setAutoQuality(quality.checked);
engine.previewEnabled = preview.checked;
engine.setSensitivity(look.valueAsNumber / 100);
quality.onchange = () => {
  engine.setAutoQuality(quality.checked);
  setJsonStorage("cenj_voxel_quality", quality.checked);
};
preview.onchange = () => {
  engine.previewEnabled = preview.checked && !cloudSync.isReadOnlyForCurrentUser();
  setJsonStorage("cenj_voxel_preview", preview.checked);
};
look.oninput = () => {
  engine.setSensitivity(look.valueAsNumber / 100);
  setJsonStorage("cenj_voxel_look", look.valueAsNumber);
};

const turn = byId("turnPanorama");
let dragX = 0;
turn.onpointerdown = (e) => {
  if (!e.isPrimary) return;
  turn.setPointerCapture(e.pointerId);
  dragX = e.clientX;
};
turn.onpointermove = (e) => {
  if (!e.isPrimary || !turn.hasPointerCapture(e.pointerId)) return;
  engine.rotatePanorama(e.clientX - dragX);
  dragX = e.clientX;
};

function replay(redo: boolean) {
  if (!ready || !startOverlay.hidden || isAnyModalOpen()) return;
  if (cloudSync.isReadOnlyForCurrentUser()) {
    showToast("只读世界无法编辑");
    return;
  }
  const status = engine.replay(redo, (op) => cloudSync.queueBlockOp(op, engine.world.deltas));
  if (status === "blocked") showToast("位置被占用，请移开再试");
  else if (status === "empty") showToast(redo ? "没有可重做的操作" : "没有可撤销的操作");
  else showBlockCaption(redo ? "已重做" : "已撤销");
}
byId("btnUndo").onclick = () => replay(false);
byId("btnRedo").onclick = () => replay(true);
window.addEventListener("keydown", (e) => {
  if (
    !startOverlay.hidden ||
    isAnyModalOpen() ||
    !(e.ctrlKey || e.metaKey) ||
    !["KeyZ", "KeyY"].includes(e.code)
  )
    return;
  e.preventDefault();
  if (!e.repeat) replay(e.code === "KeyY" || e.shiftKey);
});
window.addEventListener("blur", openPause);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) openPause();
});
syncModalBlockState();
renderHotbar();
engine.start();
void cloudSync.loadWorld(initialWorldId);

/* ---------- 页面交互事件绑定 ---------- */

function resumeGame(): void {
  if (!ready) return;
  entered = true;
  startOverlay.hidden = true;
  startOverlay.classList.remove("intro");
  byId("enterLabel").textContent = "继续游戏";
  syncModalBlockState();
  if (!touchModeActive) {
    controls.requestPointerLock();
  }
}

async function copyShareLink(): Promise<void> {
  const world = cloudSync.getWorld();
  const url = new URL(window.location.href);
  if (world && world.id !== DEFAULT_WORLD_ID) {
    url.searchParams.set("world", world.id);
  } else {
    url.searchParams.delete("world");
  }
  try {
    await navigator.clipboard.writeText(url.toString());
    showToast("已复制当前世界链接，发给朋友即可同图共建");
  } catch {
    showToast(`链接：${url.toString()}`);
  }
}

byId("btnVoxelResume").addEventListener("click", resumeGame);
btnHudDebug.addEventListener("click", toggleDebugOverlay);
byId("btnHudPause").addEventListener("click", openPause);
byId("btnMenuInventory").addEventListener("click", openInventoryModal);
byId("btnMenuSettings").addEventListener("click", () => {
  openSettingsModal();
});
byId("btnMenuNewWorld").addEventListener("click", () => {
  openCreateModal();
});
byId("btnMenuShare").addEventListener("click", () => void copyShareLink());
byId("btnMenuRespawn").addEventListener("click", () => {
  engine.respawnAtOrigin();
  resumeGame();
  showToast("已传送回出生点", 1600);
});

hotbarEl.addEventListener("click", (e) => {
  const slotBtn = (e.target as HTMLElement).closest<HTMLElement>("[data-slot-index]");
  if (!slotBtn) return;
  const idx = Number(slotBtn.dataset.slotIndex);
  if (Number.isInteger(idx)) {
    selectSlot(idx);
  }
});

byId("btnVoxelInventory").addEventListener("click", () => {
  if (inventoryModal.hidden) openInventoryModal();
  else closeInventoryModal();
});

byId("btnCloseInventory").addEventListener("click", closeInventoryModal);
inventoryModal.addEventListener("click", (e) => {
  if (e.target === inventoryModal) closeInventoryModal();
});

inventoryGrid.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-block-id]");
  if (!btn) return;
  const blockId = Number(btn.dataset.blockId) as BlockId;
  hotbarSlots[selectedSlot] = blockId;
  renderHotbar();
  renderInventoryGrid();
});

inventoryGrid.addEventListener("pointerover", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-block-name]");
  if (!btn) return;
  const name = btn.dataset.blockName || "";
  invTooltipEl.textContent = `${name} · 点击装备至 ${selectedSlot + 1} 号快捷栏槽位`;
});

invHotbarEl.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-inv-slot]");
  if (!btn) return;
  const idx = Number(btn.dataset.invSlot);
  if (Number.isInteger(idx)) {
    selectSlot(idx);
    renderInventoryGrid();
  }
});

// 世界切换
worldSelect.addEventListener("change", () => {
  const targetId = worldSelect.value;
  if (targetId) {
    void cloudSync.loadWorld(targetId);
  }
});

// 跨端全屏切换（优先原生 Fullscreen / WebKit Fullscreen，iOS Safari 或受限环境自动降级为 CSS 沉浸全屏）
type WebkitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type WebkitElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

const btnVoxelFullscreen = byId<HTMLButtonElement>("btnVoxelFullscreen");
let cssFullscreen = false;

function getNativeFullscreenEl(): Element | null {
  const doc = document as WebkitDocument;
  return document.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

function isViewportFullscreen(): boolean {
  return cssFullscreen || getNativeFullscreenEl() === viewport;
}

function syncFullscreenUi(): void {
  const nativeFs = getNativeFullscreenEl() === viewport;
  const active = cssFullscreen || nativeFs;
  viewport.classList.toggle("is-fullscreen", cssFullscreen && !nativeFs);
  document.body.classList.toggle("voxel-fs-lock", cssFullscreen && !nativeFs);
  document.documentElement.classList.toggle("voxel-fs-lock", cssFullscreen && !nativeFs);
  btnHudExitFs.hidden = !active;
  btnVoxelFullscreen.textContent = active ? "退出全屏" : "全屏沉浸";
  engine.resize();
  window.requestAnimationFrame(() => engine.resize());
  window.setTimeout(() => engine.resize(), 140);
}

function enterCssFullscreen(): void {
  cssFullscreen = true;
  syncFullscreenUi();
}

async function enterFullscreen(): Promise<void> {
  const el = viewport as WebkitElement;
  const req = el.requestFullscreen ?? el.webkitRequestFullscreen;
  if (!req) {
    enterCssFullscreen();
    return;
  }
  try {
    const result = req.call(el);
    if (result && typeof (result as Promise<void>).then === "function") {
      await result;
    }
    // 兼容同步版 webkitRequestFullscreen 或被系统静默忽略的场景
    window.setTimeout(() => {
      if (getNativeFullscreenEl() !== viewport && !cssFullscreen) {
        enterCssFullscreen();
      } else {
        syncFullscreenUi();
      }
    }, 160);
  } catch {
    enterCssFullscreen();
  }
}

async function exitFullscreen(): Promise<void> {
  const doc = document as WebkitDocument;
  if (getNativeFullscreenEl()) {
    try {
      const exitFn = document.exitFullscreen ?? doc.webkitExitFullscreen;
      const result = exitFn?.call(document);
      if (result && typeof (result as Promise<void>).then === "function") {
        await result;
      }
    } catch {
      // ignore exit errors and continue clearing CSS fallback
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

btnVoxelFullscreen.addEventListener("click", toggleFullscreen);
btnHudExitFs.addEventListener("click", toggleFullscreen);
document.addEventListener("fullscreenchange", () => {
  if (getNativeFullscreenEl() === viewport) {
    cssFullscreen = false;
  }
  syncFullscreenUi();
});
document.addEventListener("webkitfullscreenchange", () => {
  if (getNativeFullscreenEl() === viewport) {
    cssFullscreen = false;
  }
  syncFullscreenUi();
});
window.addEventListener("orientationchange", () => {
  window.setTimeout(() => engine.resize(), 180);
});

// 画布快捷按钮：回出生点、循环切昼夜
byId("btnHudRespawn").addEventListener("click", () => {
  engine.respawnAtOrigin();
  showToast("已传送回出生点", 1600);
});

const TIME_CYCLE: ReadonlyArray<"morning" | "noon" | "sunset" | "night"> = [
  "morning",
  "noon",
  "sunset",
  "night",
];
let timeCycleIdx = 1;
byId("btnHudTimeCycle").addEventListener("click", () => {
  timeCycleIdx = (timeCycleIdx + 1) % TIME_CYCLE.length;
  const preset = TIME_CYCLE[timeCycleIdx]!;
  engine.sky.setPreset(preset);
  showToast(`时间已切换：${engine.sky.getTimeLabel()}`, 1500);
});

// 新建世界弹窗
function openCreateModal(): void {
  createModal.hidden = false;
  syncModalBlockState();
  optById<HTMLInputElement>("inputNewWorldName")?.focus();
}

function closeCreateModal(): void {
  createModal.hidden = true;
  syncModalBlockState();
}

byId("btnCloseCreateModal").addEventListener("click", closeCreateModal);
byId("btnCancelCreate").addEventListener("click", closeCreateModal);
createModal.addEventListener("click", (e) => {
  if (e.target === createModal) closeCreateModal();
});

byId<HTMLFormElement>("voxelCreateForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const nameInput = byId<HTMLInputElement>("inputNewWorldName");
  const seedInput = byId<HTMLInputElement>("inputNewWorldSeed");
  const submitBtn = byId<HTMLButtonElement>("btnSubmitCreate");
  const name = nameInput.value.trim();
  if (!name) return;

  submitBtn.disabled = true;
  try {
    const created = await cloudSync.createWorld(name, seedInput.value);
    nameInput.value = "";
    seedInput.value = "";
    closeCreateModal();
    await cloudSync.loadWorld(created.id);
    showToast(`已创建新世界「${created.name}」`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : "创建世界失败");
  } finally {
    submitBtn.disabled = false;
  }
});

// 设置与管理员弹窗
function openSettingsModal(): void {
  const world = cloudSync.getWorld();
  if (world) updateWorldMetaDisplay(world);
  refreshAdminUi(cloudSync.getIsAdmin());
  settingsModal.hidden = false;
  syncModalBlockState();
}

function closeSettingsModal(): void {
  settingsModal.hidden = true;
  syncModalBlockState();
}

byId("btnCloseSettingsModal").addEventListener("click", closeSettingsModal);
settingsModal.addEventListener("click", (e) => {
  if (e.target === settingsModal) closeSettingsModal();
});

radiusInput?.addEventListener("input", () => {
  const val = Number(radiusInput.value);
  engine.setRenderRadius(val);
  if (radiusValEl) radiusValEl.textContent = String(val);
});

settingsModal.addEventListener("click", (e) => {
  const presetBtn = (e.target as HTMLElement).closest<HTMLElement>("[data-time-preset]");
  if (!presetBtn) return;
  const preset = presetBtn.dataset.timePreset as "morning" | "noon" | "sunset" | "night";
  engine.sky.setPreset(preset);
  showToast(`已切换至 ${engine.sky.getTimeLabel()}`, 1500);
});

const btnToggleTimePause = byId<HTMLButtonElement>("btnToggleTimePause");
btnToggleTimePause.addEventListener("click", () => {
  engine.sky.paused = !engine.sky.paused;
  btnToggleTimePause.textContent = engine.sky.paused ? "恢复流动" : "暂停流动";
});

// 导出当前世界 JSON 蓝图
byId("btnExportWorldJson").addEventListener("click", () => {
  const world = cloudSync.getWorld();
  const blocks: Array<{ x: number; y: number; z: number; blockId: number }> = [];
  for (const [k, blockId] of engine.world.deltas) {
    const parts = k.split(",");
    blocks.push({
      x: Number(parts[0]),
      y: Number(parts[1]),
      z: Number(parts[2]),
      blockId,
    });
  }
  const payload = {
    schema: "cenj-voxel-world-v1",
    exportedAt: new Date().toISOString(),
    world: world ?? { id: DEFAULT_WORLD_ID, name: "公共绿洲", seed: engine.world.seed },
    blocks,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `voxel-${world?.id || "world"}-${Date.now()}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
  showToast(`已导出 ${blocks.length} 个改造方块备份`);
});

// 管理员解锁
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
    await cloudSync.refreshWorldList();
    refreshAdminUi(true);
    showToast("管理员权限已解锁");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "密码校验失败");
  }
});

byId("btnAdminToggleLock").addEventListener("click", async () => {
  const world = cloudSync.getWorld();
  if (!world) return;
  try {
    const updated = await cloudSync.toggleLock(!world.is_locked);
    updateWorldMetaDisplay(updated);
    showToast(updated.is_locked ? "已锁定为只读展览模式" : "已重新开放公共建造");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "操作失败");
  }
});

byId("btnAdminResetSameSeed").addEventListener("click", async () => {
  if (!window.confirm("确定清空当前世界的所有玩家改造方块（保留原地形）？")) return;
  try {
    await cloudSync.resetCurrentWorld();
    closeSettingsModal();
    showToast("已重置世界方块");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "重置失败");
  }
});

byId("btnAdminResetNewSeed").addEventListener("click", async () => {
  const seedInput = window.prompt("输入新种子（留空将随机生成新地形）：", "");
  if (seedInput === null) return;
  const randomSeed = seedInput.trim() || String(Math.floor(Math.random() * 900000000) + 100000);
  try {
    await cloudSync.resetCurrentWorld(randomSeed);
    closeSettingsModal();
    showToast(`已使用新种子 ${randomSeed} 重开世界`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : "重开失败");
  }
});

byId("btnAdminDeleteWorld").addEventListener("click", async () => {
  const world = cloudSync.getWorld();
  if (!world || world.id === DEFAULT_WORLD_ID) return;
  if (!window.confirm(`确定永久删除世界「${world.name}」吗？此操作不可撤销。`)) return;
  try {
    await cloudSync.deleteWorld(world.id);
    closeSettingsModal();
    await cloudSync.loadWorld(DEFAULT_WORLD_ID);
    showToast("世界已删除，已回到公共绿洲");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "删除失败");
  }
});

// Esc 关闭弹窗或退出 CSS 沉浸全屏
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!inventoryModal.hidden) closeInventoryModal();
    else if (!createModal.hidden) closeCreateModal();
    else if (!settingsModal.hidden) closeSettingsModal();
    else if (startOverlay.hidden) openPause();
    else if (cssFullscreen && !controls.isPointerLocked()) {
      void exitFullscreen();
    }
  }
});

window.addEventListener("pagehide", (event) => {
  if (event.persisted) return;
  controls.destroy();
  cloudSync.destroy();
  engine.dispose();
});
