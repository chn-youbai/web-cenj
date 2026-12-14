/**
 * 霓虹地平线 — 主控制器
 * - 集成全站 App Shell、Three.js 写实霓虹夜景场景、车辆物理引擎、合成引擎音效
 * - 自由漫游（打卡风景点、跳台飞跃、双测速门、漂移技能链）+ 12 检查点环道计时赛
 * - 车库换车涂装 + 雷达小地图 + 移动端触屏操控 + 全站 Cloudflare D1 排行榜同步
 */

import { initAppShell } from "@/core/shell";
import { showToast } from "@/core/toast";
import type { HorizonCarId, HorizonCategory, HorizonLeaderboardsMap } from "@shared/types";
import { HorizonAudioEngine } from "./audio";
import { HORIZON_CARS, HORIZON_PAINTS, HORIZON_UNDERGLOWS, getCarSpec } from "./cars";
import {
  emptyLeaderboards,
  fetchHorizonLeaderboards,
  formatHorizonScore,
  formatLapTimeMs,
  getDriverNickname,
  loadDiscoveredLandmarks,
  loadGaragePrefs,
  loadLocalBests,
  saveDiscoveredLandmarks,
  saveDriverNickname,
  saveGaragePrefs,
  saveLocalBest,
  submitHorizonScore,
} from "./leaderboard";
import {
  type VehicleInput,
  createInitialVehicleState,
  resetVehicleToRoad,
  stepVehiclePhysics,
  teleportVehicle,
} from "./physics";
import { HorizonScene } from "./scene";
import {
  LANDMARKS,
  RACE_CHECKPOINTS,
  ROAD_SAMPLES,
  SPEED_TRAPS,
  STUNT_RAMPS,
  WORLD_HALF_EXTENT,
  getCheckpointAt,
  getRoadSampleAt,
  queryClosestRoad,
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
  if (!viewportEl) return;
  const viewport: HTMLElement = viewportEl;

  const scene = new HorizonScene(viewport);
  const audio = new HorizonAudioEngine();
  const vehicle = createInitialVehicleState();

  const garagePrefs = loadGaragePrefs();
  let currentCar = getCarSpec(garagePrefs.carId);
  let currentPaint = garagePrefs.paintHex || currentCar.defaultPaint;
  let currentUnderglow = garagePrefs.underglowHex;
  scene.setCarAppearance(currentCar, currentPaint, currentUnderglow);

  const discoveredLandmarks = loadDiscoveredLandmarks();
  let leaderboards: HorizonLeaderboardsMap = emptyLeaderboards();
  let activeLbTab: HorizonCategory = "lap_time";
  let localBests = loadLocalBests();

  // 游戏状态
  let paused = true;
  let raceActive = false;
  let raceStartPerf = 0;
  let raceCheckpointIdx = 1;
  const speedTrapCooldown = new Map<string, number>();

  // 键盘与触屏输入状态
  const keys = new Set<string>();
  const touchState = {
    left: false,
    right: false,
    gas: false,
    brake: false,
    drift: false,
    nitro: false,
  };

  // DOM 缓存
  const syncPill = byId<HTMLElement>("hzSyncPill");
  const syncText = byId<HTMLElement>("hzSyncText");
  const speedVignette = byId<HTMLElement>("hzSpeedVignette");
  const minimapCanvas = byId<HTMLCanvasElement>("hzMinimapCanvas");
  const minimapCtx = minimapCanvas?.getContext("2d") ?? null;
  const zoneNameEl = byId<HTMLElement>("hzZoneName");
  const landmarkProgressEl = byId<HTMLElement>("hzLandmarkProgress");
  const raceBarEl = byId<HTMLElement>("hzRaceBar");
  const raceTimerEl = byId<HTMLElement>("hzRaceTimer");
  const raceCpEl = byId<HTMLElement>("hzRaceCp");
  const driftBannerEl = byId<HTMLElement>("hzDriftBanner");
  const driftValEl = byId<HTMLElement>("hzDriftValue");
  const driftMultEl = byId<HTMLElement>("hzDriftMult");
  const eventBannerEl = byId<HTMLElement>("hzEventBanner");
  const eventEyebrowEl = byId<HTMLElement>("hzEventEyebrow");
  const eventTitleEl = byId<HTMLElement>("hzEventTitle");
  const eventSubEl = byId<HTMLElement>("hzEventSub");
  const rpmFillEl = byId<HTMLElement>("hzRpmFill");
  const gearEl = byId<HTMLElement>("hzGear");
  const speedNumEl = byId<HTMLElement>("hzSpeedNum");
  const nitroFillEl = byId<HTMLElement>("hzNitroFill");
  const carCaptionEl = byId<HTMLElement>("hzCarCaption");
  const startOverlay = byId<HTMLElement>("hzStartOverlay");
  const touchHud = byId<HTMLElement>("hzTouchHud");
  const btnHudAudio = byId<HTMLButtonElement>("btnHudAudio");
  const btnHudExitFs = byId<HTMLButtonElement>("btnHudExitFs");
  const btnHzTimeTrial = byId<HTMLButtonElement>("btnHzTimeTrial");
  const nicknameInput = byId<HTMLInputElement>("hzNicknameInput");

  let eventBannerTimer = 0;

  function showEventBanner(
    eyebrow: string,
    title: string,
    subtitle: string,
    durationMs = 2600,
  ): void {
    if (!eventBannerEl || !eventEyebrowEl || !eventTitleEl || !eventSubEl) return;
    eventEyebrowEl.textContent = eyebrow;
    eventTitleEl.textContent = title;
    eventSubEl.textContent = subtitle;
    eventBannerEl.hidden = false;
    window.clearTimeout(eventBannerTimer);
    eventBannerTimer = window.setTimeout(() => {
      eventBannerEl.hidden = true;
    }, durationMs);
  }

  function updateCarCaption(): void {
    if (carCaptionEl) {
      carCaptionEl.textContent = `${currentCar.name} · ${currentCar.tag}`;
    }
  }
  updateCarCaption();

  function updateLandmarkProgressUI(): void {
    if (landmarkProgressEl) {
      landmarkProgressEl.textContent = `打卡 ${discoveredLandmarks.size} / ${LANDMARKS.length}`;
    }
  }
  updateLandmarkProgressUI();

  function setSyncBadge(state: "loading" | "synced" | "local", label: string): void {
    if (syncPill) syncPill.dataset.state = state;
    if (syncText) syncText.textContent = label;
  }

  // 加载云端 D1 排行榜
  async function refreshLeaderboards(): Promise<void> {
    setSyncBadge("loading", "同步排行榜…");
    const res = await fetchHorizonLeaderboards();
    leaderboards = res.leaderboards;
    if (res.status === "ok") {
      setSyncBadge("synced", "D1 云端榜单已连接");
    } else {
      setSyncBadge("local", "本地纪录模式");
    }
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

  // 弹窗控制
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
    audio.unlock();
  }

  function openPauseMenu(): void {
    closeAllModals();
    paused = true;
    keys.clear();
    if (startOverlay) startOverlay.hidden = false;
  }

  // 环道计时赛控制
  function startTimeTrial(): void {
    const startCp = getCheckpointAt(0);
    const yaw = Math.atan2(-startCp.tx, -startCp.tz);
    teleportVehicle(vehicle, startCp.x, startCp.z, yaw);
    scene.resetTrails();
    raceActive = true;
    raceStartPerf = performance.now();
    raceCheckpointIdx = 1;
    scene.setActiveCheckpoint(raceCheckpointIdx);
    if (raceBarEl) raceBarEl.hidden = false;
    if (raceCpEl) raceCpEl.textContent = `CP 1 / ${RACE_CHECKPOINTS.length}`;
    if (btnHzTimeTrial) btnHzTimeTrial.textContent = "退出计时赛 (T)";
    resumeDriving();
    audio.playChime("checkpoint");
    showEventBanner("TIME TRIAL START", "霓虹环道计时赛发车！", "依次穿过 12 道金色光门冲线");
  }

  function abortTimeTrial(silent = false): void {
    raceActive = false;
    scene.setActiveCheckpoint(null);
    if (raceBarEl) raceBarEl.hidden = true;
    if (btnHzTimeTrial) btnHzTimeTrial.textContent = "环道计时赛 (T)";
    if (!silent) showToast("已退出环道计时赛，切换为自由漫游");
  }

  // 渲染车库弹窗
  function renderGarageModal(): void {
    const grid = byId("hzCarGrid");
    const paintList = byId("hzPaintList");
    const glowList = byId("hzGlowList");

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
              <div class="hz-stat-row"><span>漂移</span><div class="hz-stat-track"><div class="hz-stat-fill" style="width:${car.stats.drift}%"></div></div><span>${car.stats.drift}</span></div>
              <div class="hz-stat-row"><span>越野</span><div class="hz-stat-track"><div class="hz-stat-fill" style="width:${car.stats.offroad}%"></div></div><span>${car.stats.offroad}</span></div>
            </div>
          </button>
        `;
      }).join("");

      for (const btn of grid.querySelectorAll<HTMLButtonElement>("[data-car-id]")) {
        btn.addEventListener("click", () => {
          const nextId = btn.dataset.carId as HorizonCarId;
          currentCar = getCarSpec(nextId);
          currentPaint = currentCar.defaultPaint;
          currentUnderglow = currentCar.defaultUnderglow;
          scene.setCarAppearance(currentCar, currentPaint, currentUnderglow);
          saveGaragePrefs({
            carId: currentCar.id,
            paintHex: currentPaint,
            underglowHex: currentUnderglow,
          });
          updateCarCaption();
          renderGarageModal();
          showToast(`已换乘 ${currentCar.name}`);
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
          scene.setCarAppearance(currentCar, currentPaint, currentUnderglow);
          saveGaragePrefs({
            carId: currentCar.id,
            paintHex: currentPaint,
            underglowHex: currentUnderglow,
          });
          renderGarageModal();
        });
      }
    }

    if (glowList) {
      glowList.innerHTML = HORIZON_UNDERGLOWS.map((g) => {
        const active = g.hex.toLowerCase() === currentUnderglow.toLowerCase() ? " active" : "";
        const offCls = g.hex ? "" : " is-off";
        const style = g.hex ? `background:${g.hex}` : "";
        return `<button type="button" class="hz-swatch-btn${active}${offCls}" style="${style}" title="${escapeHtml(g.name)}" data-glow="${g.hex}" aria-label="${escapeHtml(g.name)}"></button>`;
      }).join("");
      for (const btn of glowList.querySelectorAll<HTMLButtonElement>("[data-glow]")) {
        btn.addEventListener("click", () => {
          currentUnderglow = btn.dataset.glow ?? "";
          scene.setCarAppearance(currentCar, currentPaint, currentUnderglow);
          saveGaragePrefs({
            carId: currentCar.id,
            paintHex: currentPaint,
            underglowHex: currentUnderglow,
          });
          renderGarageModal();
        });
      }
    }
  }

  // 渲染快速传送与打卡点弹窗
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
          <button type="button" class="hz-neon-btn small" data-tp-id="${lm.id}">传送至此</button>
        </div>
      `;
    }).join("");

    for (const btn of listEl.querySelectorAll<HTMLButtonElement>("[data-tp-id]")) {
      btn.addEventListener("click", () => {
        const lm = LANDMARKS.find((item) => item.id === btn.dataset.tpId);
        if (!lm) return;
        if (raceActive) abortTimeTrial(true);
        teleportVehicle(vehicle, lm.x, lm.z, lm.spawnYaw);
        scene.resetTrails();
        resumeDriving();
        showToast(`已传送至 ${lm.name}`);
      });
    }
  }

  // 渲染排行榜弹窗
  function renderLeaderboardModal(): void {
    if (nicknameInput && document.activeElement !== nicknameInput) {
      nicknameInput.value = getDriverNickname();
    }

    const personalEl = byId("hzPersonalStrip");
    if (personalEl) {
      personalEl.innerHTML = `
        <div class="hz-personal-box">
          <span>本地最佳单圈</span>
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
      listEl.innerHTML = '<div class="hz-lb-empty">暂无全站纪录 · 快去刷出第一个榜首成绩吧！</div>';
      return;
    }

    listEl.innerHTML = rows
      .map((entry, idx) => {
        const carName = getCarSpec(entry.car_id).name;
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
    if (btnHudExitFs) btnHudExitFs.hidden = !fs;
    scene.resize();
  }

  async function enterFullscreen(): Promise<void> {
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
    syncFullscreenUI();
  }

  async function exitFullscreen(): Promise<void> {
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
    syncFullscreenUI();
  }

  document.addEventListener("fullscreenchange", syncFullscreenUI);
  document.addEventListener("webkitfullscreenchange", syncFullscreenUI);

  // 按钮绑定
  byId("btnHzGarage")?.addEventListener("click", () => openModal("hzGarageModal"));
  byId("btnStartGarage")?.addEventListener("click", () => openModal("hzGarageModal"));
  byId("btnHzTeleport")?.addEventListener("click", () => openModal("hzTeleportModal"));
  byId("btnHzLeaderboard")?.addEventListener("click", () => {
    openModal("hzLeaderboardModal");
    void refreshLeaderboards();
  });
  byId("btnStartBoard")?.addEventListener("click", () => {
    openModal("hzLeaderboardModal");
    void refreshLeaderboards();
  });
  byId("btnHzFullscreen")?.addEventListener("click", () => {
    if (isFullscreenNow()) {
      void exitFullscreen();
    } else {
      void enterFullscreen();
    }
  });
  btnHudExitFs?.addEventListener("click", () => void exitFullscreen());

  byId("btnStartDrive")?.addEventListener("click", () => resumeDriving());
  byId("btnStartRace")?.addEventListener("click", () => startTimeTrial());
  btnHzTimeTrial?.addEventListener("click", () => {
    if (raceActive) abortTimeTrial();
    else startTimeTrial();
  });
  byId("btnHzAbortRace")?.addEventListener("click", () => abortTimeTrial());

  byId("btnHudCam")?.addEventListener("click", () => {
    const mode = scene.cycleCameraMode();
    const label = mode === "chase" ? "追尾远景" : mode === "close" ? "低趴近景" : "车头机盖视角";
    showToast(`镜头切换：${label}`);
  });
  byId("btnHudReset")?.addEventListener("click", () => {
    resetVehicleToRoad(vehicle);
    scene.resetTrails();
    showToast("已复位至最近霓虹公路");
  });
  btnHudAudio?.addEventListener("click", () => {
    audio.unlock();
    const muted = audio.toggleMute();
    btnHudAudio.textContent = muted ? "音效关" : "音效开";
  });
  byId("btnHudMenu")?.addEventListener("click", () => openPauseMenu());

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

    if (e.code === "Escape") {
      if (hasOpenModal()) {
        resumeDriving();
      } else if (paused) {
        resumeDriving();
      } else {
        openPauseMenu();
      }
      return;
    }

    if (e.code === "KeyG") {
      e.preventDefault();
      if (byId("hzGarageModal")?.hidden === false) resumeDriving();
      else openModal("hzGarageModal");
      return;
    }
    if (e.code === "KeyT") {
      e.preventDefault();
      if (raceActive) abortTimeTrial();
      else startTimeTrial();
      return;
    }
    if (e.code === "KeyC" && !paused) {
      const mode = scene.cycleCameraMode();
      const label = mode === "chase" ? "追尾远景" : mode === "close" ? "低趴近景" : "车头机盖视角";
      showToast(`镜头切换：${label}`);
      return;
    }
    if (e.code === "KeyR" && !paused) {
      resetVehicleToRoad(vehicle);
      scene.resetTrails();
      showToast("已复位至最近霓虹公路");
      return;
    }
    if (e.code === "KeyM") {
      audio.unlock();
      const muted = audio.toggleMute();
      if (btnHudAudio) btnHudAudio.textContent = muted ? "音效关" : "音效开";
      return;
    }
    if (e.code === "KeyH") {
      if (paused) resumeDriving();
      else openPauseMenu();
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

  // 触屏操控绑定
  const isTouchDevice = "ontouchstart" in window || navigator.maxTouchPoints > 0;
  if (isTouchDevice && touchHud) {
    touchHud.hidden = false;
  }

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

  // 雷达小地图绘制
  function drawMinimap(): void {
    if (!minimapCtx || !minimapCanvas) return;
    const w = minimapCanvas.width;
    const h = minimapCanvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const scale = (w * 0.44) / WORLD_HALF_EXTENT;

    minimapCtx.clearRect(0, 0, w, h);

    // 公路闭环轮廓
    minimapCtx.save();
    minimapCtx.beginPath();
    for (let i = 0; i < ROAD_SAMPLES.length; i += 2) {
      const s = getRoadSampleAt(i);
      const mx = cx + s.x * scale;
      const my = cy + s.z * scale;
      if (i === 0) minimapCtx.moveTo(mx, my);
      else minimapCtx.lineTo(mx, my);
    }
    minimapCtx.closePath();
    minimapCtx.strokeStyle = "rgba(0, 240, 255, 0.58)";
    minimapCtx.lineWidth = 4.2;
    minimapCtx.stroke();

    // 测速点（青色菱形）
    for (const trap of SPEED_TRAPS) {
      const mx = cx + trap.x * scale;
      const my = cy + trap.z * scale;
      minimapCtx.fillStyle = "#00f0ff";
      minimapCtx.fillRect(mx - 2.5, my - 2.5, 5, 5);
    }

    // 跳台（橙色点）
    for (const ramp of STUNT_RAMPS) {
      const mx = cx + ramp.x * scale;
      const my = cy + ramp.z * scale;
      minimapCtx.fillStyle = "#ff9e1b";
      minimapCtx.beginPath();
      minimapCtx.arc(mx, my, 2.6, 0, Math.PI * 2);
      minimapCtx.fill();
    }

    // 打卡点
    for (const lm of LANDMARKS) {
      const mx = cx + lm.x * scale;
      const my = cy + lm.z * scale;
      minimapCtx.fillStyle = discoveredLandmarks.has(lm.id) ? "#34d399" : "#ff2a85";
      minimapCtx.beginPath();
      minimapCtx.arc(mx, my, 3, 0, Math.PI * 2);
      minimapCtx.fill();
    }

    // 环道计时赛当前目标检查点（高亮金色脉冲）
    if (raceActive) {
      const cp = getCheckpointAt(raceCheckpointIdx);
      const mx = cx + cp.x * scale;
      const my = cy + cp.z * scale;
      minimapCtx.strokeStyle = "#ffd166";
      minimapCtx.lineWidth = 2;
      minimapCtx.beginPath();
      minimapCtx.arc(mx, my, 5.5, 0, Math.PI * 2);
      minimapCtx.stroke();
    }

    // 玩家车辆箭头
    const px = cx + vehicle.x * scale;
    const py = cy + vehicle.z * scale;
    minimapCtx.translate(px, py);
    // yaw=0 朝向 -Z（地图上方），yaw 正向为左转（逆时针）
    minimapCtx.rotate(-vehicle.yaw);
    minimapCtx.fillStyle = "#ffffff";
    minimapCtx.beginPath();
    minimapCtx.moveTo(0, -6);
    minimapCtx.lineTo(4.4, 5);
    minimapCtx.lineTo(0, 2.5);
    minimapCtx.lineTo(-4.4, 5);
    minimapCtx.closePath();
    minimapCtx.fill();
    minimapCtx.restore();
  }

  // 区域名映射
  const ZONE_LABELS: Record<string, string> = {
    downtown: "霓虹都市主干道",
    bridge: "跨海霓虹悬索桥",
    coast: "赛博海岸发卡弯",
    tunnel: "光环脉冲隧道",
    dune: "红岩沙丘越野公园",
  };

  // 检测测速门、打卡点、环道检查点
  function checkWorldEvents(nowMs: number): void {
    // 1. 测速门触发
    for (const trap of SPEED_TRAPS) {
      const lastHit = speedTrapCooldown.get(trap.id) || 0;
      if (nowMs - lastHit < 6000) continue;
      const dist = Math.hypot(vehicle.x - trap.x, vehicle.z - trap.z);
      if (dist < trap.width * 0.52 && vehicle.speedKmh >= 45) {
        speedTrapCooldown.set(trap.id, nowMs);
        audio.playChime("speed_trap");
        showEventBanner(
          "SPEED TRAP",
          `${vehicle.speedKmh} km/h`,
          `${trap.name} · 正在同步全站榜单`,
        );
        void recordChallengeScore("speed_trap", vehicle.speedKmh);
      }
    }

    // 2. 打卡风景点探索
    for (const lm of LANDMARKS) {
      if (discoveredLandmarks.has(lm.id)) continue;
      const dist = Math.hypot(vehicle.x - lm.x, vehicle.z - lm.z);
      if (dist <= lm.radius) {
        discoveredLandmarks.add(lm.id);
        saveDiscoveredLandmarks(discoveredLandmarks);
        updateLandmarkProgressUI();
        audio.playChime("discovery");
        showEventBanner(
          `LANDMARK DISCOVERED (${discoveredLandmarks.size}/${LANDMARKS.length})`,
          lm.name,
          lm.subtitle,
          3200,
        );
      }
    }

    // 3. 环道计时赛检查点推进与冲线
    if (raceActive) {
      const cp = getCheckpointAt(raceCheckpointIdx);
      const dist = Math.hypot(vehicle.x - cp.x, vehicle.z - cp.z);
      if (dist <= cp.radius) {
        if (raceCheckpointIdx === 0) {
          // 冲过终点线！
          const lapMs = Math.round(performance.now() - raceStartPerf);
          abortTimeTrial(true);
          audio.playChime("record");
          showEventBanner(
            "LAP COMPLETE",
            formatLapTimeMs(lapMs),
            "霓虹环道单圈完赛 · 已提交云端榜",
            3600,
          );
          if (lapMs >= 15_000) {
            void recordChallengeScore("lap_time", lapMs);
          }
        } else {
          audio.playChime("checkpoint");
          raceCheckpointIdx = (raceCheckpointIdx + 1) % RACE_CHECKPOINTS.length;
          scene.setActiveCheckpoint(raceCheckpointIdx);
          const displayNum = raceCheckpointIdx === 0 ? RACE_CHECKPOINTS.length : raceCheckpointIdx;
          if (raceCpEl) {
            raceCpEl.textContent =
              raceCheckpointIdx === 0
                ? "冲刺终点！"
                : `CP ${displayNum} / ${RACE_CHECKPOINTS.length}`;
          }
        }
      }
    }
  }

  // 主循环
  let lastFrame = performance.now();
  let hudTickAccum = 0;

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

    if (!paused) {
      const stepEvents = stepVehiclePhysics(vehicle, input, currentCar, dt);

      if (stepEvents.landedJumpMeters > 0) {
        audio.playChime("bank");
        showEventBanner(
          "AIRBORNE STUNT",
          `腾空飞跃 ${stepEvents.landedJumpMeters} 米`,
          `特技奖励 +${stepEvents.landedJumpBonus} 漂移技能点`,
          2200,
        );
      }
      if (stepEvents.driftChainBroken) {
        showEventBanner("CHAIN BROKEN", "碰撞打断连击", "保持顺滑路线以结算高倍漂移分", 1800);
      }
      if (stepEvents.bankedDriftScore >= 120) {
        audio.playChime("bank");
        showEventBanner(
          "DRIFT BANKED",
          `+${stepEvents.bankedDriftScore.toLocaleString()} pts`,
          "漂移连击已结算",
          2200,
        );
        void recordChallengeScore("drift_score", stepEvents.bankedDriftScore);
      }

      checkWorldEvents(now);
      audio.update(vehicle.rpm, vehicle.speedKmh, vehicle.drifting, vehicle.nitroActive);
    }

    scene.render(
      vehicle,
      input.brake > 0,
      raceActive ? raceCheckpointIdx : null,
      paused ? 0.001 : dt,
    );

    // 实时仪表与速度感滤镜更新
    if (speedNumEl) speedNumEl.textContent = String(vehicle.speedKmh);
    if (gearEl) gearEl.textContent = vehicle.gear < 0 ? "R" : String(vehicle.gear);
    if (rpmFillEl) rpmFillEl.style.width = `${Math.round(vehicle.rpm * 100)}%`;
    if (nitroFillEl) nitroFillEl.style.width = `${Math.round(vehicle.nitro)}%`;

    if (speedVignette) {
      const vigAlpha = Math.max(
        0,
        Math.min(0.85, (vehicle.speedKmh - 140) / 210 + (vehicle.nitroActive ? 0.25 : 0)),
      );
      speedVignette.style.opacity = vigAlpha.toFixed(2);
    }

    if (driftBannerEl && driftValEl && driftMultEl) {
      if (vehicle.driftPoints >= 20) {
        driftBannerEl.hidden = false;
        driftValEl.textContent = Math.round(vehicle.driftPoints).toLocaleString();
        driftMultEl.textContent = `×${vehicle.driftMultiplier}`;
      } else {
        driftBannerEl.hidden = true;
      }
    }

    if (raceActive && raceTimerEl) {
      raceTimerEl.textContent = formatLapTimeMs(now - raceStartPerf);
    }

    hudTickAccum += dt;
    if (hudTickAccum >= 0.06) {
      hudTickAccum = 0;
      drawMinimap();
      if (zoneNameEl) {
        const road = queryClosestRoad(vehicle.x, vehicle.z);
        zoneNameEl.textContent =
          vehicle.surface === "offroad" && vehicle.x < -110
            ? "红岩沙丘越野公园"
            : ZONE_LABELS[road.sample.zone] || "霓虹海湾";
      }
    }

    window.requestAnimationFrame(tick);
  }

  window.addEventListener("resize", () => scene.resize());
  window.addEventListener("pagehide", () => {
    audio.dispose();
  });

  void refreshLeaderboards();
  window.requestAnimationFrame(tick);
}

initHorizonPage();
