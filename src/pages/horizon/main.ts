/**
 * 地平线（Horizon）— 多赛道 × 多实车竞赛主控制器
 *
 * - 支持双赛道（01 暮光湖环线 / 02 潮汐海岸）与五款车型按需加载切换
 * - 支持 URL 直达（?track=tidal_coast&model=cape_gt），未指定时无缝兼容旧版 cenj_horizon_garage_v2
 * - 透视展台式车库（低角度 3D 实车预览 + 赛道闭合轮廓 + 车型/调校自由组合 + 失败保留旧车重试入口 + 直接发车）
 * - 动态检查点顺序防作弊校验、分图版本化幽灵车追逐与 Cloudflare D1 分图排行榜
 */

import { initAppShell } from "@/core/shell";
import { getStorageItem, setStorageItem } from "@/core/storage";
import { showToast } from "@/core/toast";
import type {
  HorizonCarId,
  HorizonCategory,
  HorizonLeaderboardsMap,
  HorizonModelId,
  HorizonTrackId,
} from "@shared/types";
import { HorizonAudioEngine } from "./audio";
import {
  HORIZON_CARS,
  HORIZON_MODELS,
  HORIZON_PAINTS,
  HORIZON_RIMS,
  formatCarComboBadge,
  getCarSpec,
  getVehicleModelSpec,
  isValidModelId,
  normalizeModelId,
  resolveEffectiveCarSpec,
} from "./cars";
import { HorizonCanvasHud, type HudBanner, buildTrackOutlineSvgPath } from "./hud";
import {
  emptyLeaderboards,
  fetchHorizonLeaderboards,
  formatHorizonScore,
  formatLapTimeMs,
  getDriverNickname,
  loadBestGhost,
  loadDiscoveredLandmarks,
  loadGaragePrefs,
  loadLocalBests,
  saveBestGhost,
  saveDiscoveredLandmarks,
  saveDriverNickname,
  saveGaragePrefs,
  saveLocalBest,
  submitHorizonScore,
} from "./leaderboard";
import {
  type GhostFrame,
  type GhostRun,
  type VehicleInput,
  computeGhostDeltaMs,
  createInitialVehicleState,
  resetVehicleToRoad,
  sampleGhostAtTime,
  stepVehiclePhysics,
  teleportVehicle,
} from "./physics";
import { AdaptiveQuality, CheckpointProgress, RaceClock, STEP_MS } from "./race";
import { HorizonScene } from "./scene";
import {
  HORIZON_TRACKS,
  type HorizonTrackData,
  getHorizonTrack,
  isValidTrackId,
} from "./world-data";

function byId<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function initHorizonPage(): void {
  initAppShell({ activePage: "horizon" });

  const viewportEl = byId<HTMLElement>("horizonViewport");
  const hudCanvas = byId<HTMLCanvasElement>("hzHudCanvas");
  if (!viewportEl || !hudCanvas) return;
  const viewport: HTMLElement = viewportEl;

  // 解析本地存档 + 可选 URL 参数直达（?track=tidal_coast&model=cape_gt）
  const garagePrefs = loadGaragePrefs();
  const params = new URLSearchParams(window.location.search);
  const urlTrack = params.get("track");
  const urlModel = params.get("model");

  let currentTrack: HorizonTrackData = getHorizonTrack(
    isValidTrackId(urlTrack) ? urlTrack : garagePrefs.trackId,
  );
  let currentModelId: HorizonModelId = isValidModelId(urlModel) ? urlModel : garagePrefs.modelId;
  let currentCar = getCarSpec(garagePrefs.carId);
  let currentPaint = garagePrefs.paintHex || getVehicleModelSpec(currentModelId).defaultPaint;
  let currentRim = garagePrefs.rimHex || getVehicleModelSpec(currentModelId).defaultRim;
  let effectiveCar = resolveEffectiveCarSpec(currentCar.id, currentModelId);

  let loadingModelId: HorizonModelId | null = null;
  let failedModelId: HorizonModelId | null = null;

  const scene = new HorizonScene(viewport, currentPaint, currentRim, currentTrack, currentModelId);
  const hud = new HorizonCanvasHud(hudCanvas, currentTrack);
  const audio = new HorizonAudioEngine();
  const vehicle = createInitialVehicleState(currentTrack);

  let discoveredLandmarks = loadDiscoveredLandmarks(currentTrack.id);
  const leaderboardsByTrack: Record<HorizonTrackId, HorizonLeaderboardsMap> = {
    twilight_lake: emptyLeaderboards(),
    tidal_coast: emptyLeaderboards(),
  };
  let activeLbTrackId: HorizonTrackId = currentTrack.id;
  let activeLbTab: HorizonCategory = "lap_time";
  let localBests = loadLocalBests(currentTrack.id);
  let bestGhost: GhostRun | null = loadBestGhost(currentTrack.id);

  // 核心模式与圈速状态
  let mode: "time_trial" | "free_roam" = "time_trial";
  let paused = true;
  let booted = false;
  const clock = new RaceClock();
  const checkpoints = new CheckpointProgress(currentTrack);
  let menu: "intro" | "pause" | "finished" = "intro";
  let result = "";
  let showcase = 1;
  let transition = 0;
  let modalFromDriving = false;
  const previous = { ...vehicle };
  const visual = { ...vehicle };
  let alpha = 0;
  let lapElapsedMs = 0;

  let recordingFrames: GhostFrame[] = [];
  let lastGhostRecordMs = -999;
  const speedTrapCooldown = new Map<string, number>();

  // 键盘与触屏输入
  const keys = new Set<string>();
  const touchState = {
    left: false,
    right: false,
    gas: false,
    brake: false,
    drift: false,
    nitro: false,
  };
  const isTouchDevice = "ontouchstart" in window || navigator.maxTouchPoints > 0;

  // DOM 缓存
  const bootOverlay = byId<HTMLElement>("hzBootOverlay");
  const bootStatus = byId<HTMLElement>("hzBootStatus");
  const startOverlay = byId<HTMLElement>("hzStartOverlay");
  const speedVignette = byId<HTMLElement>("hzSpeedVignette");
  const touchHud = byId<HTMLElement>("hzTouchHud");
  const garageModal = byId<HTMLElement>("hzGarageModal");
  const retryModelBtn = byId<HTMLButtonElement>("btnRetryModelLoad");

  const btnHudAudio = byId<HTMLButtonElement>("btnHudAudio");
  const btnHzFullscreen = byId<HTMLButtonElement>("btnHzFullscreen");
  const nicknameInput = byId<HTMLInputElement>("hzNicknameInput");

  const countdown = byId("hzCountdown");
  const pauseButton = byId("btnHudPause");
  const adaptive = new AdaptiveQuality(isTouchDevice);
  const tiers = ["自动", "低", "中", "高"];
  const prefix = "cenj_horizon_";
  let quality = Number(getStorageItem(`${prefix}quality`));
  if (!Number.isInteger(quality) || !tiers[quality]) quality = 0;
  let assist = getStorageItem(`${prefix}assist`) !== "0";
  let ghostEnabled = getStorageItem(`${prefix}ghost`) !== "0";
  audio.setMuted(getStorageItem(`${prefix}mute`) === "1");

  function label(id: string, message: string) {
    const el = byId(id);
    if (el) el.textContent = message;
  }

  function persistGaragePrefs(): void {
    saveGaragePrefs({
      trackId: currentTrack.id,
      modelId: currentModelId,
      carId: currentCar.id,
      paintHex: currentPaint,
      rimHex: currentRim,
    });
    try {
      const nextUrl = new URL(window.location.href);
      if (
        nextUrl.searchParams.has("track") ||
        nextUrl.searchParams.has("model") ||
        currentTrack.id !== "twilight_lake" ||
        currentModelId !== "ferrari_458"
      ) {
        nextUrl.searchParams.set("track", currentTrack.id);
        nextUrl.searchParams.set("model", currentModelId);
        window.history.replaceState(
          null,
          "",
          `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`,
        );
      }
    } catch {
      // 浏览器限制 history 时，仍保留本地选择。
    }
  }

  function refreshPreferences() {
    label("btnQuality", `画质 · ${tiers[quality]}`);
    label("btnAssist", `辅助转向 · ${assist ? "开" : "关"}`);
    label("btnGhost", `幽灵车 · ${ghostEnabled ? "开" : "关"}`);
    label("btnHudAudio", `音效 · ${audio.isMuted() ? "关" : "开"}`);
  }

  function applyQuality() {
    scene.setQuality(quality === 0 ? adaptive.level : quality - 1);
  }
  refreshPreferences();
  applyQuality();

  byId("btnQuality")?.addEventListener("click", () => {
    quality = (quality + 1) % tiers.length;
    setStorageItem(`${prefix}quality`, String(quality));
    applyQuality();
    refreshPreferences();
  });
  byId("btnAssist")?.addEventListener("click", () => {
    assist = !assist;
    setStorageItem(`${prefix}assist`, assist ? "1" : "0");
    refreshPreferences();
  });
  byId("btnGhost")?.addEventListener("click", () => {
    ghostEnabled = !ghostEnabled;
    setStorageItem(`${prefix}ghost`, ghostEnabled ? "1" : "0");
    refreshPreferences();
  });

  function refreshPaint() {
    for (const btn of document.querySelectorAll<HTMLButtonElement>("#hzLivery button")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.color === currentPaint));
    }
  }

  for (const paint of HORIZON_PAINTS) {
    const button = document.createElement("button");
    button.dataset.color = paint.hex;
    button.title = paint.name;
    button.setAttribute("aria-label", paint.name);
    button.style.backgroundColor = paint.hex;
    button.addEventListener("click", () => {
      currentPaint = paint.hex;
      scene.updateCarAppearance(currentPaint, currentRim);
      persistGaragePrefs();
      refreshPaint();
    });
    byId("hzLivery")?.append(button);
  }
  refreshPaint();

  function formatTrackKm(track: HorizonTrackData): string {
    return `${(track.totalLength / 1000).toFixed(2)} KM`;
  }

  function refreshStageHeader(): void {
    const modelSpec = getVehicleModelSpec(currentModelId);
    byId("hzLivery")?.toggleAttribute("hidden", Boolean(modelSpec.fixedLivery));
    byId("hzCustomLivery")?.toggleAttribute("hidden", Boolean(modelSpec.fixedLivery));
    const combo = formatCarComboBadge(currentCar.id, currentModelId);
    label("hzMastBadge", `HORIZON  /  ${currentTrack.numberBadge}`);
    label("hzKickerText", currentTrack.kicker);
    label("hzActiveCombo", combo.shortBadge);
    label("hzBest", localBests.lap_time ? formatLapTimeMs(localBests.lap_time) : "--:--.---");

    const stageInfo = byId("hzGarageStageInfo");
    if (stageInfo) {
      const loadNote = loadingModelId
        ? ` · 正在加载 ${getVehicleModelSpec(loadingModelId).shortName}…`
        : "";
      stageInfo.textContent = `${currentTrack.name} · ${modelSpec.name} · ${currentCar.tuningName}${loadNote}`;
    }
    if (retryModelBtn) {
      retryModelBtn.hidden = failedModelId === null;
    }

    if (menu === "intro") {
      const titleEl = byId("hzTitle");
      if (titleEl) {
        titleEl.innerHTML = `地平线 <em>/</em> ${escapeHtml(currentTrack.name)}`;
      }
      const statsEl = byId("hzStats");
      if (statsEl) {
        statsEl.innerHTML = `<b>${formatTrackKm(currentTrack)}</b> · ${currentTrack.sectors.length} 赛段 · 金牌 ${formatLapTimeMs(currentTrack.medalTargets.gold)}`;
      }
      label("btnStartRace", "开始挑战  →");
    }

    renderQuickSwitchers();
  }

  function renderQuickSwitchers(): void {
    const trackWrap = byId("hzQuickTracks");
    if (trackWrap) {
      trackWrap.innerHTML = HORIZON_TRACKS.map((t) => {
        const pressed = t.id === currentTrack.id;
        const badge = t.isNew ? '<span class="hz-new-pill">NEW</span>' : "";
        return `<button type="button" class="hz-quick-pill" data-quick-track="${t.id}" aria-pressed="${pressed}">${escapeHtml(t.numberBadge)} ${escapeHtml(t.name)} ${badge}</button>`;
      }).join("");
      for (const btn of trackWrap.querySelectorAll<HTMLButtonElement>("[data-quick-track]")) {
        btn.addEventListener("click", () => {
          const nextId = btn.dataset.quickTrack as HorizonTrackId;
          switchTrack(nextId);
        });
      }
    }

    const modelWrap = byId("hzQuickModels");
    if (modelWrap) {
      modelWrap.innerHTML = HORIZON_MODELS.map((m) => {
        const pressed = m.id === currentModelId;
        const badge = m.isNew ? '<span class="hz-new-pill">NEW</span>' : "";
        return `<button type="button" class="hz-quick-pill" data-quick-model="${m.id}" aria-pressed="${pressed}">${escapeHtml(m.shortName)} ${badge}</button>`;
      }).join("");
      for (const btn of modelWrap.querySelectorAll<HTMLButtonElement>("[data-quick-model]")) {
        btn.addEventListener("click", () => {
          const nextModel = btn.dataset.quickModel as HorizonModelId;
          void selectVehicleModel(nextModel);
        });
      }
    }
  }

  /**
   * 切换赛道：清理旧比赛计时与场景资源，按新赛道初始化车辆、检查点、小地图、本地成绩与幽灵车记录
   */
  function switchTrack(nextTrackId: HorizonTrackId): void {
    const nextTrack = getHorizonTrack(nextTrackId);
    if (nextTrack.id === currentTrack.id) return;

    const wasMidSession = modalFromDriving || menu === "pause";
    currentTrack = nextTrack;
    activeLbTrackId = nextTrack.id;

    // 结束旧比赛并重置车辆、计时器、检查点、测速冷却与幽灵录制
    modalFromDriving = false;
    menu = "intro";
    showcase = 1;
    transition = 0;
    lapElapsedMs = 0;
    clock.reset(performance.now());
    checkpoints.setTrack(currentTrack);
    recordingFrames = [];
    lastGhostRecordMs = -999;
    speedTrapCooldown.clear();
    activeBanner = null;

    Object.assign(vehicle, createInitialVehicleState(currentTrack));
    Object.assign(previous, vehicle);
    Object.assign(visual, vehicle);

    // 切换该图独立的本地存档、打卡地标与版本化幽灵车
    localBests = loadLocalBests(currentTrack.id);
    bestGhost = loadBestGhost(currentTrack.id);
    discoveredLandmarks = loadDiscoveredLandmarks(currentTrack.id);

    // 同步 Three.js 场景与 HUD 小地图包围盒
    scene.setTrack(currentTrack);
    hud.setTrack(currentTrack);
    persistGaragePrefs();
    if (isGarageOpen()) renderGarageModal();
    else showMenu("intro");
    void refreshLeaderboards(currentTrack.id);

    showToast(
      wasMidSession
        ? `已结束上一局并切换至「${currentTrack.name}」发车区`
        : `已切换赛道：${currentTrack.name}（${formatTrackKm(currentTrack)}）`,
    );
  }

  /**
   * 按需切换实车 GLB（支持快速连点只保留最后选中项，加载失败保留可驾驶旧车并提供重试按钮）
   */
  async function selectVehicleModel(nextModelId: HorizonModelId): Promise<void> {
    if (loadingModelId === nextModelId) return;
    const changeModel = currentModelId !== nextModelId;
    loadingModelId = nextModelId;
    failedModelId = null;
    refreshStageHeader();
    if (!garageModal?.hidden) renderGarageModal();

    const res = await scene.loadVehicleModel(nextModelId);
    if (res.superseded) {
      return;
    }

    loadingModelId = null;
    if (!res.ok) {
      failedModelId = nextModelId;
      refreshStageHeader();
      if (!garageModal?.hidden) renderGarageModal();
      showToast(`加载「${getVehicleModelSpec(nextModelId).name}」失败，已保留当前可驾驶车辆`);
      return;
    }

    if (!changeModel) {
      refreshStageHeader();
      if (isGarageOpen()) renderGarageModal();
      return;
    }

    currentModelId = nextModelId;
    effectiveCar = resolveEffectiveCarSpec(currentCar.id, currentModelId);

    // 若在暂停的计时赛中途换车，为保证成绩公平，重置到当前赛道起点开启新圈
    if (modalFromDriving || menu === "pause") {
      modalFromDriving = false;
      menu = "intro";
      showcase = 1;
      transition = 0;
      lapElapsedMs = 0;
      clock.reset(performance.now());
      checkpoints.reset();
      recordingFrames = [];
      lastGhostRecordMs = -999;
      Object.assign(vehicle, createInitialVehicleState(currentTrack));
      Object.assign(previous, vehicle);
      Object.assign(visual, vehicle);
      scene.resetCameraSnap();
    }

    persistGaragePrefs();
    if (isGarageOpen()) renderGarageModal();
    else if (!hasOpenModal()) showMenu(menu);
    showToast(`已切换实车：${getVehicleModelSpec(currentModelId).name}`);
  }

  retryModelBtn?.addEventListener("click", () => {
    if (failedModelId) {
      void selectVehicleModel(failedModelId);
    }
  });

  let activeBanner: HudBanner | null = null;
  function showBanner(
    eyebrow: string,
    title: string,
    subtitle: string,
    accent = "#c1fc34",
    durationMs = 2800,
  ): void {
    activeBanner = {
      eyebrow,
      title,
      subtitle,
      accent,
      expiresAt: performance.now() + durationMs,
    };
  }

  function resizeAll(): void {
    scene.resize();
    hud.resize(
      viewport.clientWidth || window.innerWidth,
      viewport.clientHeight || window.innerHeight,
    );
  }
  resizeAll();

  // 异步同步指定赛道的 D1 排行榜
  async function refreshLeaderboards(trackId: HorizonTrackId = activeLbTrackId): Promise<void> {
    const res = await fetchHorizonLeaderboards(trackId);
    leaderboardsByTrack[trackId] = res.leaderboards;
    renderLeaderboardModal();
  }

  async function recordChallengeScore(category: HorizonCategory, score: number): Promise<void> {
    const trackId = currentTrack.id;
    const localRes = saveLocalBest(category, score, trackId);
    localBests = localRes.bests;

    const resp = await submitHorizonScore(category, score, currentCar.id, trackId, currentModelId);
    if (resp && resp.status === "ok") {
      leaderboardsByTrack[trackId] = resp.leaderboards;
      if (resp.isNewRecord) {
        audio.playChime("record");
        showToast(
          `🏆 ${currentTrack.name}全站新纪录！${formatHorizonScore(category, score)}（第 1 名）`,
        );
      } else if (resp.rank !== null && resp.rank <= 10) {
        showToast(
          `登上${currentTrack.name}第 ${resp.rank} 名：${formatHorizonScore(category, score)}`,
        );
      }
      renderLeaderboardModal();
    } else if (localRes.updated) {
      showToast(`刷新${currentTrack.name}本地最佳：${formatHorizonScore(category, score)}`);
    }
  }

  // 弹窗与展台管理
  const modalIds = ["hzGarageModal", "hzTeleportModal", "hzLeaderboardModal"];

  function isGarageOpen(): boolean {
    return garageModal !== null && !garageModal.hidden;
  }

  function closeAllModals(): void {
    for (const id of modalIds) {
      const el = byId(id);
      if (el) el.hidden = true;
    }
  }

  function hasOpenModal(): boolean {
    return modalIds.some((id) => {
      const el = byId(id);
      return el !== null && !el.hidden;
    });
  }

  function setPaused(value: boolean) {
    paused = value;
    if (touchHud) touchHud.hidden = value || !isTouchDevice;
    if (pauseButton) pauseButton.hidden = value;
    hudCanvas?.toggleAttribute("hidden", value);
    if (value) {
      keys.clear();
      for (const key of Object.keys(touchState) as (keyof typeof touchState)[])
        touchState[key] = false;
      for (const btn of document.querySelectorAll(".hz-touch-btn")) btn.classList.remove("pressed");
      if (countdown) countdown.hidden = true;
      audio.silence();
    }
  }

  function openModal(id: string): void {
    if (!hasOpenModal()) modalFromDriving = !paused;
    closeAllModals();
    if (startOverlay) startOverlay.hidden = true;
    const modal = byId(id);
    if (modal) {
      modal.hidden = false;
      setPaused(true);
    }
    if (id === "hzGarageModal") renderGarageModal();
    if (id === "hzTeleportModal") renderTeleportModal();
    if (id === "hzLeaderboardModal") {
      activeLbTrackId = currentTrack.id;
      renderLeaderboardModal();
    }
  }

  function waitingForModel(): boolean {
    if (!loadingModelId) return false;
    showToast(`正在加载${getVehicleModelSpec(loadingModelId).name}，请稍后发车`);
    return true;
  }

  function dismissModal() {
    if (modalFromDriving && loadingModelId) showMenu("pause");
    else if (modalFromDriving) resumeDriving();
    else showMenu(menu);
  }

  function resumeDriving() {
    if (waitingForModel()) return;
    closeAllModals();
    void scene.setGhostModel(
      mode === "time_trial" && ghostEnabled && bestGhost
        ? normalizeModelId(bestGhost.modelId)
        : null,
    );
    if (startOverlay) startOverlay.hidden = true;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setPaused(false);
    clock.resume(performance.now());
    audio.unlock();
  }

  function showMenu(kind: typeof menu) {
    menu = kind;
    closeAllModals();
    setPaused(true);
    if (startOverlay) {
      startOverlay.hidden = false;
      startOverlay.classList.toggle("intro", kind === "intro");
    }
    byId("btnContinue")?.toggleAttribute("hidden", kind !== "pause");
    refreshStageHeader();
    refreshPaint();
    if (kind !== "intro") {
      label("hzTitle", kind === "finished" ? `冲线 · ${formatLapTimeMs(lapElapsedMs)}` : "已暂停");
      label(
        "hzStats",
        kind === "finished"
          ? result
          : mode === "time_trial"
            ? `${currentTrack.name} · 计时赛 / ${formatLapTimeMs(lapElapsedMs)}`
            : `${currentTrack.name} · 自由漫游`,
      );
      label("btnStartRace", kind === "finished" ? "再跑一圈  →" : "重新挑战");
    }
  }

  function startTimeTrial() {
    if (waitingForModel()) return;
    const comingFromStage = (menu === "intro" && paused && showcase > 0) || isGarageOpen();
    modalFromDriving = false;
    mode = "time_trial";
    Object.assign(vehicle, createInitialVehicleState(currentTrack));
    Object.assign(previous, vehicle);
    Object.assign(visual, vehicle);
    scene.resetCameraSnap();
    activeBanner = null;
    checkpoints.setTrack(currentTrack);
    recordingFrames = [];
    lastGhostRecordMs = -999;
    lapElapsedMs = 0;
    transition = comingFromStage ? 1 : 0;
    clock.reset(performance.now(), 3000);
    resumeDriving();
    audio.playChime("checkpoint");
  }

  function startFreeRoam(preserveCurrentPosition = false) {
    if (waitingForModel()) return;
    const comingFromStage = (menu === "intro" && paused && showcase > 0) || isGarageOpen();
    modalFromDriving = false;
    mode = "free_roam";
    if (!preserveCurrentPosition && menu === "intro") {
      Object.assign(vehicle, createInitialVehicleState(currentTrack));
    }
    transition = comingFromStage ? 1 : 0;
    clock.reset(performance.now());
    lapElapsedMs = 0;
    activeBanner = null;
    Object.assign(previous, vehicle);
    Object.assign(visual, vehicle);
    resumeDriving();
  }

  function renderGarageModal(): void {
    const modelSpec = getVehicleModelSpec(currentModelId);
    label("hzGarageEyebrow", `GARAGE · ${currentTrack.kicker} · ${modelSpec.name.toUpperCase()}`);
    refreshStageHeader();

    // 1. 赛道卡片（含闭合 SVG 路线轮廓图、里程、赛段数与金牌用时）
    const trackGrid = byId("hzTrackGrid");
    if (trackGrid) {
      trackGrid.innerHTML = HORIZON_TRACKS.map((track) => {
        const active = track.id === currentTrack.id ? " active" : "";
        const outline = buildTrackOutlineSvgPath(track, 126, 72, 10);
        const newPill = track.isNew ? '<span class="hz-new-pill">NEW</span>' : "";
        const strokeColor = track.id === currentTrack.id ? "#c1fc34" : "#cbd5e1";
        return `
          <button type="button" class="hz-track-card${active}" data-track-id="${track.id}">
            <div class="hz-track-card-head">
              <span class="hz-track-num">TRACK ${escapeHtml(track.numberBadge)} · ${escapeHtml(track.atmosphereTag)}</span>
              ${newPill}
            </div>
            <div class="hz-track-svg-wrap" aria-hidden="true">
              <svg class="hz-track-svg" viewBox="0 0 126 72" fill="none">
                <path d="${outline.pathD}" stroke="${strokeColor}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>
                <circle cx="${outline.startX}" cy="${outline.startY}" r="3.4" fill="#38f2ff" stroke="#08111d" stroke-width="1.2"/>
              </svg>
            </div>
            <div class="hz-track-name">${escapeHtml(track.name)}</div>
            <div class="hz-track-meta">${formatTrackKm(track)} · ${track.sectors.length} 赛段 · 金牌 ${formatLapTimeMs(track.medalTargets.gold)}</div>
            <div class="hz-track-sub">${escapeHtml(track.subtitle)}</div>
          </button>
        `;
      }).join("");

      for (const btn of trackGrid.querySelectorAll<HTMLButtonElement>("[data-track-id]")) {
        btn.addEventListener("click", () => {
          const nextTrackId = btn.dataset.trackId as HorizonTrackId;
          switchTrack(nextTrackId);
        });
      }
    }

    // 2. 实车模型卡片
    const modelGrid = byId("hzModelGrid");
    if (modelGrid) {
      modelGrid.innerHTML = HORIZON_MODELS.map((m) => {
        const isActive = m.id === currentModelId ? " active" : "";
        const isLoading = m.id === loadingModelId ? " loading" : "";
        const badge =
          m.id === loadingModelId
            ? '<span class="hz-new-pill">加载中…</span>'
            : m.id === failedModelId
              ? '<span class="hz-new-pill" style="background:#ff3b5c;color:#fff">点击重试</span>'
              : m.isNew
                ? '<span class="hz-new-pill">NEW</span>'
                : "";
        return `
          <button type="button" class="hz-model-card${isActive}${isLoading}" data-model-id="${m.id}">
            <div class="hz-model-top">
              <span class="hz-model-name">${escapeHtml(m.shortName)}</span>
              ${badge}
            </div>
            <div class="hz-model-cat">${escapeHtml(m.categoryTag)}</div>
            <div class="hz-model-trait">${escapeHtml(m.traitSummary)}</div>
          </button>
        `;
      }).join("");

      for (const btn of modelGrid.querySelectorAll<HTMLButtonElement>("[data-model-id]")) {
        btn.addEventListener("click", () => {
          const nextModelId = btn.dataset.modelId as HorizonModelId;
          void selectVehicleModel(nextModelId);
        });
      }
    }

    // 3. 四套性能调校卡片（实时叠加当前实车的性格修正评分）
    const carGrid = byId("hzCarGrid");
    if (carGrid) {
      carGrid.innerHTML = HORIZON_CARS.map((car) => {
        const active = car.id === currentCar.id ? " active" : "";
        const combined = resolveEffectiveCarSpec(car.id, currentModelId);
        const displayTitle = `${modelSpec.shortName} · ${car.tuningName}`;
        return `
          <button type="button" class="hz-car-card${active}" data-car-id="${car.id}">
            <div class="hz-car-card-top">
              <span class="hz-car-card-name">${escapeHtml(displayTitle)}</span>
              <span class="hz-car-card-tag">${escapeHtml(car.tag)}</span>
            </div>
            <div class="hz-car-card-sub">${escapeHtml(car.subtitle)}</div>
            <div class="hz-car-stats">
              <div class="hz-stat-row"><span>极速</span><div class="hz-stat-track"><div class="hz-stat-fill" style="width:${combined.stats.speed}%"></div></div><span>${combined.stats.speed}</span></div>
              <div class="hz-stat-row"><span>加速</span><div class="hz-stat-track"><div class="hz-stat-fill" style="width:${combined.stats.accel}%"></div></div><span>${combined.stats.accel}</span></div>
              <div class="hz-stat-row"><span>抓地</span><div class="hz-stat-track"><div class="hz-stat-fill" style="width:${combined.stats.grip}%"></div></div><span>${combined.stats.grip}</span></div>
              <div class="hz-stat-row"><span>漂移</span><div class="hz-stat-track"><div class="hz-stat-fill" style="width:${combined.stats.drift}%"></div></div><span>${combined.stats.drift}</span></div>
            </div>
          </button>
        `;
      }).join("");

      for (const btn of carGrid.querySelectorAll<HTMLButtonElement>("[data-car-id]")) {
        btn.addEventListener("click", () => {
          const nextId = btn.dataset.carId as HorizonCarId;
          currentCar = getCarSpec(nextId);
          effectiveCar = resolveEffectiveCarSpec(currentCar.id, currentModelId);
          persistGaragePrefs();
          renderGarageModal();
          showToast(`已切换调校：${modelSpec.shortName} · ${currentCar.tuningName}`);
        });
      }
    }

    // 4. 金属清漆车漆与锻造轮毂配色
    const paintList = byId("hzPaintList");
    if (paintList) {
      paintList.innerHTML = HORIZON_PAINTS.map((p) => {
        const active = p.hex.toLowerCase() === currentPaint.toLowerCase() ? " active" : "";
        return `<button type="button" class="hz-swatch-btn${active}" style="background:${p.hex}" title="${escapeHtml(p.name)}" data-paint="${p.hex}" aria-label="${escapeHtml(p.name)}"></button>`;
      }).join("");
      for (const btn of paintList.querySelectorAll<HTMLButtonElement>("[data-paint]")) {
        btn.addEventListener("click", () => {
          currentPaint = btn.dataset.paint || currentPaint;
          scene.updateCarAppearance(currentPaint, currentRim);
          persistGaragePrefs();
          refreshPaint();
          renderGarageModal();
        });
      }
    }

    const rimList = byId("hzRimList");
    if (rimList) {
      rimList.innerHTML = HORIZON_RIMS.map((r) => {
        const active = r.hex.toLowerCase() === currentRim.toLowerCase() ? " active" : "";
        return `<button type="button" class="hz-swatch-btn${active}" style="background:${r.hex}" title="${escapeHtml(r.name)}" data-rim="${r.hex}" aria-label="${escapeHtml(r.name)}"></button>`;
      }).join("");
      for (const btn of rimList.querySelectorAll<HTMLButtonElement>("[data-rim]")) {
        btn.addEventListener("click", () => {
          currentRim = btn.dataset.rim || currentRim;
          scene.updateCarAppearance(currentPaint, currentRim);
          persistGaragePrefs();
          renderGarageModal();
        });
      }
    }
  }

  // 快速传送与当前赛道风景打卡弹窗
  function renderTeleportModal(): void {
    label("hzTeleportEyebrow", `${currentTrack.kicker} · FAST TRAVEL`);
    label("hzTeleportTitle", `${currentTrack.name} · 风景打卡与快速传送`);
    const listEl = byId("hzLandmarkList");
    if (!listEl) return;
    listEl.innerHTML = currentTrack.landmarks
      .map((lm) => {
        const found = discoveredLandmarks.has(lm.id);
        return `
          <div class="hz-landmark-item">
            <div class="hz-landmark-info">
              <div class="hz-landmark-title">
                <span>${escapeHtml(lm.name)}</span>
                <span class="hz-landmark-badge${found ? "" : " pending"}">${found ? "已打卡" : "未探索"}</span>
              </div>
              <div class="hz-landmark-sub">${escapeHtml(lm.subtitle)}</div>
            </div>
            <button type="button" class="hz-lime-btn small" data-tp-id="${lm.id}">传送至此</button>
          </div>
        `;
      })
      .join("");

    for (const btn of listEl.querySelectorAll<HTMLButtonElement>("[data-tp-id]")) {
      btn.addEventListener("click", () => {
        const lm = currentTrack.landmarks.find((item) => item.id === btn.dataset.tpId);
        if (!lm || waitingForModel()) return;
        teleportVehicle(vehicle, lm.x, lm.z, lm.spawnYaw, currentTrack);
        checkpoints.reset();
        scene.resetCameraSnap();
        startFreeRoam(true);
        showToast(`已传送至 ${lm.name}`);
      });
    }
  }

  // 分图排行榜弹窗（支持在弹窗内自由切换查看暮光湖环线与潮汐海岸榜单）
  function renderLeaderboardModal(): void {
    const viewingTrack = getHorizonTrack(activeLbTrackId);
    const viewingLocalBests =
      viewingTrack.id === currentTrack.id ? localBests : loadLocalBests(viewingTrack.id);
    label("hzLeaderboardTitle", `${viewingTrack.name} · 全站排行榜`);

    const trackSwitchEl = byId("hzLbTrackSwitch");
    if (trackSwitchEl) {
      trackSwitchEl.innerHTML = HORIZON_TRACKS.map((t) => {
        const active = t.id === viewingTrack.id ? " active" : "";
        const pill = t.isNew ? '<span class="hz-new-pill">NEW</span>' : "";
        return `<button type="button" class="hz-lb-track-pill${active}" data-lb-track="${t.id}" role="tab" aria-selected="${t.id === viewingTrack.id}">${escapeHtml(t.numberBadge)} ${escapeHtml(t.name)} ${pill}</button>`;
      }).join("");
      for (const btn of trackSwitchEl.querySelectorAll<HTMLButtonElement>("[data-lb-track]")) {
        btn.addEventListener("click", () => {
          const nextTrackId = btn.dataset.lbTrack as HorizonTrackId;
          activeLbTrackId = nextTrackId;
          renderLeaderboardModal();
          void refreshLeaderboards(nextTrackId);
        });
      }
    }

    if (nicknameInput && document.activeElement !== nicknameInput) {
      nicknameInput.value = getDriverNickname();
    }

    const personalEl = byId("hzPersonalStrip");
    if (personalEl) {
      personalEl.innerHTML = `
        <div class="hz-personal-box">
          <span>本地最佳圈速</span>
          <strong>${escapeHtml(formatHorizonScore("lap_time", viewingLocalBests.lap_time))}</strong>
        </div>
        <div class="hz-personal-box">
          <span>本地最高测速</span>
          <strong>${escapeHtml(formatHorizonScore("speed_trap", viewingLocalBests.speed_trap))}</strong>
        </div>
        <div class="hz-personal-box">
          <span>本地最高漂移链</span>
          <strong>${escapeHtml(formatHorizonScore("drift_score", viewingLocalBests.drift_score))}</strong>
        </div>
      `;
    }

    for (const tabBtn of document.querySelectorAll<HTMLButtonElement>("[data-lb-tab]")) {
      tabBtn.classList.toggle("active", tabBtn.dataset.lbTab === activeLbTab);
    }

    const listEl = byId("hzLeaderboardList");
    if (!listEl) return;
    const rows = leaderboardsByTrack[viewingTrack.id]?.[activeLbTab] || [];
    if (rows.length === 0) {
      listEl.innerHTML = `<div class="hz-lb-empty">暂无全站纪录 · 快去刷出「${escapeHtml(viewingTrack.name)}」第一个榜首成绩吧！</div>`;
      return;
    }

    listEl.innerHTML = rows
      .map((entry, idx) => {
        const combo = formatCarComboBadge(entry.car_id, entry.model_id);
        return `
          <div class="hz-lb-row${idx === 0 ? " top1" : ""}">
            <span class="hz-lb-rank">#${idx + 1}</span>
            <span class="hz-lb-name">${escapeHtml(entry.nickname)}</span>
            <span class="hz-lb-car">${escapeHtml(combo.shortBadge)}</span>
            <span class="hz-lb-score">${escapeHtml(formatHorizonScore(activeLbTab, entry.score))}</span>
          </div>
        `;
      })
      .join("");
  }

  // 全屏逻辑
  function isFullscreenNow(): boolean {
    const doc = document as Document & { webkitFullscreenElement?: Element | null };
    return (
      Boolean(document.fullscreenElement || doc.webkitFullscreenElement) ||
      viewport.classList.contains("is-css-fullscreen")
    );
  }

  function syncFullscreenUI(): void {
    const fs = isFullscreenNow();
    if (btnHzFullscreen) btnHzFullscreen.textContent = fs ? "退全屏" : "全屏";
    resizeAll();
  }

  async function toggleFullscreen(): Promise<void> {
    if (isFullscreenNow()) {
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
        webkitExitFullscreen?: () => Promise<void> | void;
      };
      viewport.classList.remove("is-css-fullscreen");
      try {
        if (document.fullscreenElement && typeof document.exitFullscreen === "function") {
          await document.exitFullscreen();
        } else if (doc.webkitFullscreenElement && typeof doc.webkitExitFullscreen === "function") {
          await doc.webkitExitFullscreen();
        }
      } catch {
        // ignore
      }
    } else {
      const el = viewport as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
      try {
        if (typeof el.requestFullscreen === "function") {
          await el.requestFullscreen();
        } else if (typeof el.webkitRequestFullscreen === "function") {
          await el.webkitRequestFullscreen();
        } else {
          viewport.classList.add("is-css-fullscreen");
        }
      } catch {
        viewport.classList.add("is-css-fullscreen");
      }
    }
    syncFullscreenUI();
  }

  document.addEventListener("fullscreenchange", syncFullscreenUI);
  document.addEventListener("webkitfullscreenchange", syncFullscreenUI);

  // 按钮绑定（主界面 + 车库内直接发车）
  byId("btnStartRace")?.addEventListener("click", () => startTimeTrial());
  byId("btnStartFreeRoam")?.addEventListener("click", () => startFreeRoam());
  byId("btnGarageStartRace")?.addEventListener("click", () => startTimeTrial());
  byId("btnGarageStartRoam")?.addEventListener("click", () => startFreeRoam());
  byId("btnStartGarage")?.addEventListener("click", () => openModal("hzGarageModal"));
  byId("btnStartBoard")?.addEventListener("click", () => {
    openModal("hzLeaderboardModal");
    void refreshLeaderboards(currentTrack.id);
  });

  byId("btnContinue")?.addEventListener("click", resumeDriving);
  byId("btnHzTeleport")?.addEventListener("click", () => openModal("hzTeleportModal"));
  byId("btnHudCam")?.addEventListener("click", () => {
    const cam = scene.cycleCameraMode();
    const camLabel = cam === "chase" ? "追尾远景" : cam === "close" ? "低趴近景" : "引擎盖视角";
    showToast(`视角：${camLabel}`);
  });
  btnHudAudio?.addEventListener("click", () => {
    audio.unlock();
    setStorageItem(`${prefix}mute`, audio.toggleMute() ? "1" : "0");
    refreshPreferences();
  });
  btnHzFullscreen?.addEventListener("click", () => void toggleFullscreen());
  pauseButton?.addEventListener("click", () => showMenu("pause"));
  for (const btn of document.querySelectorAll("[data-close-modal]"))
    btn.addEventListener("click", dismissModal);

  for (const tabBtn of document.querySelectorAll<HTMLButtonElement>("[data-lb-tab]")) {
    tabBtn.addEventListener("click", () => {
      activeLbTab = (tabBtn.dataset.lbTab as HorizonCategory) || "lap_time";
      renderLeaderboardModal();
    });
  }

  byId("btnSaveNickname")?.addEventListener("click", () => {
    const saved = saveDriverNickname(nicknameInput?.value || "");
    if (nicknameInput) nicknameInput.value = saved;
    showToast(`车手代号已保存：${saved}`);
  });

  // 键盘事件
  const DRIVE_KEYS = new Set([
    "KeyW",
    "KeyA",
    "KeyS",
    "KeyD",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Space",
    "ShiftLeft",
    "ShiftRight",
  ]);

  window.addEventListener("keydown", (e) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
      return;
    }
    if (!booted) return;

    if (e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
    if (e.code === "Escape") {
      if (hasOpenModal()) dismissModal();
      else if (!paused) showMenu("pause");
      else if (menu === "pause") resumeDriving();
      return;
    }
    if (
      target?.closest("button,a") &&
      (e.code === "Enter" || e.code === "Space") &&
      (paused || hasOpenModal())
    )
      return;
    if (hasOpenModal()) return;
    if (e.code === "Enter" && paused) {
      if (menu === "pause") resumeDriving();
      else startTimeTrial();
      return;
    }
    if (e.code === "KeyG") {
      e.preventDefault();
      openModal("hzGarageModal");
      return;
    }
    if (e.code === "KeyL") {
      e.preventDefault();
      openModal("hzLeaderboardModal");
      void refreshLeaderboards(currentTrack.id);
      return;
    }
    if (e.code === "KeyT") {
      e.preventDefault();
      if (mode === "time_trial") startFreeRoam();
      else startTimeTrial();
      return;
    }
    if (e.code === "KeyC" && !paused) {
      const cam = scene.cycleCameraMode();
      const camLabel = cam === "chase" ? "追尾远景" : cam === "close" ? "低趴近景" : "引擎盖视角";
      showToast(`视角：${camLabel}`);
      return;
    }
    if (e.code === "KeyR" && !paused) {
      resetVehicleToRoad(vehicle, currentTrack);
      // 复位不允许用于跳检查点刷单圈成绩
      if (mode === "time_trial") {
        checkpoints.invalidateOnReset();
      }
      Object.assign(previous, vehicle);
      Object.assign(visual, vehicle);
      scene.resetCameraSnap();
      showToast("已复位至公路中心线");
      return;
    }
    if (e.code === "KeyM") btnHudAudio?.click();
    if (e.code === "KeyF") void toggleFullscreen();
    if (DRIVE_KEYS.has(e.code)) {
      if (paused && (e.code === "KeyW" || e.code === "ArrowUp")) {
        if (menu === "pause") resumeDriving();
        else startTimeTrial();
      }
      if (!paused) {
        e.preventDefault();
        keys.add(e.code);
      }
    }
  });

  window.addEventListener("keyup", (e) => {
    keys.delete(e.code);
  });

  function pauseOnLeave() {
    if (!paused) showMenu("pause");
    else if (hasOpenModal()) modalFromDriving = false;
  }
  window.addEventListener("blur", pauseOnLeave);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pauseOnLeave();
  });

  // 触屏多指操控
  function bindTouchHold(id: string, prop: keyof typeof touchState): void {
    const btn = byId(id);
    if (!btn) return;
    const onDown = (e: Event) => {
      e.preventDefault();
      audio.unlock();
      if (paused) return;
      if (e instanceof PointerEvent) btn.setPointerCapture(e.pointerId);
      touchState[prop] = true;
      btn.classList.add("pressed");
    };
    const onUp = (e: Event) => {
      e.preventDefault();
      touchState[prop] = false;
      btn.classList.remove("pressed");
    };
    btn.addEventListener("pointerdown", onDown);
    btn.addEventListener("pointerup", onUp);
    btn.addEventListener("pointercancel", onUp);
    btn.addEventListener("lostpointercapture", onUp);
  }

  bindTouchHold("touchLeft", "left");
  bindTouchHold("touchRight", "right");
  bindTouchHold("touchGas", "gas");
  bindTouchHold("touchBrake", "brake");
  bindTouchHold("touchDrift", "drift");
  bindTouchHold("touchNitro", "nitro");

  // 世界事件（测速门 / 打卡点 / 检查点顺序校验与完赛冲线）
  function checkWorldEvents(
    nowMs: number,
    crossedStartLine: boolean,
    crossedStartBackward: boolean,
  ): void {
    // 1. 当前赛道激光测速门
    for (const trap of currentTrack.speedTraps) {
      const lastHit = speedTrapCooldown.get(trap.id) || 0;
      if (nowMs - lastHit < 6000) continue;
      if (
        Math.hypot(vehicle.x - trap.x, vehicle.z - trap.z) < trap.width * 0.55 &&
        vehicle.speedKmh >= 45
      ) {
        speedTrapCooldown.set(trap.id, nowMs);
        audio.playChime("speed_trap");
        showBanner(
          "SPEED TRAP",
          `${vehicle.speedKmh} KM/H`,
          `${trap.name} · 测速挑战`,
          "#38f2ff",
          2600,
        );
        void recordChallengeScore("speed_trap", vehicle.speedKmh);
      }
    }

    // 2. 当前赛道沿线风景打卡点
    const landmarks = currentTrack.landmarks;
    for (const lm of landmarks) {
      if (discoveredLandmarks.has(lm.id)) continue;
      if (Math.hypot(vehicle.x - lm.x, vehicle.z - lm.z) <= lm.radius) {
        discoveredLandmarks.add(lm.id);
        saveDiscoveredLandmarks(discoveredLandmarks, currentTrack.id);
        if (mode === "time_trial" && lapElapsedMs < 2000) continue;
        audio.playChime("discovery");
        showBanner(
          `LANDMARK ${discoveredLandmarks.size} / ${landmarks.length}`,
          lm.name,
          lm.subtitle,
          "#c1fc34",
          3000,
        );
      }
    }

    // 3. 动态检查点 + 赛段顺序冲线结算
    if (
      mode === "time_trial" &&
      checkpoints.step(vehicle, crossedStartLine, crossedStartBackward) &&
      lapElapsedMs >= 15000
    ) {
      const finishedMs = Math.round(lapElapsedMs);
      const targets = currentTrack.medalTargets;
      const medal =
        finishedMs <= targets.gold
          ? "🥇 金牌达成！"
          : finishedMs <= targets.silver
            ? "🥈 银牌达成！"
            : finishedMs <= targets.bronze
              ? "🥉 铜牌达成！"
              : "完赛打卡";

      if (!bestGhost || finishedMs < bestGhost.lapMs) {
        const nextGhost: GhostRun = {
          lapMs: finishedMs,
          trackVersion: currentTrack.version,
          modelId: currentModelId,
          frames: recordingFrames,
        };
        bestGhost = nextGhost;
        saveBestGhost(nextGhost, currentTrack.id, currentModelId);
      }

      audio.playChime("record");
      const old = localBests.lap_time;
      result = `${medal}  /  ${
        old
          ? `${
              (finishedMs < old ? "刷新最佳  −" : "距最佳  +") +
              (Math.abs(finishedMs - old) / 1000).toFixed(3)
            } s`
          : "首次完赛"
      }`;
      void recordChallengeScore("lap_time", finishedMs);
      showMenu("finished");
    }
  }

  // 单一主渲染循环（切图切车全程复用同一 rAF 循环，绝不重复注册渲染循环）
  let lastFrame = performance.now();

  function tick(now: number): void {
    const delta = now - lastFrame;
    const dt = Math.min(0.15, Math.max(0.001, delta / 1000));
    const garageActive = isGarageOpen();
    if (
      quality === 0 &&
      booted &&
      !document.hidden &&
      (!paused || showcase === 1 || garageActive)
    ) {
      const next = adaptive.sample(delta);
      if (next !== undefined) scene.setQuality(next);
    }
    lastFrame = now;

    const input: VehicleInput = {
      throttle: keys.has("KeyW") || keys.has("ArrowUp") || touchState.gas ? 1 : 0,
      brake: keys.has("KeyS") || keys.has("ArrowDown") || touchState.brake ? 1 : 0,
      steer:
        (keys.has("KeyA") || keys.has("ArrowLeft") || touchState.left ? 1 : 0) -
        (keys.has("KeyD") || keys.has("ArrowRight") || touchState.right ? 1 : 0),
      handbrake: keys.has("Space") || touchState.drift,
      nitro: keys.has("ShiftLeft") || keys.has("ShiftRight") || touchState.nitro,
    };

    let ghostPose: GhostFrame | null = null;
    let ghostDeltaMs: number | null = null;

    if (!paused && booted) {
      const remaining = clock.countdown;
      const frame = clock.tick(now);
      alpha = frame.alpha;
      lapElapsedMs = clock.elapsed;
      transition = Math.max(0, transition - Math.max(0, delta) / 1150);
      showcase = transition * transition * (3 - 2 * transition);
      if (remaining > 0 && Math.ceil(remaining / 1000) !== Math.ceil(clock.countdown / 1000))
        audio.playChime(clock.countdown ? "checkpoint" : "bank");
      if (countdown) {
        countdown.hidden = mode !== "time_trial" || lapElapsedMs > 700;
        countdown.textContent = clock.countdown ? String(Math.ceil(clock.countdown / 1000)) : "GO";
      }
      for (let i = 0; i < frame.steps && !paused; i++) {
        Object.assign(previous, vehicle);
        const stepEvents = stepVehiclePhysics(
          vehicle,
          input,
          effectiveCar,
          STEP_MS / 1000,
          assist,
          currentTrack,
        );
        const stamp = lapElapsedMs - (frame.steps - 1 - i + alpha) * STEP_MS;
        if (
          mode === "time_trial" &&
          stamp - lastGhostRecordMs >= 49.99 &&
          recordingFrames.length < 3600
        ) {
          lastGhostRecordMs = stamp;
          recordingFrames.push({
            t: stamp,
            x: vehicle.x,
            y: vehicle.y,
            z: vehicle.z,
            yaw: vehicle.yaw,
            pitch: vehicle.bodyPitch,
            roll: vehicle.bodyRoll,
            frac: vehicle.lapFraction,
          });
        }

        if (stepEvents.driftChainBroken) {
          showBanner(
            "CHAIN BROKEN",
            "护栏碰撞打断漂移",
            "顺滑走线以结算高倍连击分",
            "#ff3b5c",
            1700,
          );
        }
        if (stepEvents.bankedDriftScore >= 120) {
          audio.playChime("bank");
          showBanner(
            "DRIFT BANKED",
            `+${stepEvents.bankedDriftScore.toLocaleString()} PTS`,
            "漂移连击已入账",
            "#c1fc34",
            2100,
          );
          void recordChallengeScore("drift_score", stepEvents.bankedDriftScore);
        }

        checkWorldEvents(now, stepEvents.crossedStartLine, stepEvents.crossedStartBackward);
      }
      if (mode === "time_trial" && ghostEnabled && !clock.countdown && bestGhost) {
        ghostPose = sampleGhostAtTime(bestGhost, lapElapsedMs);
        ghostDeltaMs = computeGhostDeltaMs(bestGhost, vehicle.lapFraction, lapElapsedMs);
      }

      if (!paused) {
        const curSector = currentTrack.sectors[vehicle.sectorIndex];
        const inTunnel = curSector ? currentTrack.isTunnelZone(curSector.id) : false;
        const pitchScale = getVehicleModelSpec(currentModelId).enginePitchScale;
        audio.update(
          vehicle.rpm,
          vehicle.speedKmh,
          vehicle.drifting,
          vehicle.nitroActive,
          vehicle.gear,
          inTunnel,
          pitchScale,
        );
      }
    }

    Object.assign(visual, vehicle);
    for (const key of ["x", "y", "z", "yaw", "bodyPitch", "bodyRoll", "wheelSpin"] as const) {
      visual[key] = previous[key] + (vehicle[key] - previous[key]) * alpha;
    }
    if (booted) {
      scene.render(
        visual,
        !paused && input.brake > 0,
        ghostPose,
        paused && showcase === 0 && !garageActive ? 0 : dt,
        showcase,
        garageActive,
      );
    }

    if (speedVignette) {
      const vigAlpha = Math.max(
        0,
        Math.min(0.85, (vehicle.speedKmh - 145) / 195 + (vehicle.nitroActive ? 0.25 : 0)),
      );
      speedVignette.style.opacity = vigAlpha.toFixed(2);
    }

    if (!paused) {
      const combo = formatCarComboBadge(currentCar.id, currentModelId);
      hud.render({
        mode,
        lapElapsedMs,
        bestLapMs: localBests.lap_time,
        ghostDeltaMs,
        ghostPose,
        vehicle,
        carLabel: combo.fullLabel,
        discoveredCount: discoveredLandmarks.size,
        totalLandmarks: currentTrack.landmarks.length,
        banner: activeBanner,
        nowMs: now,
        isTouch: isTouchDevice,
      });
    }

    window.requestAnimationFrame(tick);
  }

  const resizeObserver = new ResizeObserver(() => resizeAll());
  resizeObserver.observe(viewport);
  window.addEventListener("resize", resizeAll);
  window.addEventListener("pagehide", (event) => {
    pauseOnLeave();
    if (event.persisted) return;
    resizeObserver.disconnect();
    audio.dispose();
    scene.dispose();
  });

  // 首次启动仅按需加载当前选中的单一实车 GLB
  void (async () => {
    const modelSpec = getVehicleModelSpec(currentModelId);
    if (bootStatus) {
      bootStatus.textContent = `正在准备${currentTrack.name}与 ${modelSpec.name}…`;
    }
    const res = await scene.loadVehicleModel(currentModelId, (msg) => {
      if (bootStatus) bootStatus.textContent = msg;
    });
    if (!res.ok) {
      failedModelId = currentModelId;
    }
    booted = true;
    if (bootOverlay) {
      bootOverlay.classList.add("is-hidden");
      window.setTimeout(() => {
        bootOverlay.hidden = true;
      }, 380);
    }
    showMenu("intro");
  })();

  void refreshLeaderboards(currentTrack.id);
  window.requestAnimationFrame(tick);
}

initHorizonPage();
