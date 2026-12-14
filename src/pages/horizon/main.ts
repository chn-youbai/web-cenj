/**
 * 地平线 · 暮光湖环线 — 主控制器
 * - 电影感黄昏 / 蓝调时刻 3.67 km 起伏山湖公路 + 本地旗舰 Ferrari 458 GT 实模
 * - 无缝双态（圈速计时赛 / 自由漫游）+ 最佳圈速幽灵超跑（Ghost Ferrari）追逐 + 金银铜牌目标
 * - 极简通透 Canvas 2D 竞速 HUD + 测速门 / 漂移连击 / 风景打卡 + Cloudflare D1 全站排行榜
 */

import { initAppShell } from "@/core/shell";
import { getStorageItem, setStorageItem } from "@/core/storage";
import { showToast } from "@/core/toast";
import type { HorizonCarId, HorizonCategory, HorizonLeaderboardsMap } from "@shared/types";
import { HorizonAudioEngine } from "./audio";
import { HORIZON_CARS, HORIZON_PAINTS, HORIZON_RIMS, getCarSpec } from "./cars";
import { HorizonCanvasHud, type HudBanner } from "./hud";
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
import { AdaptiveQuality, RaceClock, STEP_MS, SectorProgress } from "./race";
import { HorizonScene } from "./scene";
import { LANDMARKS, MEDAL_TARGETS, SPEED_TRAPS } from "./world-data";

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

  const garagePrefs = loadGaragePrefs();
  let currentCar = getCarSpec(garagePrefs.carId);
  let currentPaint = garagePrefs.paintHex || currentCar.defaultPaint;
  let currentRim = garagePrefs.rimHex || currentCar.defaultRim;

  const scene = new HorizonScene(viewport, currentPaint, currentRim);
  const hud = new HorizonCanvasHud(hudCanvas);
  const audio = new HorizonAudioEngine();
  const vehicle = createInitialVehicleState();

  const discoveredLandmarks = loadDiscoveredLandmarks();
  let leaderboards: HorizonLeaderboardsMap = emptyLeaderboards();
  let activeLbTab: HorizonCategory = "lap_time";
  let localBests = loadLocalBests();
  let bestGhost: GhostRun | null = loadBestGhost();

  // 核心模式与圈速状态
  let mode: "time_trial" | "free_roam" = "time_trial";
  let paused = true;
  let booted = false;
  const clock = new RaceClock();
  const sectors = new SectorProgress();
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
      saveGaragePrefs({ carId: currentCar.id, paintHex: currentPaint, rimHex: currentRim });
      refreshPaint();
    });
    byId("hzLivery")?.append(button);
  }
  refreshPaint();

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

  // 异步同步 D1 排行榜
  async function refreshLeaderboards(): Promise<void> {
    const res = await fetchHorizonLeaderboards();
    leaderboards = res.leaderboards;
    renderLeaderboardModal();
  }

  async function recordChallengeScore(category: HorizonCategory, score: number): Promise<void> {
    const localRes = saveLocalBest(category, score);
    localBests = localRes.bests;

    const resp = await submitHorizonScore(category, score, currentCar.id);
    if (resp && resp.status === "ok") {
      leaderboards = resp.leaderboards;
      if (resp.isNewRecord) {
        audio.playChime("record");
        showToast(`🏆 全站新纪录！${formatHorizonScore(category, score)}（第 1 名）`);
      } else if (resp.rank !== null && resp.rank <= 10) {
        showToast(`登上全站第 ${resp.rank} 名：${formatHorizonScore(category, score)}`);
      }
      renderLeaderboardModal();
    } else if (localRes.updated) {
      showToast(`刷新本地最佳：${formatHorizonScore(category, score)}`);
    }
  }

  // 弹窗管理
  const modalIds = ["hzGarageModal", "hzTeleportModal", "hzLeaderboardModal"];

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
    if (id === "hzLeaderboardModal") renderLeaderboardModal();
  }
  function dismissModal() {
    closeAllModals();
    if (modalFromDriving) resumeDriving();
    else showMenu(menu);
  }
  function resumeDriving() {
    closeAllModals();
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
    label("hzBest", localBests.lap_time ? formatLapTimeMs(localBests.lap_time) : "--:--.---");
    refreshPaint();
    if (kind !== "intro") {
      label("hzTitle", kind === "finished" ? `冲线 · ${formatLapTimeMs(lapElapsedMs)}` : "已暂停");
      label(
        "hzStats",
        kind === "finished"
          ? result
          : mode === "time_trial"
            ? `计时赛  /  ${formatLapTimeMs(lapElapsedMs)}`
            : "自由漫游",
      );
      label("btnStartRace", kind === "finished" ? "再跑一圈  →" : "重新挑战");
    }
  }
  function startTimeTrial() {
    mode = "time_trial";
    Object.assign(vehicle, createInitialVehicleState());
    Object.assign(previous, vehicle);
    scene.resetCameraSnap();
    activeBanner = null;
    sectors.reset();
    recordingFrames = [];
    lastGhostRecordMs = -999;
    lapElapsedMs = 0;
    transition = menu === "intro" && paused && showcase > 0 ? 1 : 0;
    clock.reset(performance.now(), 3000);
    resumeDriving();
    audio.playChime("checkpoint");
  }
  function startFreeRoam() {
    mode = "free_roam";
    transition = menu === "intro" && paused && showcase > 0 ? 1 : 0;
    clock.reset(performance.now());
    lapElapsedMs = 0;
    activeBanner = null;
    Object.assign(previous, vehicle);
    resumeDriving();
  }

  function renderGarageModal(): void {
    const grid = byId("hzCarGrid");
    const paintList = byId("hzPaintList");
    const rimList = byId("hzRimList");

    if (grid) {
      grid.innerHTML = HORIZON_CARS.map((car) => {
        const active = car.id === currentCar.id ? " active" : "";
        return `
          <button type="button" class="hz-car-card${active}" data-car-id="${car.id}">
            <div class="hz-car-card-top">
              <span class="hz-car-card-name">${escapeHtml(car.name)}</span>
              <span class="hz-car-card-tag">${escapeHtml(car.tag)}</span>
            </div>
            <div class="hz-car-card-sub">${escapeHtml(car.subtitle)}</div>
            <div class="hz-car-stats">
              <div class="hz-stat-row"><span>极速</span><div class="hz-stat-track"><div class="hz-stat-fill" style="width:${car.stats.speed}%"></div></div><span>${car.stats.speed}</span></div>
              <div class="hz-stat-row"><span>加速</span><div class="hz-stat-track"><div class="hz-stat-fill" style="width:${car.stats.accel}%"></div></div><span>${car.stats.accel}</span></div>
              <div class="hz-stat-row"><span>抓地</span><div class="hz-stat-track"><div class="hz-stat-fill" style="width:${car.stats.grip}%"></div></div><span>${car.stats.grip}</span></div>
              <div class="hz-stat-row"><span>漂移</span><div class="hz-stat-track"><div class="hz-stat-fill" style="width:${car.stats.drift}%"></div></div><span>${car.stats.drift}</span></div>
            </div>
          </button>
        `;
      }).join("");

      for (const btn of grid.querySelectorAll<HTMLButtonElement>("[data-car-id]")) {
        btn.addEventListener("click", () => {
          const nextId = btn.dataset.carId as HorizonCarId;
          currentCar = getCarSpec(nextId);
          saveGaragePrefs({ carId: currentCar.id, paintHex: currentPaint, rimHex: currentRim });
          renderGarageModal();
          showToast(`已切换调校：${currentCar.name}`);
        });
      }
    }

    if (paintList) {
      paintList.innerHTML = HORIZON_PAINTS.map((p) => {
        const active = p.hex.toLowerCase() === currentPaint.toLowerCase() ? " active" : "";
        return `<button type="button" class="hz-swatch-btn${active}" style="background:${p.hex}" title="${escapeHtml(p.name)}" data-paint="${p.hex}" aria-label="${escapeHtml(p.name)}"></button>`;
      }).join("");
      for (const btn of paintList.querySelectorAll<HTMLButtonElement>("[data-paint]")) {
        btn.addEventListener("click", () => {
          currentPaint = btn.dataset.paint || currentPaint;
          scene.updateCarAppearance(currentPaint, currentRim);
          saveGaragePrefs({ carId: currentCar.id, paintHex: currentPaint, rimHex: currentRim });
          renderGarageModal();
        });
      }
    }

    if (rimList) {
      rimList.innerHTML = HORIZON_RIMS.map((r) => {
        const active = r.hex.toLowerCase() === currentRim.toLowerCase() ? " active" : "";
        return `<button type="button" class="hz-swatch-btn${active}" style="background:${r.hex}" title="${escapeHtml(r.name)}" data-rim="${r.hex}" aria-label="${escapeHtml(r.name)}"></button>`;
      }).join("");
      for (const btn of rimList.querySelectorAll<HTMLButtonElement>("[data-rim]")) {
        btn.addEventListener("click", () => {
          currentRim = btn.dataset.rim || currentRim;
          scene.updateCarAppearance(currentPaint, currentRim);
          saveGaragePrefs({ carId: currentCar.id, paintHex: currentPaint, rimHex: currentRim });
          renderGarageModal();
        });
      }
    }
  }

  // 快速传送与风景打卡弹窗
  function renderTeleportModal(): void {
    const listEl = byId("hzLandmarkList");
    if (!listEl) return;
    listEl.innerHTML = LANDMARKS.map((lm) => {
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
    }).join("");

    for (const btn of listEl.querySelectorAll<HTMLButtonElement>("[data-tp-id]")) {
      btn.addEventListener("click", () => {
        const lm = LANDMARKS.find((item) => item.id === btn.dataset.tpId);
        if (!lm) return;
        mode = "free_roam";

        teleportVehicle(vehicle, lm.x, lm.z, lm.spawnYaw);
        scene.resetCameraSnap();
        startFreeRoam();
        showToast(`已传送至 ${lm.name}`);
      });
    }
  }

  // 排行榜弹窗
  function renderLeaderboardModal(): void {
    if (nicknameInput && document.activeElement !== nicknameInput) {
      nicknameInput.value = getDriverNickname();
    }

    const personalEl = byId("hzPersonalStrip");
    if (personalEl) {
      personalEl.innerHTML = `
        <div class="hz-personal-box">
          <span>本地最佳圈速</span>
          <strong>${escapeHtml(formatHorizonScore("lap_time", localBests.lap_time))}</strong>
        </div>
        <div class="hz-personal-box">
          <span>本地最高测速</span>
          <strong>${escapeHtml(formatHorizonScore("speed_trap", localBests.speed_trap))}</strong>
        </div>
        <div class="hz-personal-box">
          <span>本地最高漂移链</span>
          <strong>${escapeHtml(formatHorizonScore("drift_score", localBests.drift_score))}</strong>
        </div>
      `;
    }

    for (const tabBtn of document.querySelectorAll<HTMLButtonElement>("[data-lb-tab]")) {
      tabBtn.classList.toggle("active", tabBtn.dataset.lbTab === activeLbTab);
    }

    const listEl = byId("hzLeaderboardList");
    if (!listEl) return;
    const rows = leaderboards[activeLbTab] || [];
    if (rows.length === 0) {
      listEl.innerHTML =
        '<div class="hz-lb-empty">暂无全站纪录 · 快去刷出暮光湖环线第一个榜首成绩吧！</div>';
      return;
    }

    listEl.innerHTML = rows
      .map((entry, idx) => {
        const carName = getCarSpec(entry.car_id).tag;
        return `
          <div class="hz-lb-row${idx === 0 ? " top1" : ""}">
            <span class="hz-lb-rank">#${idx + 1}</span>
            <span class="hz-lb-name">${escapeHtml(entry.nickname)}</span>
            <span class="hz-lb-car">${escapeHtml(carName)}</span>
            <span class="hz-lb-score">${escapeHtml(formatHorizonScore(activeLbTab, entry.score))}</span>
          </div>
        `;
      })
      .join("");
  }

  // 全屏逻辑（原生 + WebKit + CSS 沉浸兜底）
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

  // 按钮绑定
  byId("btnStartRace")?.addEventListener("click", () => startTimeTrial());
  byId("btnStartFreeRoam")?.addEventListener("click", () => startFreeRoam());
  byId("btnStartGarage")?.addEventListener("click", () => openModal("hzGarageModal"));
  byId("btnStartBoard")?.addEventListener("click", () => {
    openModal("hzLeaderboardModal");
    void refreshLeaderboards();
  });

  byId("btnContinue")?.addEventListener("click", resumeDriving);
  byId("btnHzTeleport")?.addEventListener("click", () => openModal("hzTeleportModal"));
  byId("btnHudCam")?.addEventListener("click", () => {
    const cam = scene.cycleCameraMode();
    const label = cam === "chase" ? "追尾远景" : cam === "close" ? "低趴近景" : "引擎盖视角";
    showToast(`视角：${label}`);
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
      void refreshLeaderboards();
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
      const label = cam === "chase" ? "追尾远景" : cam === "close" ? "低趴近景" : "引擎盖视角";
      showToast(`视角：${label}`);
      return;
    }
    if (e.code === "KeyR" && !paused) {
      resetVehicleToRoad(vehicle);
      Object.assign(previous, vehicle);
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

  // 触屏操控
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

  // 世界事件（测速门 / 打卡点 / 完赛冲线与幽灵车保存）
  function checkWorldEvents(nowMs: number, crossedStartLine: boolean): void {
    // 1. 激光测速门
    for (const trap of SPEED_TRAPS) {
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

    // 2. 沿线风景打卡点
    for (const lm of LANDMARKS) {
      if (discoveredLandmarks.has(lm.id)) continue;
      if (Math.hypot(vehicle.x - lm.x, vehicle.z - lm.z) <= lm.radius) {
        discoveredLandmarks.add(lm.id);
        saveDiscoveredLandmarks(discoveredLandmarks);
        if (mode === "time_trial" && lapElapsedMs < 2000) continue;
        audio.playChime("discovery");
        showBanner(
          `LANDMARK ${discoveredLandmarks.size} / ${LANDMARKS.length}`,
          lm.name,
          lm.subtitle,
          "#c1fc34",
          3000,
        );
      }
    }

    if (
      mode === "time_trial" &&
      sectors.advance(vehicle.sectorIndex, crossedStartLine) &&
      lapElapsedMs >= 15000
    ) {
      const finishedMs = Math.round(lapElapsedMs);
      const medal =
        finishedMs <= MEDAL_TARGETS.gold
          ? "🥇 金牌达成！"
          : finishedMs <= MEDAL_TARGETS.silver
            ? "🥈 银牌达成！"
            : finishedMs <= MEDAL_TARGETS.bronze
              ? "🥉 铜牌达成！"
              : "完赛打卡";

      // 若刷新最佳圈速，保存最新幽灵超跑轨迹！
      if (!bestGhost || finishedMs < bestGhost.lapMs) {
        const nextGhost: GhostRun = { lapMs: finishedMs, frames: recordingFrames };
        bestGhost = nextGhost;
        saveBestGhost(nextGhost);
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

  // 主渲染循环
  let lastFrame = performance.now();

  function tick(now: number): void {
    const delta = now - lastFrame;
    const dt = Math.min(0.15, Math.max(0.001, delta / 1000));
    if (quality === 0 && booted && !document.hidden && (!paused || showcase === 1)) {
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
        const stepEvents = stepVehiclePhysics(vehicle, input, currentCar, STEP_MS / 1000, assist);
        const stamp = lapElapsedMs - (frame.steps - 1 - i + alpha) * STEP_MS;
        // 以 20 Hz 录制当前圈幽灵车轨迹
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

        checkWorldEvents(now, stepEvents.crossedStartLine);
      }
      if (mode === "time_trial" && ghostEnabled && !clock.countdown && bestGhost) {
        ghostPose = sampleGhostAtTime(bestGhost, lapElapsedMs);
        ghostDeltaMs = computeGhostDeltaMs(bestGhost, vehicle.lapFraction, lapElapsedMs);
      }

      if (!paused)
        audio.update(
          vehicle.rpm,
          vehicle.speedKmh,
          vehicle.drifting,
          vehicle.nitroActive,
          vehicle.gear,
          vehicle.sectorIndex === 6,
        );
    }

    Object.assign(visual, vehicle);
    for (const key of ["x", "y", "z", "yaw", "bodyPitch", "bodyRoll", "wheelSpin"] as const) {
      visual[key] = previous[key] + (vehicle[key] - previous[key]) * alpha;
    }
    if (booted)
      scene.render(
        visual,
        !paused && input.brake > 0,
        ghostPose,
        paused && showcase === 0 ? 0 : dt,
        showcase,
      );

    if (speedVignette) {
      const vigAlpha = Math.max(
        0,
        Math.min(0.85, (vehicle.speedKmh - 145) / 195 + (vehicle.nitroActive ? 0.25 : 0)),
      );
      speedVignette.style.opacity = vigAlpha.toFixed(2);
    }

    if (!paused)
      hud.render({
        mode,
        lapElapsedMs,
        bestLapMs: localBests.lap_time,
        ghostDeltaMs,
        ghostPose,
        vehicle,
        carLabel: currentCar.name,
        discoveredCount: discoveredLandmarks.size,
        totalLandmarks: LANDMARKS.length,
        banner: activeBanner,
        nowMs: now,
        isTouch: isTouchDevice,
      });

    window.requestAnimationFrame(tick);
  }

  // 监听方向、全屏和视口尺寸变化。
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

  // 异步加载旗舰超跑 GLB 与 D1 榜单，随后淡出启动屏
  void (async () => {
    await scene.loadFlagshipCar((msg) => {
      if (bootStatus) bootStatus.textContent = msg;
    });
    booted = true;
    if (bootOverlay) {
      bootOverlay.classList.add("is-hidden");
      window.setTimeout(() => {
        bootOverlay.hidden = true;
      }, 380);
    }
    showMenu("intro");
  })();

  void refreshLeaderboards();
  window.requestAnimationFrame(tick);
}

initHorizonPage();
