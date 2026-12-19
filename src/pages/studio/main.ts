import { ApiRequestError, postJson, requestJson } from "@/core/api";
import { byId, escapeHtml } from "@/core/dom";
import "@/core/fonts";
import { bindModalDismiss } from "@/core/modal";
import { initAppShell } from "@/core/shell";
import { getStorageItem, removeStorageItem, setStorageItem } from "@/core/storage";
import { showToast } from "@/core/toast";
import type {
  SdActionResponse,
  SdConfig,
  SdEngine,
  SdJobItem,
  SdJobMode,
  SdModelPreset,
  SdStatusResponse,
  SdWorkerState,
  SdWorkerStatus,
} from "@shared/types";

const ADMIN_PWD_KEY = "cenj_studio_admin_pwd";
const NICKNAME_KEY = "cenj_studio_nickname";
const DRAFT_BRIDGE_SECRET_KEY = "cenj_studio_draft_bridge_secret";

interface StudioState {
  isAdmin: boolean;
  kaggleConfigured: boolean;
  kaggleUsernameHint: string;
  hasKaggleKey: boolean;
  gdriveConfigured: boolean;
  gdriveBridgeUrlHint: string;
  hasBridgeSecret: boolean;
  config: SdConfig | null;
  worker: SdWorkerState | null;
  jobs: SdJobItem[];
  presets: SdModelPreset[];
  mode: SdJobMode;
  width: number;
  height: number;
  initImageData: string;
  controlImageData: string;
  selectedJobId: string | null;
  appliedDefaults: boolean;
  pollTimer: number | null;
}

removeStorageItem(ADMIN_PWD_KEY);
removeStorageItem(DRAFT_BRIDGE_SECRET_KEY);
let bridgeDraft = "";
const owner = getStorageItem("sd_owner") || crypto.randomUUID();
setStorageItem("sd_owner", owner);
const state: StudioState = {
  isAdmin: false,
  kaggleConfigured: false,
  kaggleUsernameHint: "",
  hasKaggleKey: false,
  gdriveConfigured: false,
  gdriveBridgeUrlHint: "",
  hasBridgeSecret: false,
  config: null,
  worker: null,
  jobs: [],
  presets: [],
  mode: "txt2img",
  width: 768,
  height: 768,
  initImageData: "",
  controlImageData: "",
  selectedJobId: null,
  appliedDefaults: false,
  pollTimer: null,
};

function authHeaders(): Record<string, string> {
  return { "X-SD-Owner": owner };
}

function formatEngineName(engine: SdEngine | "" | undefined): string {
  if (engine === "forge") return "SD WebUI Forge";
  if (engine === "comfyui") return "ComfyUI";
  return "ComfyUI";
}

function formatWorkerStatusLabel(status: SdWorkerStatus): string {
  switch (status) {
    case "ready":
      return "GPU 在线待命";
    case "busy":
      return "正在渲染";
    case "waking":
      return "正在唤醒 Kaggle";
    case "starting":
      return "引擎启动中";
    case "stopping":
      return "正在休眠";
    case "error":
      return "算力异常";
    default:
      return "休眠中";
  }
}

function formatDuration(ms: number): string {
  if (!ms || ms <= 0) return "";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatTimeAgo(ts: number): string {
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return new Date(ts).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

function setMode(mode: SdJobMode): void {
  state.mode = mode;
  const txtFields = byId("txt2imgFields");
  const img2imgFields = byId("img2imgFields");
  const wfFields = byId("workflowFields");
  if (txtFields) txtFields.hidden = mode === "workflow";
  if (img2imgFields) img2imgFields.hidden = mode !== "img2img";
  if (wfFields) wfFields.hidden = mode !== "workflow";

  const buttons = document.querySelectorAll<HTMLButtonElement>("#modeTabs .sd-seg");
  for (const btn of buttons) {
    btn.classList.toggle("active", btn.dataset.mode === mode);
  }
}

async function compressImageToDataUrl(file: File, maxEdge = 1024): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("无法读取该图片文件"));
      el.src = objectUrl;
    });
    const ratio = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const width = Math.max(64, Math.round((img.naturalWidth || 512) * ratio));
    const height = Math.max(64, Math.round((img.naturalHeight || 512) * ratio));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("浏览器不支持图片压缩");
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function setSize(width: number, height: number): void {
  state.width = width;
  state.height = height;
  const preview = byId("sizePreview");
  if (preview) preview.textContent = `${width} × ${height}`;

  const chips = document.querySelectorAll<HTMLButtonElement>("#ratioRow .sd-chip");
  for (const chip of chips) {
    const cw = Number(chip.dataset.w);
    const ch = Number(chip.dataset.h);
    chip.classList.toggle("active", cw === width && ch === height);
  }
}

let nativeMode: SdEngine | "simple" = "simple";
function renderNative() {
  const bar = byId("nativeBar");
  const workspace = byId("simpleWorkspace");
  const panel = byId("nativePanel");
  const link = byId<HTMLAnchorElement>("nativeWindow");
  const hint = byId("nativeHint");
  if (!bar || !workspace || !panel || !link || !hint) return;
  const w = state.worker;
  const enabled = Boolean(state.isAdmin && w?.tunnel_requested);
  bar.hidden = !enabled;
  if (!enabled) nativeMode = "simple";
  const primary = w?.active_engine || state.config?.engine;
  let url = "";
  for (const kind of ["forge", "comfyui"] as const) {
    const endpoint = enabled && w ? (primary === kind ? w.tunnel_url : w.secondary_url) : "";
    const btn = byId<HTMLButtonElement>(`native-${kind}`);
    const frame = byId<HTMLIFrameElement>(`frame-${kind}`);
    if (!btn || !frame) continue;
    btn.disabled = !endpoint;
    btn.setAttribute("aria-pressed", String(nativeMode === kind));
    frame.hidden = nativeMode !== kind || !endpoint;
    if (!endpoint) frame.removeAttribute("src");
    else if (nativeMode === kind) {
      url = endpoint;
      if (frame.getAttribute("src") !== url) frame.src = url;
    }
  }
  byId("native-simple")?.setAttribute("aria-pressed", String(nativeMode === "simple"));
  panel.hidden = nativeMode === "simple";
  workspace.hidden = !panel.hidden;
  if (url) link.href = url;
  else link.removeAttribute("href");
  link.hidden = !url || panel.hidden;
  const full = byId("nativeFull");
  if (full) full.hidden = link.hidden;
  hint.textContent =
    !w?.tunnel_available || (!panel.hidden && !url)
      ? "等待原生界面连接，隧道就绪后自动更新。"
      : panel.hidden
        ? state.config?.split_engines && w.gpu_count < 2
          ? "当前只有主引擎可用。"
          : "切换界面会保留当前会话，请在休眠前保存工作流。"
        : "若浏览器限制内嵌登录，请用独立窗口。临时隧道可能影响实时进度。";
  if (url)
    hint.textContent = new URL(url).hostname.endsWith(".workers.dev")
      ? "专用中转已连接 · 登录受限时请用独立窗口。"
      : "Quick Tunnel 已连接 · 实时进度可能受限。";
  if (!enabled && document.fullscreenElement === panel) void document.exitFullscreen();
}

function renderWorkerStatus(): void {
  renderNative();
  const worker = state.worker;
  const cfg = state.config;
  if (!worker || !cfg) return;

  const pill = byId("workerStatusPill");
  const label = byId("workerStatusLabel");
  const engineChip = byId("workerEngineChip");
  const modelChip = byId("workerModelChip");
  const storageChip = byId("workerStorageChip");
  const gpuChip = byId("workerGpuChip");
  const msgEl = byId("workerStatusMsg");
  const summaryEl = byId("sdStatusSummary");
  const tunnelBtn = byId<HTMLAnchorElement>("btnOpenTunnel");
  const tunnelBtnText = byId("btnOpenTunnelText");
  const adminBtnText = byId("btnAdminConfigText");

  if (pill) pill.dataset.state = worker.status;
  if (label) label.textContent = formatWorkerStatusLabel(worker.status);

  const displayEngine = formatEngineName(worker.active_engine || cfg.engine);
  if (engineChip) engineChip.textContent = `引擎：${displayEngine}`;

  const preset = state.presets.find((p) => p.id === cfg.model_preset);
  const displayModel = worker.loaded_model || cfg.model_filename || preset?.name || "SDXL Turbo";
  if (modelChip) modelChip.textContent = `模型：${displayModel}`;

  if (storageChip) {
    if (cfg.use_gdrive && state.gdriveConfigured) {
      storageChip.textContent = "存储：Google Drive";
    } else if (cfg.use_gdrive && !state.gdriveConfigured) {
      storageChip.textContent = "存储：待配置 GDrive（暂存 D1）";
    } else {
      storageChip.textContent = "存储：Cloudflare D1";
    }
  }

  if (gpuChip) {
    if (worker.gpu_name && worker.status !== "offline") {
      const vram =
        worker.vram_total_mb > 0
          ? ` · ${(worker.vram_used_mb / 1024).toFixed(1)}/${(worker.vram_total_mb / 1024).toFixed(0)} GB`
          : "";
      gpuChip.textContent = `${worker.gpu_name} · ${worker.gpu_count} 路推理${vram}`;
      gpuChip.hidden = false;
    } else {
      gpuChip.hidden = true;
    }
  }

  if (msgEl) {
    msgEl.textContent =
      (cfg.paused ? "已暂停访客提交" : worker.status_message) ||
      (worker.status !== "offline" ? formatWorkerStatusLabel(worker.status) : "") ||
      (cfg.auto_wake
        ? "当前休眠中，提交生图任务将自动唤醒 Kaggle GPU"
        : "当前休眠中，等待管理员手动唤醒 Kaggle GPU");
  }

  const doneCount = state.jobs.filter((j) => j.status === "done").length;
  const activeCount = state.jobs.filter(
    (j) => j.status === "queued" || j.status === "running",
  ).length;
  if (summaryEl) {
    summaryEl.textContent = `${displayEngine} · 已有 ${doneCount} 幅作品${activeCount > 0 ? ` · ${activeCount} 项排队/渲染中` : ""} · 空闲 ${cfg.idle_timeout_min} 分钟自动休眠 · 本周在线约 ${(worker.online_ms / 3600000).toFixed(1)} 小时`;
  }

  if (tunnelBtn) {
    if (state.isAdmin && worker.tunnel_url) {
      tunnelBtn.href = worker.tunnel_url;
      tunnelBtn.hidden = false;
      if (tunnelBtnText) {
        tunnelBtnText.textContent = `打开原生 ${displayEngine}`;
      }
    } else {
      tunnelBtn.removeAttribute("href");
      tunnelBtn.hidden = true;
    }
  }

  if (adminBtnText) {
    adminBtnText.textContent = state.isAdmin ? "算力控制台" : "配置算力";
  }

  const toggleTunnelBtn = byId("btnToggleTunnel");
  if (toggleTunnelBtn) {
    const enabled = worker.tunnel_requested || cfg.enable_tunnel;
    toggleTunnelBtn.textContent = enabled ? "关闭原生 UI Tunnel" : "开启原生 UI Tunnel";
  }
}

let gallerySignature = "";
function renderJobs(): void {
  const activeSection = byId("activeQueueSection");
  const activeList = byId("activeQueueList");
  const queueBadge = byId("queueCountBadge");
  const galleryGrid = byId("sdGalleryGrid");
  const emptyState = byId("sdEmptyState");
  const clearFailedBtn = byId("btnClearFailed");

  const activeJobs = state.jobs.filter((j) => j.status === "queued" || j.status === "running");
  const finishedJobs = state.jobs.filter(
    (j) => j.status === "done" || j.status === "failed" || j.status === "cancelled",
  );
  const hasFailed = state.jobs.some((j) => j.status === "failed" || j.status === "cancelled");

  if (clearFailedBtn) {
    clearFailedBtn.hidden = !(state.isAdmin && hasFailed);
  }

  if (activeSection && activeList && queueBadge) {
    activeSection.hidden = activeJobs.length === 0;
    queueBadge.textContent = String(activeJobs.length);
    activeList.innerHTML = activeJobs
      .map((job) => {
        const pct = Math.max(job.status === "running" ? 8 : 3, Math.min(100, job.progress));
        const canCancel = job.mine || state.isAdmin;
        return `
          <article class="sd-queue-card" data-job-id="${escapeHtml(job.id)}">
            <div class="sd-queue-top">
              <div class="sd-queue-prompt">${escapeHtml(job.prompt)}</div>
              ${canCancel ? `<button type="button" class="sd-text-btn" data-action="cancel" data-id="${escapeHtml(job.id)}">取消</button>` : ""}
            </div>
            <div class="sd-progress-track">
              <div class="sd-progress-fill" style="width:${pct}%"></div>
            </div>
            <div class="sd-queue-meta">
              <span>${job.slot !== null ? `GPU ${job.slot + 1} · ` : ""}${escapeHtml(job.progress_text || (job.status === "running" ? "渲染中…" : "排队中…"))}</span>
              <span>·</span>
              <span>${job.width}×${job.height} · ${job.steps} 步</span>
              <span>·</span>
              <span>${escapeHtml(job.nickname)} · ${formatTimeAgo(job.created_at)}</span>
            </div>
          </article>
        `;
      })
      .join("");
  }

  if (galleryGrid && emptyState) {
    emptyState.hidden = finishedJobs.length > 0 || activeJobs.length > 0;
    const signature = JSON.stringify(
      finishedJobs.map((job) => [job.id, job.status, job.visibility]),
    );
    if (signature === gallerySignature) return;
    gallerySignature = signature;
    galleryGrid.innerHTML = finishedJobs
      .map((job) => {
        if (job.status === "done" && job.image_url) {
          return `
            <article class="sd-card" data-job-id="${escapeHtml(job.id)}">
              <div class="sd-card-media" data-action="open" data-id="${escapeHtml(job.id)}">
                <img src="${escapeHtml(job.image_url)}" alt="${escapeHtml(job.prompt.slice(0, 60))}" loading="lazy">
              </div>
              <div class="sd-card-body">
                <p class="sd-card-prompt">${job.visibility === "private" ? "【私密】" : ""}${escapeHtml(job.prompt)}</p>
                <div class="sd-card-foot">
                  <span>${escapeHtml(job.nickname)} · ${formatDuration(job.duration_ms) || `${job.steps} 步`}</span>
                  <span class="sd-mono">${job.engine === "forge" ? "Forge" : "Comfy"}</span>
                </div>
              </div>
            </article>
          `;
        }
        return `
          <article class="sd-card" data-job-id="${escapeHtml(job.id)}">
            <div class="sd-card-media">
              <div class="sd-card-failed">
                <strong>${job.status === "cancelled" ? "已取消" : "渲染失败"}</strong>
                <span>${escapeHtml(job.error_message || job.progress_text || "任务未完成")}</span>
              </div>
            </div>
            <div class="sd-card-body">
              <p class="sd-card-prompt">${job.visibility === "private" ? "【私密】" : ""}${escapeHtml(job.prompt)}</p>
              <div class="sd-card-foot">
                <span>${escapeHtml(job.nickname)}</span>
                <span>${formatTimeAgo(job.created_at)}</span>
              </div>
            </div>
          </article>
        `;
      })
      .join("");
  }
}

function applyInitialComposerDefaults(cfg: SdConfig): void {
  if (state.appliedDefaults) return;
  state.appliedDefaults = true;
  setSize(cfg.default_width, cfg.default_height);
  const stepsInput = byId<HTMLInputElement>("stepsInput");
  const stepsVal = byId("stepsVal");
  const cfgInput = byId<HTMLInputElement>("cfgInput");
  const cfgVal = byId("cfgVal");
  if (stepsInput) stepsInput.value = String(cfg.default_steps);
  if (stepsVal) stepsVal.textContent = String(cfg.default_steps);
  if (cfgInput) cfgInput.value = String(cfg.default_cfg);
  if (cfgVal) cfgVal.textContent = cfg.default_cfg.toFixed(1);
}

function populateConfigModal(): void {
  const cfg = state.config;
  if (!cfg) return;

  const statusEl = byId("kaggleConfigStatus");
  if (statusEl) {
    const kagglePart = state.kaggleConfigured
      ? `Kaggle 已就绪（${state.kaggleUsernameHint || "已配置"}）`
      : "Kaggle Secrets 未配置";
    const gdrivePart = state.gdriveConfigured
      ? "Google Drive 已连接"
      : "Google Drive Secrets 未配置（暂回退 D1）";
    statusEl.textContent = `${kagglePart} · ${gdrivePart}`;
  }

  const presetSelect = byId<HTMLSelectElement>("cfgPresetSelect");
  if (presetSelect) {
    presetSelect.innerHTML = state.presets
      .map(
        (p) =>
          `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} — ${escapeHtml(p.subtitle)}</option>`,
      )
      .join("");
    presetSelect.value = cfg.model_preset;
  }

  const setVal = (id: string, val: string | number) => {
    const el = byId<HTMLInputElement | HTMLSelectElement>(id);
    if (el) el.value = String(val);
  };

  setVal("cfgEngineSelect", cfg.engine);
  setVal("cfgModelUrl", cfg.model_url);
  setVal("cfgModelFilename", cfg.model_filename);
  setVal("cfgKaggleSlug", cfg.kaggle_slug);
  setVal("cfgKaggleDatasets", cfg.kaggle_datasets);
  setVal("cfgGDriveRootId", cfg.gdrive_root_folder_id);
  setVal("cfgGDriveBridgeUrl", state.gdriveBridgeUrlHint);
  setVal("cfgKaggleUser", state.kaggleUsernameHint);

  const bridgeSecretEl = byId<HTMLInputElement>("cfgGDriveBridgeSecret");
  if (bridgeSecretEl) {
    const draftSecret = !state.hasBridgeSecret ? bridgeDraft : "";
    bridgeSecretEl.value = draftSecret;
    bridgeSecretEl.type = "password";
    bridgeSecretEl.placeholder = state.hasBridgeSecret
      ? "✅ 已保存密钥（留空保留不变，填新值覆盖）"
      : "粘贴脚本中的 BRIDGE_SECRET";
  }

  const kaggleKeyEl = byId<HTMLInputElement>("cfgKaggleKey");
  if (kaggleKeyEl) {
    kaggleKeyEl.value = "";
    kaggleKeyEl.placeholder = state.hasKaggleKey
      ? "✅ 已保存 Key（留空保留不变，填新值覆盖）"
      : "粘贴 kaggle.json 中的 key";
  }
  setVal("cfgRelay", cfg.relay_mode || "auto");
  setVal("cfgGPU", cfg.split_engines ? "split" : cfg.max_gpus);
  setVal("cfgUserLimit", cfg.user_limit);
  setVal("cfgQueueLimit", cfg.queue_limit);
  setVal("cfgAux", cfg.aux_models);
  const paused = byId<HTMLInputElement>("cfgPaused");
  if (paused) paused.checked = cfg.paused;
  setVal("cfgIdleTimeout", cfg.idle_timeout_min);
  setVal("cfgDefaultWidth", cfg.default_width);
  setVal("cfgDefaultHeight", cfg.default_height);
  setVal("cfgDefaultSteps", cfg.default_steps);
  setVal("cfgDefaultCfg", cfg.default_cfg);

  const useGDriveEl = byId<HTMLInputElement>("cfgUseGDrive");
  if (useGDriveEl) useGDriveEl.checked = cfg.use_gdrive;
  const autoWakeEl = byId<HTMLInputElement>("cfgAutoWake");
  if (autoWakeEl) autoWakeEl.checked = cfg.auto_wake;
  const tunnelEl = byId<HTMLInputElement>("cfgEnableTunnel");
  if (tunnelEl) tunnelEl.checked = cfg.enable_tunnel;
}

function openLightbox(jobId: string): void {
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job || !job.image_url) return;
  state.selectedJobId = job.id;

  const modal = byId("lightboxModal");
  const img = byId<HTMLImageElement>("lbImage");
  const promptEl = byId("lbPrompt");
  const metaEl = byId("lbMeta");
  const downloadEl = byId<HTMLAnchorElement>("btnLbDownload");
  const delBtn = byId("btnLbDelete");

  if (img) {
    img.src = job.image_url;
    img.alt = job.prompt;
  }
  if (promptEl) promptEl.textContent = job.prompt;
  if (downloadEl) {
    downloadEl.href = `${job.image_url}&download=1`;
    downloadEl.download = `${job.id}.png`;
  }
  if (delBtn) delBtn.hidden = !state.isAdmin && !job.mine;
  const save = byId("btnLbSaveGallery");
  if (save) save.hidden = !state.isAdmin || job.visibility === "private";
  const toggle = byId("btnVisibility");
  if (toggle) {
    toggle.hidden = !state.isAdmin;
    toggle.textContent = job.visibility === "private" ? "设为公开" : "设为私密";
  }

  if (metaEl) {
    const items = [
      ["引擎", formatEngineName(job.engine)],
      ["模型", job.model_used || "SDXL"],
      ["尺寸", `${job.width} × ${job.height}`],
      ["步数 / CFG", `${job.steps} 步 / ${job.cfg}`],
      ["Seed", String(job.actual_seed ?? job.seed)],
      ["耗时", formatDuration(job.duration_ms) || "-"],
      ["存储位置", job.storage_backend === "gdrive" ? "Google Drive" : "Cloudflare D1"],
      ["创作者", job.nickname],
    ];
    metaEl.innerHTML = items
      .map(
        ([k, v]) =>
          `<div class="sd-lb-meta-item"><strong>${escapeHtml(k ?? "")}</strong><span class="sd-mono">${escapeHtml(v ?? "")}</span></div>`,
      )
      .join("");
  }

  if (modal) modal.hidden = false;
}

function closeLightbox(): void {
  const modal = byId("lightboxModal");
  if (modal) modal.hidden = true;
  state.selectedJobId = null;
  byId("lbImage")?.removeAttribute("src");
  byId("btnLbDownload")?.removeAttribute("href");
  for (const key of ["lbPrompt", "lbMeta"]) byId(key)?.replaceChildren();
}

function scheduleNextPoll(): void {
  if (state.pollTimer !== null) {
    window.clearTimeout(state.pollTimer);
  }
  const hasActive = state.jobs.some((j) => j.status === "queued" || j.status === "running");
  const waking =
    state.worker?.status === "waking" ||
    state.worker?.status === "starting" ||
    state.worker?.status === "busy";
  const delay = hasActive || waking ? 3500 : 12000;
  state.pollTimer = window.setTimeout(() => {
    void fetchStatus(waking && state.worker?.status === "waking");
  }, delay);
}

async function fetchStatus(refreshKaggle = false): Promise<void> {
  try {
    const url = refreshKaggle ? "/api/sd?refresh_kaggle=1" : "/api/sd";
    const resp = await requestJson<SdStatusResponse>(url, {
      headers: authHeaders(),
      timeoutMs: 15000,
    });
    if (resp.status !== "ok") {
      throw new Error(resp.message || "加载状态失败");
    }
    if (state.isAdmin && !resp.is_admin) {
      bridgeDraft = "";
      closeLightbox();
      const config = byId("configModal");
      if (config) config.hidden = true;
      byId<HTMLFormElement>("configForm")?.reset();
      byId("btnOpenTunnel")?.removeAttribute("href");
    }
    state.isAdmin = resp.is_admin;
    state.kaggleConfigured = resp.kaggle_configured;
    state.kaggleUsernameHint = resp.kaggle_username_hint || "";
    state.hasKaggleKey = Boolean(resp.has_kaggle_key);
    state.gdriveConfigured = Boolean(resp.gdrive_configured);
    state.gdriveBridgeUrlHint = resp.gdrive_bridge_url_hint || "";
    state.hasBridgeSecret = Boolean(resp.has_gdrive_bridge_secret);
    state.config = resp.config;
    state.worker = resp.worker;
    state.jobs = resp.jobs || [];
    state.presets = resp.presets || [];

    if (state.selectedJobId && !state.jobs.some((j) => j.id === state.selectedJobId))
      closeLightbox();
    const workflow = document.querySelector<HTMLButtonElement>('[data-mode="workflow"]');
    if (workflow) {
      workflow.hidden = !state.isAdmin || resp.config.engine !== "comfyui";
      if (workflow.hidden && state.mode === "workflow") setMode("txt2img");
    }
    const select = byId<HTMLSelectElement>("sdLora");
    const field = byId("loraField");
    if (select && field && select.dataset.models !== resp.config.aux_models) {
      select.dataset.models = resp.config.aux_models;
      const models = resp.config.aux_models
        .split("\n")
        .filter((x) => x.startsWith("loras/"))
        .map((x) => x.slice(6));
      field.hidden = !models.length;
      select.replaceChildren(
        new Option("不使用", ""),
        ...models.map((name) => new Option(name, name)),
      );
    }
    const cnSelect = byId<HTMLSelectElement>("sdControlnet");
    const cnField = byId("controlnetField");
    if (cnSelect && cnField && cnSelect.dataset.models !== resp.config.aux_models) {
      cnSelect.dataset.models = resp.config.aux_models;
      const models = resp.config.aux_models
        .split("\n")
        .filter((x) => x.startsWith("controlnet/"))
        .map((x) => x.slice(11));
      cnField.hidden = !models.length;
      cnSelect.replaceChildren(
        new Option("不使用", ""),
        ...models.map((name) => new Option(name, name)),
      );
      const cnOpts = byId("controlnetOptions");
      if (cnOpts) cnOpts.hidden = !cnSelect.value;
    }

    applyInitialComposerDefaults(resp.config);
    renderWorkerStatus();
    renderJobs();
  } catch (err) {
    const msg = err instanceof Error ? err.message : "加载 AI 画室状态失败";
    const summaryEl = byId("sdStatusSummary");
    if (summaryEl) summaryEl.textContent = msg;
  } finally {
    scheduleNextPoll();
  }
}

async function handleCreateJob(e: SubmitEvent): Promise<void> {
  e.preventDefault();
  const submitBtn = byId<HTMLButtonElement>("btnSubmitJob");
  const submitText = byId("btnSubmitJobText");

  const promptInput = byId<HTMLTextAreaElement>("promptInput");
  const negInput = byId<HTMLInputElement>("negPromptInput");
  const stepsInput = byId<HTMLInputElement>("stepsInput");
  const cfgInput = byId<HTMLInputElement>("cfgInput");
  const denoiseInput = byId<HTMLInputElement>("denoiseInput");
  const cnWeightInput = byId<HTMLInputElement>("controlnetWeightInput");
  const samplerSelect = byId<HTMLSelectElement>("samplerSelect");
  const seedInput = byId<HTMLInputElement>("seedInput");
  const nickInput = byId<HTMLInputElement>("nicknameInput");
  const wfLabelInput = byId<HTMLInputElement>("workflowLabelInput");
  const wfJsonInput = byId<HTMLTextAreaElement>("workflowJsonInput");

  const nickname = (nickInput?.value || "").trim() || "访客";
  setStorageItem(NICKNAME_KEY, nickname);

  const isImgOrTxt = state.mode === "txt2img" || state.mode === "img2img";
  const cnModel = isImgOrTxt ? byId<HTMLSelectElement>("sdControlnet")?.value || "" : "";

  const payload: Record<string, unknown> = {
    action: "create_job",
    visibility:
      document.querySelector<HTMLInputElement>('input[name="visibility"]:checked')?.value ||
      "public",
    lora: isImgOrTxt ? byId<HTMLSelectElement>("sdLora")?.value : "",
    controlnet_model: cnModel,
    mode: state.mode,
    nickname,
  };

  if (state.mode === "workflow") {
    const workflowJson = (wfJsonInput?.value || "").trim();
    if (!workflowJson) {
      showToast("请先粘贴 ComfyUI API Workflow JSON");
      wfJsonInput?.focus();
      return;
    }
    payload.workflow_json = workflowJson;
    payload.prompt = (wfLabelInput?.value || "").trim() || "[ComfyUI 自定义工作流]";
    payload.engine = "comfyui";
  } else {
    const prompt = (promptInput?.value || "").trim();
    if (!prompt) {
      showToast("请输入画面描述（Prompt）");
      promptInput?.focus();
      return;
    }
    if (state.mode === "img2img") {
      if (!state.initImageData) {
        showToast("请先选择一张参考图");
        return;
      }
      payload.init_image_data = state.initImageData;
      payload.denoise = Number(denoiseInput?.value || 0.7);
    }
    if (cnModel) {
      if (!state.controlImageData) {
        showToast("启用 ControlNet 时请先选择控制图");
        return;
      }
      payload.control_image_data = state.controlImageData;
      payload.controlnet_weight = Number(cnWeightInput?.value || 0.8);
    }
    payload.prompt = prompt;
    payload.negative_prompt = (negInput?.value || "").trim();
    payload.width = state.width;
    payload.height = state.height;
    payload.steps = Number(stepsInput?.value || 4);
    payload.cfg = Number(cfgInput?.value || 1.0);
    payload.sampler = samplerSelect?.value || "euler_ancestral";
    payload.seed = Number(seedInput?.value ?? -1);
  }

  if (submitBtn) submitBtn.disabled = true;
  if (submitText) submitText.textContent = "提交任务中…";

  try {
    const resp = await postJson<SdActionResponse>("/api/sd", payload, {
      headers: authHeaders(),
      timeoutMs: 25000,
    });
    showToast(
      payload.visibility === "private" && !state.isAdmin
        ? "私密任务已提交，仅管理员可查看"
        : resp.message || "任务已提交",
      3400,
    );
    if (resp.wake_error) {
      showToast(`自动唤醒提示：${resp.wake_error}`, 4200);
    }
    await fetchStatus(Boolean(resp.auto_woke));
  } catch (err) {
    const msg = err instanceof ApiRequestError ? err.message : "提交失败，请重试";
    showToast(msg, 3600);
  } finally {
    if (submitBtn) submitBtn.disabled = false;
    if (submitText) submitText.textContent = "立即生成图像";
  }
}

async function handleAdminAuth(e: SubmitEvent): Promise<void> {
  e.preventDefault();
  const pwdInput = byId<HTMLInputElement>("adminPwdInput");
  const pwd = (pwdInput?.value || "").trim();
  if (!pwd) {
    showToast("请输入管理员密码");
    return;
  }

  try {
    await postJson("/api/sd", { action: "login", password: pwd });

    const authModal = byId("adminAuthModal");
    if (authModal) authModal.hidden = true;
    if (pwdInput) pwdInput.value = "";
    await fetchStatus(false);
    if (!state.isAdmin) throw new Error("管理员会话未建立，请确认浏览器允许本站 Cookie");
    populateConfigModal();
    const cfgModal = byId("configModal");
    if (cfgModal) cfgModal.hidden = false;
    showToast("管理员已解锁");
  } catch (err) {
    const msg = err instanceof ApiRequestError ? err.message : "管理员密码验证失败";
    showToast(msg, 3200);
  }
}

async function handleSaveConfig(e: SubmitEvent): Promise<void> {
  e.preventDefault();
  const getVal = (id: string) => byId<HTMLInputElement | HTMLSelectElement>(id)?.value ?? "";
  const isChecked = (id: string) => Boolean(byId<HTMLInputElement>(id)?.checked);

  try {
    const resp = await postJson<SdActionResponse>(
      "/api/sd",
      {
        action: "update_config",
        paused: isChecked("cfgPaused"),
        user_limit: Number(getVal("cfgUserLimit")),
        queue_limit: Number(getVal("cfgQueueLimit")),
        max_gpus: getVal("cfgGPU") === "split" ? 2 : Number(getVal("cfgGPU")),
        relay_mode: getVal("cfgRelay"),
        split_engines: getVal("cfgGPU") === "split",
        aux_models: getVal("cfgAux"),
        engine: getVal("cfgEngineSelect"),
        model_preset: getVal("cfgPresetSelect"),
        model_url: getVal("cfgModelUrl"),
        model_filename: getVal("cfgModelFilename"),
        kaggle_slug: getVal("cfgKaggleSlug"),
        kaggle_datasets: getVal("cfgKaggleDatasets"),
        use_gdrive: isChecked("cfgUseGDrive"),
        gdrive_root_folder_id: getVal("cfgGDriveRootId"),
        gdrive_bridge_url: getVal("cfgGDriveBridgeUrl").trim(),
        gdrive_bridge_secret: getVal("cfgGDriveBridgeSecret").trim(),
        kaggle_username: getVal("cfgKaggleUser").trim(),
        kaggle_key: getVal("cfgKaggleKey").trim(),
        idle_timeout_min: Number(getVal("cfgIdleTimeout") || 15),
        default_width: Number(getVal("cfgDefaultWidth") || 768),
        default_height: Number(getVal("cfgDefaultHeight") || 768),
        default_steps: Number(getVal("cfgDefaultSteps") || 4),
        default_cfg: Number(getVal("cfgDefaultCfg") || 1.0),
        auto_wake: isChecked("cfgAutoWake"),
        enable_tunnel: isChecked("cfgEnableTunnel"),
      },
      { headers: authHeaders() },
    );
    if (getVal("cfgGDriveBridgeSecret").trim()) {
      bridgeDraft = "";
    }
    showToast(resp.message || "配置已保存");
    const cfgModal = byId("configModal");
    if (cfgModal) cfgModal.hidden = true;
    await fetchStatus(false);
  } catch (err) {
    const msg = err instanceof ApiRequestError ? err.message : "保存配置失败";
    showToast(msg, 3400);
  }
}

function buildAppsScriptSnippet(secret: string): string {
  return [
    `const BRIDGE_SECRET = ${JSON.stringify(secret)};`,
    "",
    "function doPost(e) {",
    '  const secret = (e && e.parameter && e.parameter.secret) || "";',
    "  if (!secret || secret !== BRIDGE_SECRET) {",
    '    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: "unauthorized" }))',
    "      .setMimeType(ContentService.MimeType.JSON);",
    "  }",
    "  DriveApp.getRootFolder().getId();",
    "  return ContentService.createTextOutput(JSON.stringify({",
    "    ok: true,",
    "    access_token: ScriptApp.getOAuthToken(),",
    "    expires_in: 3300",
    "  })).setMimeType(ContentService.MimeType.JSON);",
    "}",
    "function doGet(e) { return doPost(e); }",
  ].join("\n");
}

async function handleCopyBridgeScript(): Promise<void> {
  const secretInput = byId<HTMLInputElement>("cfgGDriveBridgeSecret");
  let secret = secretInput?.value.trim() || "";
  if (!secret) {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    secret = `gd_${Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")}`;
    if (secretInput) {
      secretInput.value = secret;
      secretInput.type = "password";
    }
  }
  bridgeDraft = secret;
  const snippet = buildAppsScriptSnippet(secret);
  try {
    await navigator.clipboard.writeText(snippet);
    showToast("已生成密钥并复制 15 行 Apps Script！请粘贴到 script.google.com 部署", 4200);
  } catch {
    showToast("密钥已填入输入框，请从仓库 scripts/gdrive_bridge.gs 复制脚本", 4200);
  }
}

async function handleCheckGDrive(): Promise<void> {
  const listEl = byId("gdriveModelsList");
  const rootId = byId<HTMLInputElement>("cfgGDriveRootId")?.value.trim() || "";
  const bridgeUrl = byId<HTMLInputElement>("cfgGDriveBridgeUrl")?.value.trim() || "";
  const bridgeSecret = byId<HTMLInputElement>("cfgGDriveBridgeSecret")?.value.trim() || "";
  showToast("正在连接 Google Drive 检查模型目录…", 2000);
  try {
    const resp = await postJson<SdActionResponse>(
      "/api/sd",
      {
        action: "gdrive_status",
        gdrive_root_folder_id: rootId,
        ...(bridgeUrl ? { gdrive_bridge_url: bridgeUrl } : {}),
        ...(bridgeSecret ? { gdrive_bridge_secret: bridgeSecret } : {}),
      },
      { headers: authHeaders(), timeoutMs: 25000 },
    );
    showToast(resp.message || "Google Drive 连接正常", 3600);
    if (listEl && resp.gdrive_models) {
      const ckpts = resp.gdrive_models.checkpoints || [];
      const cns = resp.gdrive_models.controlnet || [];
      const parts: string[] = [];
      if (ckpts.length === 0) {
        parts.push(
          '<span class="sd-hint">checkpoints/ 目录暂无模型（首次下载后会自动缓存至此）</span>',
        );
      } else {
        parts.push(
          ...ckpts.map(
            (f) =>
              `<button type="button" class="sd-chip" data-gdrive-ckpt="${escapeHtml(f.name)}">${escapeHtml(f.name)}</button>`,
          ),
        );
      }
      if (cns.length > 0) {
        parts.push(
          ...cns.map((f) => `<span class="sd-hint">controlnet/${escapeHtml(f.name)}</span>`),
        );
      }
      listEl.innerHTML = parts.join("");
      listEl.hidden = false;
    }
  } catch (err) {
    const msg = err instanceof ApiRequestError ? err.message : "检测 Google Drive 失败";
    showToast(msg, 4000);
  }
}

async function runAdminAction(
  payload: Record<string, unknown>,
  refreshKaggle = false,
): Promise<void> {
  try {
    const resp = await postJson<SdActionResponse>("/api/sd", payload, {
      headers: authHeaders(),
      timeoutMs: 30000,
    });
    showToast(resp.message || "操作成功", 3600);
    await fetchStatus(refreshKaggle);
    populateConfigModal();
  } catch (err) {
    const msg = err instanceof ApiRequestError ? err.message : "操作失败";
    showToast(msg, 3600);
  }
}

function bindEvents(): void {
  for (const mode of ["simple", "forge", "comfyui"] as const) {
    byId(`native-${mode}`)?.addEventListener("click", () => {
      nativeMode = mode;
      renderNative();
    });
  }
  byId("cfgGPU")?.addEventListener("change", () => {
    const box = byId<HTMLInputElement>("cfgEnableTunnel");
    if (box && byId<HTMLSelectElement>("cfgGPU")?.value === "split") box.checked = true;
  });
  byId("nativeFull")?.addEventListener("click", async () => {
    try {
      const panel = byId("nativePanel");
      if (!panel?.requestFullscreen) throw new Error();
      await panel.requestFullscreen();
    } catch {
      showToast("当前浏览器不支持全屏，请使用独立窗口");
    }
  });
  const nickInput = byId<HTMLInputElement>("nicknameInput");
  if (nickInput) {
    nickInput.value = getStorageItem(NICKNAME_KEY) || "";
  }

  // 模式切换
  byId("modeTabs")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-mode]");
    if (!btn) return;
    const next = btn.dataset.mode;
    setMode(next === "workflow" ? "workflow" : next === "img2img" ? "img2img" : "txt2img");
  });

  // 图片上传与预览绑定（参考图 / ControlNet 控制图）
  const bindImagePicker = (opts: {
    inputId: string;
    pickBtnId: string;
    clearBtnId: string;
    previewId: string;
    thumbId: string;
    assign: (dataUrl: string) => void;
  }) => {
    const input = byId<HTMLInputElement>(opts.inputId);
    const pickBtn = byId<HTMLButtonElement>(opts.pickBtnId);
    const clearBtn = byId<HTMLButtonElement>(opts.clearBtnId);
    const preview = byId(opts.previewId);
    const thumb = byId<HTMLImageElement>(opts.thumbId);
    const reset = () => {
      opts.assign("");
      if (input) input.value = "";
      if (thumb) thumb.src = "";
      if (preview) preview.hidden = true;
      if (clearBtn) clearBtn.hidden = true;
    };
    pickBtn?.addEventListener("click", () => input?.click());
    clearBtn?.addEventListener("click", reset);
    input?.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const dataUrl = await compressImageToDataUrl(file);
        opts.assign(dataUrl);
        if (thumb) thumb.src = dataUrl;
        if (preview) preview.hidden = false;
        if (clearBtn) clearBtn.hidden = false;
      } catch (err) {
        reset();
        showToast(err instanceof Error ? err.message : "图片读取失败");
      }
    });
  };
  bindImagePicker({
    inputId: "initImageInput",
    pickBtnId: "btnPickInitImage",
    clearBtnId: "btnClearInitImage",
    previewId: "initImagePreview",
    thumbId: "initImageThumb",
    assign: (v) => {
      state.initImageData = v;
    },
  });
  bindImagePicker({
    inputId: "controlImageInput",
    pickBtnId: "btnPickControlImage",
    clearBtnId: "btnClearControlImage",
    previewId: "controlImagePreview",
    thumbId: "controlImageThumb",
    assign: (v) => {
      state.controlImageData = v;
    },
  });
  byId<HTMLInputElement>("denoiseInput")?.addEventListener("input", (e) => {
    const val = Number((e.target as HTMLInputElement).value || 0.7).toFixed(2);
    const label = byId("denoiseVal");
    if (label) label.textContent = val;
  });
  byId<HTMLInputElement>("controlnetWeightInput")?.addEventListener("input", (e) => {
    const val = Number((e.target as HTMLInputElement).value || 0.8).toFixed(2);
    const label = byId("controlnetWeightVal");
    if (label) label.textContent = val;
  });
  byId<HTMLSelectElement>("sdControlnet")?.addEventListener("change", (e) => {
    const cnOpts = byId("controlnetOptions");
    if (cnOpts) cnOpts.hidden = !(e.target as HTMLSelectElement).value;
  });

  // 灵感提示词点击
  byId("promptInspirations")?.addEventListener("click", (e) => {
    const chip = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-prompt]");
    if (!chip) return;
    const promptEl = byId<HTMLTextAreaElement>("promptInput");
    if (promptEl && chip.dataset.prompt) {
      promptEl.value = chip.dataset.prompt;
      promptEl.focus();
    }
  });

  // 画幅选择
  byId("ratioRow")?.addEventListener("click", (e) => {
    const chip = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-w]");
    if (!chip) return;
    setSize(Number(chip.dataset.w) || 768, Number(chip.dataset.h) || 768);
  });

  // 滑块实时显示
  byId<HTMLInputElement>("stepsInput")?.addEventListener("input", (e) => {
    const val = (e.target as HTMLInputElement).value;
    const el = byId("stepsVal");
    if (el) el.textContent = val;
  });
  byId<HTMLInputElement>("cfgInput")?.addEventListener("input", (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    const el = byId("cfgVal");
    if (el) el.textContent = val.toFixed(1);
  });

  // 模型预设切换时同步推荐默认参数
  byId<HTMLSelectElement>("cfgPresetSelect")?.addEventListener("change", (e) => {
    const id = (e.target as HTMLSelectElement).value;
    const preset = state.presets.find((p) => p.id === id);
    if (!preset || preset.id === "custom") return;
    const setNum = (elId: string, v: number) => {
      const el = byId<HTMLInputElement>(elId);
      if (el) el.value = String(v);
    };
    setNum("cfgDefaultSteps", preset.recommendedSteps);
    setNum("cfgDefaultCfg", preset.recommendedCfg);
    setNum("cfgDefaultWidth", preset.recommendedWidth);
    setNum("cfgDefaultHeight", preset.recommendedHeight);
  });

  // 表单提交
  byId<HTMLFormElement>("sdForm")?.addEventListener("submit", (e) => {
    void handleCreateJob(e);
  });
  byId<HTMLFormElement>("adminAuthForm")?.addEventListener("submit", (e) => {
    void handleAdminAuth(e);
  });
  byId<HTMLFormElement>("configForm")?.addEventListener("submit", (e) => {
    void handleSaveConfig(e);
  });

  // Google Drive 检测、一键复制脚本与一键选模型
  byId("btnCopyBridgeScript")?.addEventListener("click", () => {
    void handleCopyBridgeScript();
  });
  byId("btnCheckGDrive")?.addEventListener("click", () => {
    void handleCheckGDrive();
  });
  byId("gdriveModelsList")?.addEventListener("click", (e) => {
    const chip = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-gdrive-ckpt]");
    if (!chip?.dataset.gdriveCkpt) return;
    const presetSel = byId<HTMLSelectElement>("cfgPresetSelect");
    const fileInput = byId<HTMLInputElement>("cfgModelFilename");
    if (presetSel) presetSel.value = "custom";
    if (fileInput) fileInput.value = chip.dataset.gdriveCkpt;
    showToast(`已选择网盘模型：${chip.dataset.gdriveCkpt}`);
  });

  // 刷新状态
  byId("btnRefreshStatus")?.addEventListener("click", () => {
    showToast("正在刷新 Kaggle 算力状态…", 1600);
    void fetchStatus(true);
  });

  // 打开配置 / 解锁弹窗
  byId("btnAdminConfig")?.addEventListener("click", () => {
    if (state.isAdmin) {
      populateConfigModal();
      const cfgModal = byId("configModal");
      if (cfgModal) cfgModal.hidden = false;
    } else {
      const authModal = byId("adminAuthModal");
      if (authModal) authModal.hidden = false;
      byId<HTMLInputElement>("adminPwdInput")?.focus();
    }
  });

  // 管理员控制条
  byId("btnWakeWorker")?.addEventListener("click", () => {
    const engine = byId<HTMLSelectElement>("cfgEngineSelect")?.value || state.config?.engine;
    const enableTunnel = Boolean(byId<HTMLInputElement>("cfgEnableTunnel")?.checked);
    void runAdminAction({ action: "wake_worker", engine, enable_tunnel: enableTunnel }, true);
  });

  byId("btnStopWorker")?.addEventListener("click", () => {
    void runAdminAction({ action: "stop_worker" });
  });

  byId("btnToggleTunnel")?.addEventListener("click", () => {
    const currentlyOn = Boolean(state.worker?.tunnel_requested || state.config?.enable_tunnel);
    void runAdminAction({ action: "toggle_tunnel", enable_tunnel: !currentlyOn });
  });

  byId("btnAdminLogout")?.addEventListener("click", async () => {
    try {
      await postJson("/api/sd", { action: "logout" });
    } catch {
      showToast("退出失败，请重试");
      return;
    }
    bridgeDraft = "";
    closeLightbox();
    state.jobs = [];
    renderJobs();
    location.reload();
  });

  byId("btnClearFailed")?.addEventListener("click", () => {
    void runAdminAction({ action: "clear_failed" });
  });

  // 队列取消
  byId("activeQueueList")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-action="cancel"]');
    if (!btn?.dataset.id) return;
    void postJson<SdActionResponse>(
      "/api/sd",
      { action: "cancel_job", job_id: btn.dataset.id },
      { headers: authHeaders() },
    )
      .then((resp) => {
        showToast(resp.message || "已取消任务");
        return fetchStatus(false);
      })
      .catch((err) => {
        showToast(err instanceof Error ? err.message : "取消失败");
      });
  });

  // 点击画廊卡片打开灯箱
  byId("sdGalleryGrid")?.addEventListener("click", (e) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>('[data-action="open"]');
    if (!target?.dataset.id) return;
    openLightbox(target.dataset.id);
  });

  // 灯箱操作
  byId("btnLbReuse")?.addEventListener("click", () => {
    const job = state.jobs.find((j) => j.id === state.selectedJobId);
    if (!job) return;
    setMode("txt2img");
    const promptEl = byId<HTMLTextAreaElement>("promptInput");
    const negEl = byId<HTMLInputElement>("negPromptInput");
    const stepsEl = byId<HTMLInputElement>("stepsInput");
    const cfgEl = byId<HTMLInputElement>("cfgInput");
    const samplerEl = byId<HTMLSelectElement>("samplerSelect");
    const seedEl = byId<HTMLInputElement>("seedInput");
    if (promptEl) promptEl.value = job.prompt;
    if (negEl) negEl.value = job.negative_prompt;
    if (stepsEl) {
      stepsEl.value = String(job.steps);
      const sv = byId("stepsVal");
      if (sv) sv.textContent = String(job.steps);
    }
    if (cfgEl) {
      cfgEl.value = String(job.cfg);
      const cv = byId("cfgVal");
      if (cv) cv.textContent = job.cfg.toFixed(1);
    }
    if (samplerEl) samplerEl.value = job.sampler;
    if (seedEl) seedEl.value = String(job.actual_seed ?? job.seed);
    const lora = byId<HTMLSelectElement>("sdLora");
    if (lora) lora.value = job.lora;
    const vis = document.querySelector<HTMLInputElement>(
      `input[name="visibility"][value="${job.visibility}"]`,
    );
    vis?.click();
    setSize(job.width, job.height);
    closeLightbox();
    showToast("已将参数填入左侧创作台");
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  byId("btnLbSaveGallery")?.addEventListener("click", () => {
    if (!state.selectedJobId) return;
    void postJson<SdActionResponse>("/api/sd", {
      action: "save_to_gallery",
      job_id: state.selectedJobId,
    })
      .then((resp) => {
        showToast(resp.message || "已保存到视界画廊", 3400);
      })
      .catch((err) => {
        showToast(err instanceof Error ? err.message : "保存失败");
      });
  });

  byId("btnVisibility")?.addEventListener("click", () => {
    const job = state.jobs.find((j) => j.id === state.selectedJobId);
    if (!job || !state.isAdmin) return;
    if (job.visibility === "private" && !confirm("公开后所有访客均可查看原图和提示词，确认公开？"))
      return;
    closeLightbox();
    void runAdminAction({
      action: "set_visibility",
      job_id: job.id,
      visibility: job.visibility === "private" ? "public" : "private",
    });
  });
  for (const el of document.querySelectorAll<HTMLInputElement>('input[name="visibility"]')) {
    el.addEventListener("change", () => {
      const hint = byId("privacyHint");
      if (hint) hint.hidden = el.value !== "private";
    });
  }
  byId("btnLbDelete")?.addEventListener("click", () => {
    if (!state.selectedJobId || !confirm("确定删除这幅作品？")) return;
    const id = state.selectedJobId;
    closeLightbox();
    void runAdminAction({ action: "delete_job", job_id: id });
  });

  // 弹窗关闭绑定
  const closeAuth = () => {
    const m = byId("adminAuthModal");
    if (m) m.hidden = true;
  };
  const closeConfig = () => {
    const m = byId("configModal");
    if (m) m.hidden = true;
  };
  byId("btnCloseAuthModal")?.addEventListener("click", closeAuth);
  byId("btnCancelAuth")?.addEventListener("click", closeAuth);
  byId("btnCloseConfigModal")?.addEventListener("click", closeConfig);
  byId("btnCancelConfig")?.addEventListener("click", closeConfig);
  byId("btnCloseLightbox")?.addEventListener("click", closeLightbox);

  bindModalDismiss(byId("adminAuthModal"), closeAuth);
  bindModalDismiss(byId("configModal"), closeConfig);
  bindModalDismiss(byId("lightboxModal"), closeLightbox);
}

initAppShell({ activePage: "studio" });
bindEvents();
void fetchStatus(false);
