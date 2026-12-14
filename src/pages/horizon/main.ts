/**
 * 地平线 · 暮光湖环线 — 主控制器
 * - 电影感黄昏 / 蓝调时刻 3.6 km 起伏山湖公路 + 本地旗舰 Ferrari 458 GT 实模
 * - 无缝双态（圈速计时赛 / 自由漫游）+ 最佳圈速幽灵超跑（Ghost Ferrari）追逐 + 金银铜牌目标
 * - 极简通透 Canvas 2D 竞速 HUD + 测速门 / 漂移连击 / 风景打卡 + Cloudflare D1 全站排行榜
 */

import { initAppShell } from "@/core/shell";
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
import { HorizonScene } from "./scene";
import {
  LANDMARKS,
  MEDAL_TARGETS,
  SPEED_TRAPS,
  getRoadSampleAt,
  yawFromTangent,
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
  let lapStartPerf = performance.now();
  let lapElapsedMs = 0;
  let maxLapFractionReached = 0;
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
  const btnHzMode = byId<HTMLButtonElement>("btnHzMode");
  const btnHudAudio = byId<HTMLButtonElement>("btnHudAudio");
  const btnHzFullscreen = byId<HTMLButtonElement>("btnHzFullscreen");
  const nicknameInput = byId<HTMLInputElement>("hzNicknameInput");

  if (isTouchDevice && touchHud) {
    touchHud.hidden = false;
  }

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

  function syncModeButton(): void {
    if (btnHzMode) {
      btnHzMode.textContent = mode === "time_trial" ? "计时赛 T" : "漫游中 T";
    }
  }
  syncModeButton();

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

  function openModal(id: string): void {
    closeAllModals();
    if (startOverlay) startOverlay.hidden = true;
    const modal = byId(id);
    if (modal) {
      modal.hidden = false;
      paused = true;
      keys.clear();
    }
    if (id === "hzGarageModal") renderGarageModal();
    if (id === "hzTeleportModal") renderTeleportModal();
    if (id === "hzLeaderboardModal") renderLeaderboardModal();
  }

  function resumeDriving(): void {
    closeAllModals();
    if (startOverlay) startOverlay.hidden = true;
    paused = false;
    // 暂停恢复后平滑补偿计时起点，不把暂停时间算入圈速
    lapStartPerf = performance.now() - lapElapsedMs;
    audio.unlock();
  }

  function openPauseMenu(): void {
    closeAllModals();
    paused = true;
    keys.clear();
    if (startOverlay) startOverlay.hidden = false;
  }

  function resetLapTracking(repositionToStart: boolean): void {
    if (repositionToStart) {
      const s = getRoadSampleAt(2);
      teleportVehicle(vehicle, s.x, s.z, yawFromTangent(s.tx, s.tz));
      scene.resetCameraSnap();
    }
    lapStartPerf = performance.now();
    lapElapsedMs = 0;
    maxLapFractionReached = 0;
    recordingFrames = [];
    lastGhostRecordMs = -999;
  }

  function startTimeTrial(): void {
    mode = "time_trial";
    syncModeButton();
    resetLapTracking(true);
    resumeDriving();
    audio.playChime("checkpoint");
    showBanner(
      "TIME TRIAL · 3.6 KM",
      "暮光湖环线发车！",
      bestGhost
        ? `最佳幽灵车已就位（${formatLapTimeMs(bestGhost.lapMs)}）`
        : `冲击金牌目标 ${formatLapTimeMs(MEDAL_TARGETS.gold)}`,
      "#c1fc34",
      2600,
    );
  }

  function startFreeRoam(): void {
    mode = "free_roam";
    syncModeButton();
    lapStartPerf = performance.now();
    lapElapsedMs = 0;
    resumeDriving();
    showBanner(
      "FREE ROAM",
      "自由漫游模式",
      "沿湖兜风打卡风景点 · 随时按 T 开启圈速计时赛",
      "#38f2ff",
      2400,
    );
  }

  // 车库弹窗渲染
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
        syncModeButton();
        teleportVehicle(vehicle, lm.x, lm.z, lm.spawnYaw);
        scene.resetCameraSnap();
        resumeDriving();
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

  btnHzMode?.addEventListener("click", () => {
    if (mode === "time_trial") startFreeRoam();
    else startTimeTrial();
  });
  byId("btnHzGarage")?.addEventListener("click", () => openModal("hzGarageModal"));
  byId("btnHzTeleport")?.addEventListener("click", () => openModal("hzTeleportModal"));
  byId("btnHzLeaderboard")?.addEventListener("click", () => {
    openModal("hzLeaderboardModal");
    void refreshLeaderboards();
  });
  byId("btnHudCam")?.addEventListener("click", () => {
    const cam = scene.cycleCameraMode();
    const label = cam === "chase" ? "追尾远景" : cam === "close" ? "低趴近景" : "引擎盖视角";
    showToast(`视角：${label}`);
  });
  btnHudAudio?.addEventListener("click", () => {
    audio.unlock();
    const muted = audio.toggleMute();
    btnHudAudio.textContent = muted ? "静音" : "音效";
  });
  btnHzFullscreen?.addEventListener("click", () => void toggleFullscreen());
  byId("btnHudPause")?.addEventListener("click", () => {
    if (paused && !hasOpenModal()) resumeDriving();
    else openPauseMenu();
  });

  for (const closeBtn of document.querySelectorAll<HTMLButtonElement>("[data-close-modal]")) {
    closeBtn.addEventListener("click", () => resumeDriving());
  }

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

    if (e.code === "Escape") {
      if (hasOpenModal()) resumeDriving();
      else if (paused) resumeDriving();
      else openPauseMenu();
      return;
    }
    if (e.code === "Enter" && paused && !hasOpenModal()) {
      startTimeTrial();
      return;
    }
    if (e.code === "KeyG") {
      e.preventDefault();
      if (byId("hzGarageModal")?.hidden === false) resumeDriving();
      else openModal("hzGarageModal");
      return;
    }
    if (e.code === "KeyL") {
      e.preventDefault();
      if (byId("hzLeaderboardModal")?.hidden === false) resumeDriving();
      else {
        openModal("hzLeaderboardModal");
        void refreshLeaderboards();
      }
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
      scene.resetCameraSnap();
      showToast("已复位至公路中心线");
      return;
    }
    if (e.code === "KeyM") {
      audio.unlock();
      const muted = audio.toggleMute();
      if (btnHudAudio) btnHudAudio.textContent = muted ? "静音" : "音效";
      return;
    }

    if (DRIVE_KEYS.has(e.code)) {
      if (!paused) e.preventDefault();
      keys.add(e.code);
      if (paused && !hasOpenModal() && startOverlay && !startOverlay.hidden) {
        resumeDriving();
      }
    }
  });

  window.addEventListener("keyup", (e) => {
    keys.delete(e.code);
  });

  window.addEventListener("blur", () => {
    keys.clear();
  });

  // 触屏操控
  function bindTouchHold(id: string, prop: keyof typeof touchState): void {
    const btn = byId(id);
    if (!btn) return;
    const onDown = (e: Event) => {
      e.preventDefault();
      audio.unlock();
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
    btn.addEventListener("pointerleave", onUp);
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
          `${trap.name} · 已同步 D1 全站测速榜`,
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

    // 3. 圈速完赛冲线判定（需完整覆盖至少 82% 赛道进度，防止倒车作弊）
    if (vehicle.lapFraction > maxLapFractionReached && vehicle.lapFraction < 0.96) {
      maxLapFractionReached = vehicle.lapFraction;
    }

    if (crossedStartLine && maxLapFractionReached >= 0.82 && lapElapsedMs >= 15_000) {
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
      showBanner(
        `LAP COMPLETE · ${medal}`,
        formatLapTimeMs(finishedMs),
        "已更新最佳幽灵车并提交全站圈速榜",
        "#c1fc34",
        3800,
      );
      void recordChallengeScore("lap_time", finishedMs);

      // 连续不停表进入下一飞驰圈
      resetLapTracking(false);
    }
  }

  // 主渲染循环
  let lastFrame = performance.now();

  function tick(now: number): void {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000));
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
      lapElapsedMs = now - lapStartPerf;
      const stepEvents = stepVehiclePhysics(vehicle, input, currentCar, dt);

      // 以 20 Hz 录制当前圈幽灵车轨迹
      if (lapElapsedMs - lastGhostRecordMs >= 50 && recordingFrames.length < 3600) {
        lastGhostRecordMs = lapElapsedMs;
        recordingFrames.push({
          t: lapElapsedMs,
          x: vehicle.x,
          y: vehicle.y,
          z: vehicle.z,
          yaw: vehicle.yaw,
          pitch: vehicle.bodyPitch,
          roll: vehicle.bodyRoll,
          frac: vehicle.lapFraction,
        });
      }

      if (mode === "time_trial" && bestGhost) {
        ghostPose = sampleGhostAtTime(bestGhost, lapElapsedMs);
        ghostDeltaMs = computeGhostDeltaMs(bestGhost, vehicle.lapFraction, lapElapsedMs);
      }

      if (stepEvents.driftChainBroken) {
        showBanner("CHAIN BROKEN", "护栏碰撞打断漂移", "顺滑走线以结算高倍连击分", "#ff3b5c", 1700);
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
      audio.update(vehicle.rpm, vehicle.speedKmh, vehicle.drifting, vehicle.nitroActive);
    }

    scene.render(vehicle, input.brake > 0, ghostPose, paused ? 0.001 : dt);

    if (speedVignette) {
      const vigAlpha = Math.max(
        0,
        Math.min(0.85, (vehicle.speedKmh - 145) / 195 + (vehicle.nitroActive ? 0.25 : 0)),
      );
      speedVignette.style.opacity = vigAlpha.toFixed(2);
    }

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

  // 监听工作区尺寸变化（包括侧边栏折叠展开时的实时适配！）
  const resizeObserver = new ResizeObserver(() => resizeAll());
  resizeObserver.observe(viewport);
  window.addEventListener("resize", resizeAll);
  window.addEventListener("pagehide", () => {
    resizeObserver.disconnect();
    audio.dispose();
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
    if (startOverlay) startOverlay.hidden = false;
  })();

  void refreshLeaderboards();
  window.requestAnimationFrame(tick);
}

initHorizonPage();
