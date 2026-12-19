import { BACKEND_ORIGIN } from "../../shared/backend";
import type {
  SdActionResponse,
  SdConfig,
  SdEngine,
  SdJobItem,
  SdJobMode,
  SdJobStatus,
  SdModelPresetId,
  SdStatusResponse,
  SdWorkerState,
  SdWorkerStatus,
} from "../../shared/types";
import { ensureGalleryTables, ensureSdTables, readSdSecrets, writeSdSecret } from "../_lib/db";
import type { Env } from "../_lib/env";
import {
  DEFAULT_GDRIVE_ROOT_FOLDER_ID,
  ensureGDriveStudioFolders,
  fetchGDriveFileStream,
  getGDriveAccessToken,
  getGDriveCredentials,
  listGDriveFolderFiles,
  nativeDriveFile,
} from "../_lib/gdrive";
import { getErrorMessage, noContentOptions, noStoreJsonResponse, readJsonBody } from "../_lib/http";
import {
  SD_MODEL_PRESETS,
  fetchKaggleKernelStatus,
  generateSessionToken,
  getKaggleCredentials,
  isValidPresetId,
  pushKaggleWorkerKernel,
  resolveModelSpec,
  sha256Hex,
  verifyWorkerToken,
} from "../_lib/kaggle";
import { recoverJobs, studioAdmin, studioLogin, studioOwner, weekStart } from "../_lib/sd-session";
/**
 * Kaggle GPU AI 画室控制面 API (/api/sd)
 * - 公开查询公开作品和提交文生图，按浏览器身份取消和删除自己的公开任务
 * - 管理员（ADMIN_PASSWORD）：私密作品、工作流、收录画廊、修改引擎/模型/Google Drive/唤醒/休眠配置、检测网盘模型、手动唤醒/休眠 Kaggle GPU、动态开关原生 UI Tunnel、删除作品
 * - Kaggle Worker（X-SD-Worker-Token）：心跳上报、任务认领、进度更新、失败回传、按授权模型读取文件
 */
import { removeStudioAsset, retryDrive } from "./sd-image";

const HEARTBEAT_TTL_MS = 95_000;
const WAKING_TTL_MS = 12 * 60_000;
const MAX_PROMPT_LEN = 2000;
const MAX_NEG_PROMPT_LEN = 1200;
const MAX_WORKFLOW_BYTES = 64 * 1024;
const MAX_INPUT_IMAGE_LEN = 2 * 1024 * 1024;

function isValidImageDataUrl(value: string): boolean {
  return /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value);
}

const ALLOWED_SAMPLERS = new Set([
  "euler",
  "euler_ancestral",
  "dpmpp_2m",
  "dpmpp_sde",
  "dpmpp_2m_sde",
  "lcm",
  "ddim",
]);

interface SdConfigRow {
  paused: number;
  user_limit: number;
  queue_limit: number;
  max_gpus: number;
  split_engines: number;
  relay_mode: string;
  aux_models: string;
  engine: string;
  model_preset: string;
  model_url: string;
  model_filename: string;
  kaggle_slug: string;
  kaggle_datasets: string;
  use_gdrive?: number;
  gdrive_root_folder_id?: string;
  enable_tunnel: number;
  idle_timeout_min: number;
  auto_wake: number;
  default_steps: number;
  default_cfg: number;
  default_width: number;
  default_height: number;
  updated_at: number;
}

interface SdWorkerRow {
  gpu_count: number;
  week: number;
  online_ms: number;
  status: string;
  active_engine: string;
  gpu_name: string;
  vram_used_mb: number;
  vram_total_mb: number;
  loaded_model: string;
  tunnel_url: string;
  secondary_url: string;
  status_message: string;
  current_job_id: string;
  kaggle_status: string;
  stop_requested: number;
  tunnel_requested: number;
  session_token_hash: string;
  session_started_at: number;
  last_heartbeat_at: number;
  updated_at: number;
}

interface SdJobRow {
  visibility: string;
  owner_hash: string;
  slot: number | null;
  lora: string;
  init_image_data?: string;
  denoise?: number;
  controlnet_model?: string;
  controlnet_weight?: number;
  control_image_data?: string;
  lease: string;
  id: string;
  prompt: string;
  negative_prompt: string;
  engine: string;
  mode: string;
  workflow_json: string;
  width: number;
  height: number;
  steps: number;
  cfg: number;
  seed: number;
  sampler: string;
  nickname: string;
  status: string;
  progress: number;
  progress_text: string;
  error_message: string;
  image_mime: string;
  image_size: number;
  gdrive_file_id?: string;
  gdrive_meta_id?: string;
  actual_seed: number | null;
  model_used: string;
  duration_ms: number;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function clampFloat(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num * 100) / 100));
}

function clampDimension(value: unknown, fallback: number): number {
  const raw = clampInt(value, 256, 1536, fallback);
  return Math.max(256, Math.min(1536, Math.round(raw / 64) * 64));
}

function normalizeEngine(value: unknown, fallback: SdEngine = "comfyui"): SdEngine {
  return value === "forge" ? "forge" : value === "comfyui" ? "comfyui" : fallback;
}

function normalizeWorkerStatus(value: unknown): SdWorkerStatus {
  switch (value) {
    case "waking":
    case "starting":
    case "ready":
    case "busy":
    case "stopping":
    case "error":
      return value;
    default:
      return "offline";
  }
}

function mapConfigRow(row: SdConfigRow | null): SdConfig {
  const now = Date.now();
  return {
    paused: Boolean(row?.paused),
    user_limit: row?.user_limit || 5,
    queue_limit: row?.queue_limit || 20,
    max_gpus: row?.max_gpus || 1,
    split_engines: row?.split_engines === 1,
    relay_mode:
      row?.relay_mode === "relay" || row?.relay_mode === "quick" ? row.relay_mode : "auto",
    aux_models: row?.aux_models || "",
    engine: normalizeEngine(row?.engine, "comfyui"),
    model_preset: isValidPresetId(row?.model_preset) ? row.model_preset : "sdxl_turbo",
    model_url: row?.model_url || "",
    model_filename: row?.model_filename || "",
    kaggle_slug: row?.kaggle_slug || "web-cenj-sd-worker",
    kaggle_datasets: row?.kaggle_datasets || "",
    use_gdrive: row && row.use_gdrive !== undefined ? Number(row.use_gdrive) === 1 : true,
    gdrive_root_folder_id:
      (row?.gdrive_root_folder_id || "").trim() || DEFAULT_GDRIVE_ROOT_FOLDER_ID,
    enable_tunnel: Number(row?.enable_tunnel || 0) === 1,
    idle_timeout_min: clampInt(row?.idle_timeout_min, 5, 120, 30),
    auto_wake: row ? Number(row.auto_wake) === 1 : true,
    default_steps: clampInt(row?.default_steps, 1, 50, 4),
    default_cfg: clampFloat(row?.default_cfg, 0, 20, 1.0),
    default_width: clampDimension(row?.default_width, 768),
    default_height: clampDimension(row?.default_height, 768),
    updated_at: Number(row?.updated_at) || now,
  };
}

function computeEffectiveWorkerState(
  row: SdWorkerRow | null,
  includeTunnelUrl: boolean,
  now = Date.now(),
): SdWorkerState {
  const rawStatus = normalizeWorkerStatus(row?.status);
  const lastHb = Number(row?.last_heartbeat_at) || 0;
  const sessionStart = Number(row?.session_started_at) || 0;
  const hbAgeMs = lastHb > 0 ? Math.max(0, now - lastHb) : null;
  const hbAgeSec = hbAgeMs !== null ? Math.round(hbAgeMs / 1000) : null;

  let effectiveStatus: SdWorkerStatus = rawStatus;
  if (rawStatus === "ready" || rawStatus === "busy" || rawStatus === "stopping") {
    if (hbAgeMs === null || hbAgeMs > HEARTBEAT_TTL_MS) {
      effectiveStatus = "offline";
    }
  } else if (rawStatus === "starting") {
    const startAge = lastHb > 0 ? now - lastHb : now - sessionStart;
    if (startAge > WAKING_TTL_MS) {
      effectiveStatus = "offline";
    }
  } else if (rawStatus === "waking") {
    const wakeAge = sessionStart > 0 ? now - sessionStart : WAKING_TTL_MS + 1;
    if (
      wakeAge > WAKING_TTL_MS ||
      row?.kaggle_status === "error" ||
      row?.kaggle_status === "complete"
    ) {
      effectiveStatus = row?.kaggle_status === "error" ? "error" : "offline";
    }
  }

  const live =
    (effectiveStatus === "ready" || effectiveStatus === "busy") && row?.tunnel_requested === 1;
  const rawTunnelUrl = live ? row.tunnel_url : "";
  const secondary = live && row.gpu_count === 2 ? row.secondary_url : "";
  const tunnelAvailable = Boolean(rawTunnelUrl);

  return {
    status: effectiveStatus,
    raw_status: rawStatus,
    gpu_count: row?.gpu_count || 1,
    online_ms: row?.week === weekStart() ? row.online_ms : 0,
    active_engine:
      row?.active_engine === "comfyui" || row?.active_engine === "forge" ? row.active_engine : "",
    gpu_name: row?.gpu_name || "",
    vram_used_mb: Number(row?.vram_used_mb) || 0,
    vram_total_mb: Number(row?.vram_total_mb) || 0,
    loaded_model: row?.loaded_model || "",
    tunnel_available: tunnelAvailable || Boolean(secondary),
    ...(includeTunnelUrl && secondary ? { secondary_url: secondary } : {}),
    ...(includeTunnelUrl && tunnelAvailable ? { tunnel_url: rawTunnelUrl } : {}),
    status_message:
      effectiveStatus === "offline" && rawStatus !== "offline" && rawStatus !== "error"
        ? "算力会话已休眠或超时离线"
        : row?.status_message || "",
    current_job_id: includeTunnelUrl && effectiveStatus === "busy" ? row?.current_job_id || "" : "",
    kaggle_status: row?.kaggle_status || "",
    stop_requested: Number(row?.stop_requested || 0) === 1,
    tunnel_requested: Number(row?.tunnel_requested || 0) === 1,
    session_started_at: sessionStart,
    last_heartbeat_at: lastHb,
    heartbeat_age_sec: hbAgeSec,
    updated_at: Number(row?.updated_at) || now,
  };
}

function mapJobRow(row: SdJobRow): SdJobItem {
  const status = (
    row.status === "queued" ||
    row.status === "running" ||
    row.status === "done" ||
    row.status === "failed" ||
    row.status === "cancelled"
      ? row.status
      : "queued"
  ) as SdJobStatus;
  const gdriveId = (row.gdrive_file_id || "").trim();
  return {
    id: row.id,
    visibility: row.visibility === "private" ? "private" : "public",
    slot: row.slot,
    mine: false,
    lora: row.lora || "",
    ...(row.denoise !== undefined ? { denoise: Number(row.denoise) || 0.7 } : {}),
    ...(row.init_image_data ? { has_init_image: true } : {}),
    ...(row.controlnet_model ? { controlnet_model: row.controlnet_model } : {}),
    ...(row.controlnet_weight !== undefined
      ? { controlnet_weight: Number(row.controlnet_weight) }
      : {}),
    ...(row.control_image_data ? { has_control_image: true } : {}),
    prompt: row.prompt,
    negative_prompt: row.negative_prompt || "",
    engine: normalizeEngine(row.engine, "comfyui"),
    mode: row.mode === "workflow" ? "workflow" : row.mode === "img2img" ? "img2img" : "txt2img",
    width: Number(row.width) || 768,
    height: Number(row.height) || 768,
    steps: Number(row.steps) || 4,
    cfg: Number(row.cfg ?? 1),
    seed: Number(row.seed ?? -1),
    sampler: row.sampler || "euler_ancestral",
    nickname: row.nickname || "访客",
    status,
    progress: clampInt(row.progress, 0, 100, 0),
    progress_text: row.progress_text || "",
    error_message: row.error_message || "",
    image_url:
      status === "done" && (Number(row.image_size) > 0 || Boolean(gdriveId))
        ? `/api/sd-image?id=${encodeURIComponent(row.id)}`
        : null,
    image_mime: row.image_mime || "",
    image_size: Number(row.image_size) || 0,
    storage_backend: gdriveId ? "gdrive" : "d1",

    actual_seed:
      row.actual_seed === null || row.actual_seed === undefined ? null : Number(row.actual_seed),
    model_used: row.model_used || "",
    duration_ms: Number(row.duration_ms) || 0,
    created_at: Number(row.created_at) || 0,
    started_at:
      row.started_at === null || row.started_at === undefined ? null : Number(row.started_at),
    finished_at:
      row.finished_at === null || row.finished_at === undefined ? null : Number(row.finished_at),
  };
}

function resolveSiteOrigin(request: Request): string {
  const reqOrigin = new URL(request.url).origin;
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(reqOrigin)) {
    return BACKEND_ORIGIN;
  }
  return reqOrigin;
}

async function readConfigAndWorker(db: D1Database): Promise<{
  config: SdConfig;
  workerRow: SdWorkerRow | null;
  d1Secrets: Record<string, string>;
}> {
  const [configRow, workerRow, d1Secrets] = await Promise.all([
    db.prepare("SELECT * FROM sd_config WHERE id = 'main'").first<SdConfigRow>(),
    db.prepare("SELECT * FROM sd_worker WHERE id = 'main'").first<SdWorkerRow>(),
    readSdSecrets(db),
  ]);
  return {
    config: mapConfigRow(configRow ?? null),
    workerRow: workerRow ?? null,
    d1Secrets,
  };
}

async function triggerKaggleWake(options: {
  db: D1Database;
  env: Env;
  request: Request;
  config: SdConfig;
  d1Secrets: Record<string, string>;
}): Promise<{ ok: boolean; ref?: string; url?: string; error?: string }> {
  const creds = getKaggleCredentials(options.env, options.d1Secrets);
  if (!creds) {
    return {
      ok: false,
      error: "尚未配置 Kaggle 凭据，请在「配置算力」填写或配置环境变量",
    };
  }

  const now = Date.now();
  const sessionToken = generateSessionToken();
  const sessionTokenHash = await sha256Hex(sessionToken);
  const siteOrigin = resolveSiteOrigin(options.request);

  await recoverJobs(options.db);
  const lock = await options.db
    .prepare(`
      UPDATE sd_worker
      SET status = 'waking',
          active_engine = ?,
          tunnel_url = '', secondary_url = '',
          status_message = ?,
          last_heartbeat_at=0,current_job_id = '',
          kaggle_status = 'queued',
          stop_requested = 0,
          tunnel_requested = ?,
          session_token_hash = ?,
          session_started_at = ?,
          updated_at = ?
      WHERE id = 'main' AND (status IN ('offline','error')
       OR (status='waking' AND session_started_at<?)
       OR (status='starting' AND last_heartbeat_at<?)
       OR (status IN ('ready','busy','stopping') AND last_heartbeat_at<?))
    `)
    .bind(
      options.config.engine,
      `已向 Kaggle 推送 ${options.config.engine === "forge" ? "SD WebUI Forge" : "ComfyUI"} GPU 算力任务，正在排队分配显卡…`,
      options.config.enable_tunnel ? 1 : 0,
      sessionTokenHash,
      now,
      now,
      now - WAKING_TTL_MS,
      now - WAKING_TTL_MS,
      now - HEARTBEAT_TTL_MS,
    )
    .run();

  if (!lock.meta.changes) return { ok: false, error: "GPU 已启动或正在唤醒" };
  const pushRes = await pushKaggleWorkerKernel({
    username: creds.username,
    key: creds.key,
    kaggleSlug: options.config.kaggle_slug,
    kaggleDatasets: options.config.kaggle_datasets,
    siteOrigin,
    sessionToken,
  });

  if (!pushRes.ok) {
    await options.db
      .prepare(
        "UPDATE sd_worker SET status = 'error', status_message = ?, kaggle_status = 'error', session_token_hash='',updated_at = ? WHERE id = 'main' AND session_token_hash=? AND status='waking'",
      )
      .bind(pushRes.error || "唤醒 Kaggle GPU 失败", now, sessionTokenHash)
      .run();
    return pushRes;
  }

  return pushRes;
}

export const onRequestOptions: PagesFunction<Env> = async () => {
  return noContentOptions("GET, POST, OPTIONS");
};

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const db = env.DB;

  if (!db) {
    return noStoreJsonResponse({ status: "error", message: "Cloudflare D1 数据库未绑定" }, 503);
  }

  try {
    await ensureSdTables(db);
    const url = new URL(request.url);
    const refreshKaggle = url.searchParams.get("refresh_kaggle") === "1";
    const limit = clampInt(url.searchParams.get("limit") ?? 40, 1, 100, 40);

    const isAdmin = await studioAdmin(db, env, request);
    const owner = await studioOwner(request);
    await recoverJobs(db);

    const { config, workerRow: initialWorkerRow, d1Secrets } = await readConfigAndWorker(db);
    const creds = getKaggleCredentials(env, d1Secrets);
    let workerRow = initialWorkerRow;

    if (
      refreshKaggle &&
      creds &&
      workerRow?.status === "waking" &&
      Date.now() - workerRow.updated_at > 15000
    ) {
      const kStatus = await fetchKaggleKernelStatus({
        username: creds.username,
        key: creds.key,
        kaggleSlug: config.kaggle_slug,
      });
      if (kStatus.ok && kStatus.status) {
        const now = Date.now();
        let nextStatus = workerRow?.status || "offline";
        let nextMsg = workerRow?.status_message || "";
        if (kStatus.status === "error") {
          nextStatus = "error";
          nextMsg = kStatus.failureMessage || "Kaggle Notebook 运行出错";
        } else if (kStatus.status === "complete" && nextStatus === "waking") {
          nextStatus = "offline";
          nextMsg = "Kaggle Notebook 已结束运行";
        } else if (kStatus.status === "running" && nextStatus === "waking") {
          nextMsg = "Kaggle GPU 实例已分配，正在初始化环境并启动引擎…";
        }

        await db
          .prepare(
            "UPDATE sd_worker SET kaggle_status = ?, status = ?, status_message = ?, updated_at = ? WHERE id = 'main' AND status='waking' AND updated_at=?",
          )
          .bind(kStatus.status, nextStatus, nextMsg, now, workerRow.updated_at)
          .run();

        const refreshed = await db
          .prepare("SELECT * FROM sd_worker WHERE id = 'main'")
          .first<SdWorkerRow>();
        if (refreshed) {
          workerRow = refreshed;
        }
      }
    }

    if (
      config.auto_wake &&
      creds &&
      !workerRow?.stop_requested &&
      (workerRow?.status === "ready" || workerRow?.status === "busy") &&
      computeEffectiveWorkerState(workerRow, false).status === "offline" &&
      (await db.prepare("SELECT 1 FROM sd_jobs WHERE status='queued' LIMIT 1").first())
    ) {
      await triggerKaggleWake({ db, env, request, config, d1Secrets });
      workerRow = await db.prepare("SELECT * FROM sd_worker WHERE id='main'").first<SdWorkerRow>();
    }
    const jobsResult = await db
      .prepare(
        `SELECT id, prompt, negative_prompt, engine, mode, width, height, steps, cfg, seed, sampler,
          nickname, status, progress, progress_text, error_message, image_mime, image_size,
          gdrive_file_id, gdrive_meta_id, actual_seed, model_used, duration_ms, created_at,
          started_at, finished_at, visibility, owner_hash, slot, lora,
          denoise, controlnet_model, controlnet_weight,
          CASE WHEN init_image_data != '' THEN '1' ELSE '' END AS init_image_data,
          CASE WHEN control_image_data != '' THEN '1' ELSE '' END AS control_image_data
         FROM sd_jobs WHERE archived=0 AND (visibility='public' OR ?=1)
         ORDER BY status IN ('queued','running') DESC,created_at DESC LIMIT ?`,
      )
      .bind(Number(isAdmin), limit)
      .all<SdJobRow>();

    const jobs = jobsResult.results.map((row) => ({
      ...mapJobRow(row),
      mine: !!owner && owner === row.owner_hash,
      error_message: isAdmin
        ? row.error_message || ""
        : row.status === "failed"
          ? "渲染失败，请联系管理员"
          : "",
    }));
    const worker = computeEffectiveWorkerState(workerRow, isAdmin);
    if (!isAdmin) {
      worker.status_message = worker.status === "error" ? "算力暂时不可用" : "";
      worker.loaded_model = "";
    }
    const gdCreds = getGDriveCredentials(env, config.gdrive_root_folder_id, d1Secrets);

    if (
      config.use_gdrive &&
      gdCreds &&
      (await db
        .prepare("SELECT 1 FROM sd_jobs WHERE retry_drive>0 AND retry_drive<=? LIMIT 1")
        .bind(Date.now())
        .first())
    ) {
      context.waitUntil(
        retryDrive(db, env, config.gdrive_root_folder_id, d1Secrets).catch(() => undefined),
      );
    }
    const kaggleUserHint = (d1Secrets.kaggle_username || env.KAGGLE_USERNAME || "").trim();
    const hasKaggleKey = Boolean((d1Secrets.kaggle_key || env.KAGGLE_KEY || "").trim());
    const bridgeUrlHint = (d1Secrets.gdrive_bridge_url || env.GDRIVE_BRIDGE_URL || "").trim();
    const hasBridgeSecret = Boolean(
      (d1Secrets.gdrive_bridge_secret || env.GDRIVE_BRIDGE_SECRET || "").trim(),
    );

    const payload: SdStatusResponse = {
      status: "ok",
      server_time: Date.now(),
      is_admin: isAdmin,
      kaggle_configured: Boolean(creds),
      ...(isAdmin && kaggleUserHint ? { kaggle_username_hint: kaggleUserHint } : {}),
      ...(isAdmin ? { has_kaggle_key: hasKaggleKey } : {}),
      gdrive_configured: Boolean(gdCreds),
      gdrive_mode: gdCreds ? gdCreds.mode : "none",
      ...(isAdmin && bridgeUrlHint ? { gdrive_bridge_url_hint: bridgeUrlHint } : {}),
      ...(isAdmin ? { has_gdrive_bridge_secret: hasBridgeSecret } : {}),
      config: isAdmin
        ? config
        : {
            ...config,
            model_url: "",
            model_filename: "",
            kaggle_datasets: "",
            kaggle_slug: "",
            gdrive_root_folder_id: "",
          },
      worker,
      jobs,
      presets: [...SD_MODEL_PRESETS],
    };

    return noStoreJsonResponse(payload);
  } catch (err) {
    return noStoreJsonResponse({ status: "error", message: getErrorMessage(err) }, 500);
  }
};

interface SdPostBody extends Record<string, unknown> {
  action?: string;
  prompt?: string;
  negative_prompt?: string;
  engine?: string;
  mode?: string;
  workflow_json?: string;
  width?: number;
  height?: number;
  steps?: number;
  cfg?: number;
  seed?: number;
  sampler?: string;
  nickname?: string;
  job_id?: string;
  // Admin config fields
  model_preset?: string;
  model_url?: string;
  model_filename?: string;
  kaggle_slug?: string;
  kaggle_datasets?: string;
  use_gdrive?: boolean;
  gdrive_root_folder_id?: string;
  enable_tunnel?: boolean;
  idle_timeout_min?: number;
  auto_wake?: boolean;
  default_steps?: number;
  default_cfg?: number;
  default_width?: number;
  default_height?: number;
  kaggle_username?: string;
  kaggle_key?: string;
  gdrive_bridge_url?: string;
  gdrive_bridge_secret?: string;
  // Worker heartbeat/progress fields
  status?: string;
  active_engine?: string;
  gpu_name?: string;
  vram_used_mb?: number;
  vram_total_mb?: number;
  loaded_model?: string;
  tunnel_url?: string;
  status_message?: string;
  current_job_id?: string;
  progress?: number;
  progress_text?: string;
  error_message?: string;
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const db = env.DB;

  if (!db) {
    return noStoreJsonResponse({ status: "error", message: "Cloudflare D1 数据库未绑定" }, 503);
  }

  try {
    await ensureSdTables(db);
    const parsed = await readJsonBody<SdPostBody>(request);
    if (!parsed.ok) {
      return noStoreJsonResponse({ status: "error", message: "请求体必须是合法 JSON" }, 400);
    }
    const body = parsed.data;
    const action = typeof body.action === "string" ? body.action.trim() : "";

    if (!action) {
      return noStoreJsonResponse({ status: "error", message: "缺少 action 参数" }, 400);
    }

    const { config, workerRow, d1Secrets } = await readConfigAndWorker(db);

    // =========================================================================
    if (action === "login" || action === "logout") return studioLogin(db, env, request, body);
    const admin = await studioAdmin(db, env, request, body);
    const owner = await studioOwner(request);
    const reject = (message: string, status = 409) =>
      noStoreJsonResponse({ status: "error", message }, status);
    // 1. 公开生图动作
    // =========================================================================
    if (action === "create_job") {
      const mode: SdJobMode =
        body.mode === "workflow" ? "workflow" : body.mode === "img2img" ? "img2img" : "txt2img";
      if (config.paused && !admin) return reject("管理员已暂停接单");
      if (mode === "workflow" && !admin) return reject("自定义工作流需要管理员权限", 401);
      const visibility = body.visibility === "private" ? "private" : "public";
      const auxList = config.aux_models
        .split("\n")
        .map((v) => v.trim())
        .filter(Boolean);
      const lora = String(body.lora || "");
      if (lora && !auxList.includes(`loras/${lora}`)) return reject("LoRA 未开放");
      const controlnetModel = String(body.controlnet_model || "").trim();
      if (controlnetModel && !auxList.includes(`controlnet/${controlnetModel}`)) {
        return reject("ControlNet 模型未开放");
      }
      const prompt =
        typeof body.prompt === "string" ? body.prompt.trim().slice(0, MAX_PROMPT_LEN) : "";
      const negativePrompt =
        typeof body.negative_prompt === "string"
          ? body.negative_prompt.trim().slice(0, MAX_NEG_PROMPT_LEN)
          : "";
      const rawWorkflow = typeof body.workflow_json === "string" ? body.workflow_json.trim() : "";

      const initImageData =
        mode === "img2img" && typeof body.init_image_data === "string"
          ? body.init_image_data.trim()
          : "";
      if (mode === "img2img") {
        if (!initImageData) {
          return noStoreJsonResponse({ status: "error", message: "请先上传参考图" }, 400);
        }
        if (initImageData.length > MAX_INPUT_IMAGE_LEN || !isValidImageDataUrl(initImageData)) {
          return noStoreJsonResponse(
            { status: "error", message: "参考图格式不支持或体积过大（请控制在 1.5MB 以内）" },
            400,
          );
        }
      }
      const denoise = mode === "img2img" ? clampFloat(body.denoise, 0.05, 1.0, 0.7) : 1.0;

      const controlImageData =
        controlnetModel && typeof body.control_image_data === "string"
          ? body.control_image_data.trim()
          : "";
      if (controlnetModel) {
        if (!controlImageData) {
          return noStoreJsonResponse(
            { status: "error", message: "启用 ControlNet 时请上传控制图" },
            400,
          );
        }
        if (
          controlImageData.length > MAX_INPUT_IMAGE_LEN ||
          !isValidImageDataUrl(controlImageData)
        ) {
          return noStoreJsonResponse(
            { status: "error", message: "控制图格式不支持或体积过大（请控制在 1.5MB 以内）" },
            400,
          );
        }
      }
      const controlnetWeight = controlnetModel
        ? clampFloat(body.controlnet_weight, 0.0, 2.0, 0.8)
        : 0.8;

      if ((mode === "txt2img" || mode === "img2img") && !prompt) {
        return noStoreJsonResponse({ status: "error", message: "请输入提示词（Prompt）" }, 400);
      }

      if (mode === "workflow") {
        if (!rawWorkflow) {
          return noStoreJsonResponse(
            { status: "error", message: "请粘贴 ComfyUI API Workflow JSON" },
            400,
          );
        }
        if (rawWorkflow.length > MAX_WORKFLOW_BYTES) {
          return noStoreJsonResponse(
            { status: "error", message: "工作流 JSON 不能超过 64 KB" },
            400,
          );
        }
        try {
          const obj = JSON.parse(rawWorkflow);
          if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
            return noStoreJsonResponse(
              { status: "error", message: "工作流必须是 ComfyUI API 导出的 JSON 对象" },
              400,
            );
          }
        } catch {
          return noStoreJsonResponse({ status: "error", message: "工作流 JSON 格式有误" }, 400);
        }
      }

      const engine = config.engine;
      const current = computeEffectiveWorkerState(workerRow, false);
      if (mode === "workflow" && engine !== "comfyui") return reject("工作流需要 ComfyUI 引擎");
      if (
        ["busy", "ready", "starting"].includes(current.status) &&
        current.active_engine &&
        current.active_engine !== engine
      )
        return reject("切换引擎后请先重启算力");
      await recoverJobs(db);
      const width = clampDimension(body.width, config.default_width);
      const height = clampDimension(body.height, config.default_height);
      const steps = clampInt(body.steps, 1, 50, config.default_steps);
      const cfg = clampFloat(body.cfg, 0, 20, config.default_cfg);
      const rawSeed = Number(body.seed);
      const seed =
        Number.isFinite(rawSeed) && rawSeed >= 0
          ? Math.min(2_147_483_647, Math.floor(rawSeed))
          : -1;
      const samplerRaw = typeof body.sampler === "string" ? body.sampler.trim() : "euler_ancestral";
      const sampler = ALLOWED_SAMPLERS.has(samplerRaw) ? samplerRaw : "euler_ancestral";
      const nickname =
        (typeof body.nickname === "string" ? body.nickname.trim().slice(0, 24) : "") || "访客";

      const jobId = `sd_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`;
      const now = Date.now();
      const displayPrompt = prompt || "[ComfyUI 自定义工作流]";

      const inserted = await db
        .prepare(`
          INSERT INTO sd_jobs (
            id, prompt, negative_prompt, engine, mode, workflow_json,
            width, height, steps, cfg, seed, sampler, nickname,
            status, progress, progress_text, created_at, visibility, owner_hash, lora,
            init_image_data, denoise, controlnet_model, controlnet_weight, control_image_data
          ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, '排队等待 GPU 算力…', ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE (SELECT COUNT(*) FROM sd_jobs WHERE status IN ('queued','running'))<?
          AND (?=1 OR (SELECT COUNT(*) FROM sd_jobs WHERE status IN ('queued','running') AND owner_hash=?)<?)
        `)
        .bind(
          jobId,
          displayPrompt,
          negativePrompt,
          engine,
          mode,
          mode === "workflow" ? rawWorkflow : "",
          width,
          height,
          steps,
          cfg,
          seed,
          sampler,
          nickname,
          now,
          visibility,
          owner,
          lora,
          initImageData,
          denoise,
          controlnetModel,
          controlnetWeight,
          controlImageData,
          config.queue_limit,
          Number(admin),
          owner,
          config.user_limit,
        )
        .run();

      if (!inserted.meta.changes) return reject("排队数量已达上限，请稍后再试", 429);
      const createdRow = await db
        .prepare("SELECT * FROM sd_jobs WHERE id = ?")
        .bind(jobId)
        .first<SdJobRow>();

      const effectiveWorker = computeEffectiveWorkerState(workerRow, false, now);
      let autoWoke = false;
      let wakeError: string | undefined;
      if (
        config.auto_wake &&
        (effectiveWorker.status === "offline" ||
          (effectiveWorker.status === "error" && now - effectiveWorker.updated_at > 60000)) &&
        getKaggleCredentials(env, d1Secrets)
      ) {
        const wakeRes = await triggerKaggleWake({ db, env, request, config, d1Secrets });
        if (wakeRes.ok) {
          autoWoke = true;
        } else {
          wakeError = wakeRes.error;
        }
      }

      const resp: SdActionResponse = {
        status: "ok",
        message: autoWoke ? "任务已入队，正在自动唤醒 Kaggle GPU…" : "任务已加入渲染队列",
        job: createdRow && (visibility === "public" || admin) ? mapJobRow(createdRow) : undefined,

        auto_woke: autoWoke,
        ...(wakeError ? { wake_error: admin ? wakeError : "算力暂未启动，请稍后查看队列" } : {}),
      };
      return noStoreJsonResponse(resp);
    }

    if (action === "cancel_job") {
      const jobId = typeof body.job_id === "string" ? body.job_id.trim() : "";
      if (!jobId) {
        return noStoreJsonResponse({ status: "error", message: "缺少 job_id" }, 400);
      }
      const res = await db
        .prepare(`UPDATE sd_jobs SET status='cancelled',lease='',progress_text='已取消',finished_at=?
      WHERE id=? AND status IN ('queued','running') AND (?=1 OR (visibility='public' AND owner_hash=? AND owner_hash!=''))`)
        .bind(Date.now(), jobId, Number(admin), owner)
        .run();

      const changes = Number((res.meta as { changes?: number } | undefined)?.changes ?? 0);
      if (changes === 0) {
        return noStoreJsonResponse({ status: "error", message: "任务不可取消或不属于你" }, 409);
      }
      return noStoreJsonResponse({ status: "ok", message: "任务已取消" });
    }

    if (action === "save_to_gallery") {
      if (!admin) return reject("仅管理员可以收录作品", 401);
      const jobId = typeof body.job_id === "string" ? body.job_id.trim() : "";
      if (!jobId) {
        return noStoreJsonResponse({ status: "error", message: "缺少 job_id" }, 400);
      }
      const job = await db
        .prepare(
          "SELECT * FROM sd_jobs WHERE id = ? AND status = 'done' AND visibility='public' AND archived=0",
        )
        .bind(jobId)
        .first<SdJobRow>();
      if (!job) {
        return noStoreJsonResponse({ status: "error", message: "未找到已完成的成图" }, 404);
      }

      await ensureGalleryTables(db);
      const mediaId = `med_${job.id}`;
      const now = Date.now();
      const totalBytes = job.image_size;
      const title = job.prompt.slice(0, 48) || "AI 画室作品";
      const desc = `AI 画室 · ${job.engine === "forge" ? "SD Forge" : "ComfyUI"} · ${job.model_used || "SDXL"} · ${job.steps} 步 · Seed ${job.actual_seed ?? job.seed}`;

      await db
        .prepare(`
          INSERT INTO media_items (
            id, kind, title, album, description, visibility, storage_tier,
            mime_type, file_size, width, height, duration, asset_url, asset_id,
            chunks_json, has_thumb, poster_url, downloads, created_at, updated_at
          ) SELECT ?, 'photo', ?, 'AI 画室', ?, 'public', 'studio', ?, ?, ?, ?, 0, id, NULL, '[]', 0, '', 0, ?, ?
          FROM sd_jobs WHERE id=? AND visibility='public' AND archived=0 ON CONFLICT(id) DO NOTHING
        `)
        .bind(
          mediaId,
          title,
          desc,
          job.image_mime || "image/png",
          totalBytes,
          Number(job.width) || 768,
          Number(job.height) || 768,
          now,
          now,
          jobId,
        )
        .run();

      return noStoreJsonResponse({
        status: "ok",
        message: "已保存到「视界画廊 · AI 画室」相册",
        gallery_id: mediaId,
      });
    }

    // =========================================================================
    // 2. Worker 协议动作（需 X-SD-Worker-Token）
    // =========================================================================
    if (
      action === "worker_heartbeat" ||
      action === "worker_claim" ||
      action === "worker_progress" ||
      action === "worker_fail" ||
      action === "worker_relay" ||
      action === "worker_native" ||
      action === "worker_models"
    ) {
      const authed = await verifyWorkerToken(
        request,
        env,
        workerRow?.session_token_hash || "",
        body,
      );
      if (
        workerRow?.session_token_hash &&
        (Date.now() - workerRow.session_started_at > 13 * 3600000 ||
          computeEffectiveWorkerState(workerRow, false).status === "offline" ||
          workerRow.status === "error")
      )
        return reject("算力会话已过期", 401);
      if (!authed) {
        return noStoreJsonResponse({ status: "error", message: "Worker 通信令牌无效" }, 401);
      }

      const now = Date.now();
      const modelSpec = resolveModelSpec(config);

      if (action === "worker_relay") {
        const active = computeEffectiveWorkerState(workerRow, false);
        if (
          !config.enable_tunnel ||
          config.relay_mode === "quick" ||
          workerRow?.stop_requested ||
          !["ready", "busy"].includes(active.status) ||
          !["comfyui", "forge"].includes(String(body.engine)) ||
          (body.engine !== active.active_engine &&
            !(config.split_engines && active.gpu_count === 2))
        )
          return reject("未启用此原生中转", 403);
        return noStoreJsonResponse({ status: "ok", relay: true });
      }
      if (action === "worker_native") {
        const creds =
          config.use_gdrive && getGDriveCredentials(env, config.gdrive_root_folder_id, d1Secrets);
        if (!creds) return reject("请先配置 Drive");
        if (body.engine !== "forge" && body.engine !== "comfyui") return reject("未知引擎", 400);
        const name = `${body.engine}-settings.json`;
        let bytes: Uint8Array | undefined;
        let filename = name;
        let mime = "application/json";
        if (body.operation === "save") {
          if (!body.settings || typeof body.settings !== "object" || Array.isArray(body.settings))
            return reject("设置无效", 400);
          bytes = new TextEncoder().encode(JSON.stringify(body.settings));
          if (bytes.length > 4194304) return reject("设置过大", 413);
        } else if (body.operation === "image") {
          if (
            typeof body.name !== "string" ||
            !/^[a-f0-9]{64}\.(png|jpg|webp)$/.test(body.name) ||
            typeof body.data !== "string" ||
            body.data.length > 16777216
          )
            return reject("图片无效", 400);
          filename = `${body.engine}-${body.name}`;
          mime = `image/${body.name.endsWith(".jpg") ? "jpeg" : body.name.split(".").pop()}`;
          const raw = atob(body.data);
          bytes = new Uint8Array(raw.length);
          for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        } else if (body.operation !== "load") return reject("未知操作", 400);
        const { accessToken } = await getGDriveAccessToken(creds);
        const settings = await nativeDriveFile(
          accessToken,
          creds.rootFolderId,
          filename,
          bytes,
          mime,
        );
        return noStoreJsonResponse({ status: "ok", settings });
      }
      if (action === "worker_models") {
        const creds =
          config.use_gdrive && getGDriveCredentials(env, config.gdrive_root_folder_id, d1Secrets);
        if (!creds) return noStoreJsonResponse({ status: "ok", enabled: false });
        const { accessToken } = await getGDriveAccessToken(creds);
        const folders = await ensureGDriveStudioFolders(accessToken, creds.rootFolderId);
        if (body.operation === "cache") {
          if (
            body.name !== modelSpec.filename ||
            !Number.isSafeInteger(body.size) ||
            Number(body.size) <= 0 ||
            Number(body.size) > 32 * 1024 ** 3
          )
            return reject("模型不匹配");
          const init = await fetch(
            "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable",
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json",
                "X-Upload-Content-Type": "application/octet-stream",
                "X-Upload-Content-Length": String(body.size),
              },
              body: JSON.stringify({ name: modelSpec.filename, parents: [folders.checkpoints] }),
            },
          );
          if (!init.ok) return reject("模型缓存初始化失败", 502);
          return noStoreJsonResponse({ status: "ok", url: init.headers.get("Location") });
        }
        const folder =
          body.folder === "loras" || body.folder === "vae" || body.folder === "controlnet"
            ? body.folder
            : "checkpoints";
        const files = (await listGDriveFolderFiles(accessToken, folders[folder])).filter(
          (f) =>
            /^[^/\\]+\.safetensors$/i.test(f.name) &&
            (folder === "checkpoints"
              ? f.name.toLowerCase() === modelSpec.filename.toLowerCase()
              : config.aux_models.split("\n").includes(`${folder}/${f.name}`)),
        );
        if (body.file_id) {
          const file = files.find((f) => f.id === body.file_id);
          if (!file) return reject("模型不存在", 404);
          const upstream = await fetchGDriveFileStream(accessToken, file.id);
          return new Response(upstream.body, {
            headers: { "Cache-Control": "no-store", "Content-Length": String(file.size) },
          });
        }
        return noStoreJsonResponse({ status: "ok", enabled: true, files });
      }

      if (action === "worker_heartbeat") {
        const nextStatus = normalizeWorkerStatus(body.status);
        const activeEngine = normalizeEngine(body.active_engine, config.engine);
        const gpuName = typeof body.gpu_name === "string" ? body.gpu_name.slice(0, 120) : "";
        const vramUsed = clampInt(body.vram_used_mb, 0, 131_072, 0);
        const vramTotal = clampInt(body.vram_total_mb, 0, 131_072, 0);
        const loadedModel =
          typeof body.loaded_model === "string" ? body.loaded_model.slice(0, 160) : "";
        const validTunnel = (value: unknown) =>
          typeof value === "string" &&
          /^https:\/\/(?:[a-z0-9-]{1,63}\.trycloudflare\.com|cenj-(?:forge|comfyui)\.cenjing\.workers\.dev)(?:\/_studio#[a-f0-9]{64})?$/.test(
            value,
          )
            ? value
            : "";
        const tunnelUrl = validTunnel(body.tunnel_url);
        const statusMsg =
          typeof body.status_message === "string" ? body.status_message.slice(0, 240) : "";
        const currentJobId =
          typeof body.current_job_id === "string" ? body.current_job_id.slice(0, 80) : "";

        await db
          .prepare(`
            UPDATE sd_worker
            SET gpu_count=?,online_ms=CASE WHEN week=? THEN online_ms ELSE 0 END+
              CASE WHEN ?-last_heartbeat_at BETWEEN 0 AND 95000 AND status!='offline' THEN ?-last_heartbeat_at ELSE 0 END,
                week=?, session_token_hash=CASE WHEN ? IN ('offline','error') THEN '' ELSE session_token_hash END,
                status = ?,
                active_engine = ?,
                gpu_name = ?,
                vram_used_mb = ?,
                vram_total_mb = ?,
                loaded_model = ?,
                tunnel_url = ?, secondary_url = ?,
                status_message = ?,
                current_job_id = ?,
                kaggle_status = CASE WHEN ? = 'offline' THEN 'complete' ELSE 'running' END,
                stop_requested = CASE WHEN ? = 'offline' THEN 0 ELSE stop_requested END,
                last_heartbeat_at = ?,
                updated_at = ?
            WHERE id = 'main' AND session_token_hash=?
          `)
          .bind(
            clampInt(body.gpu_count, 1, 2, 1),
            weekStart(),
            now,
            now,
            weekStart(),
            nextStatus,
            nextStatus,
            activeEngine,
            gpuName,
            vramUsed,
            vramTotal,
            loadedModel,
            tunnelUrl,
            validTunnel(body.secondary_url),
            statusMsg,
            currentJobId,
            nextStatus,
            nextStatus,
            now,
            now,
            workerRow?.session_token_hash || "",
          )
          .run();

        return noStoreJsonResponse({
          status: "ok",
          config,
          model: modelSpec,
          stop_requested: Number(workerRow?.stop_requested || 0) === 1,
          tunnel_requested: Number(workerRow?.tunnel_requested || 0) === 1 || config.enable_tunnel,
        });
      }

      if (action === "worker_claim") {
        const stopRequested = Number(workerRow?.stop_requested || 0) === 1;
        const tunnelRequested =
          Number(workerRow?.tunnel_requested || 0) === 1 || config.enable_tunnel;

        if (stopRequested) {
          return noStoreJsonResponse({
            status: "ok",
            job: null,
            stop_requested: true,
            tunnel_requested: false,
            config,
            model: modelSpec,
          });
        }

        await recoverJobs(db);
        const slot = clampInt(body.slot, 0, 1, 0);
        if (slot >= (workerRow?.gpu_count || 1))
          return noStoreJsonResponse({ status: "ok", job: null });
        const lease = crypto.randomUUID();
        const job = await db
          .prepare(`UPDATE sd_jobs SET status='running',lease=?,slot=?,attempts=attempts+1,
          progress=5,progress_text='GPU 开始渲染…',started_at=?,last_progress=?
          WHERE id=(SELECT id FROM sd_jobs WHERE status='queued' AND engine=?
          ORDER BY created_at,rowid LIMIT 1)
          AND NOT EXISTS(SELECT 1 FROM sd_jobs WHERE status='running' AND slot=?)
          AND EXISTS(SELECT 1 FROM sd_worker WHERE id='main' AND session_token_hash=? AND stop_requested=0 AND status IN ('busy','ready'))
          RETURNING *`)
          .bind(
            lease,
            slot,
            now,
            now,
            workerRow?.active_engine || config.engine,
            slot,
            workerRow?.session_token_hash || "",
          )
          .first<SdJobRow>();
        return noStoreJsonResponse({
          status: "ok",
          job: job
            ? {
                ...mapJobRow(job),
                lease,
                workflow_json: job.workflow_json,
                init_image_data: job.init_image_data || "",
                control_image_data: job.control_image_data || "",
              }
            : null,
          stop_requested: false,
          tunnel_requested: tunnelRequested,
        });
      }

      const jobId = String(body.job_id || "");
      const lease = String(body.lease || "");
      if (!lease) return reject("任务凭据已过期");
      const updated =
        action === "worker_progress"
          ? await db
              .prepare(
                "UPDATE sd_jobs SET progress=?,progress_text=?,last_progress=? WHERE id=? AND status='running' AND lease=?",
              )
              .bind(
                clampInt(body.progress, 0, 99, 0),
                String(body.progress_text || "").slice(0, 120),
                now,
                jobId,
                lease,
              )
              .run()
          : await db
              .prepare(`UPDATE sd_jobs SET status=CASE WHEN attempts<2 THEN 'queued' ELSE 'failed' END,
          error_message=CASE WHEN attempts<2 THEN '' ELSE ? END,progress_text='渲染失败',progress=0,lease='',slot=NULL,
          finished_at=CASE WHEN attempts<2 THEN NULL ELSE ? END WHERE id=? AND status='running' AND lease=?`)
              .bind(String(body.error_message || "渲染失败").slice(0, 500), now, jobId, lease)
              .run();
      return noStoreJsonResponse({ status: "ok", cancelled: !updated.meta.changes });
    }

    if (action === "delete_job" || action === "set_visibility") {
      const id = String(body.job_id || "");
      await ensureGalleryTables(db);
      if (action === "set_visibility") {
        if (!admin) return reject("需要管理员密码", 401);
        const result = await db
          .prepare(`UPDATE sd_jobs SET visibility=? WHERE id=? AND archived=0 AND NOT EXISTS
          (SELECT 1 FROM media_items WHERE storage_tier='studio' AND asset_url=?)`)
          .bind(body.visibility === "private" ? "private" : "public", id, id)
          .run();
        if (!result.meta.changes) return reject("作品已收录，请先从视界画廊移除");
        return noStoreJsonResponse({ status: "ok", message: "可见性已更新" });
      }
      const existing = await db
        .prepare(`UPDATE sd_jobs SET archived=1 WHERE id=? AND status NOT IN ('running','queued')
        AND (?=1 OR (visibility='public' AND owner_hash=? AND owner_hash!='')) RETURNING gdrive_file_id,gdrive_meta_id`)
        .bind(id, Number(admin), owner)
        .first<{ gdrive_file_id: string; gdrive_meta_id: string }>();
      if (!existing) return reject("无法删除此作品", 403);
      if (
        await db
          .prepare("SELECT 1 FROM media_items WHERE storage_tier='studio' AND asset_url=?")
          .bind(id)
          .first()
      )
        return noStoreJsonResponse({ status: "ok", message: "已移出画室，画廊仍保留原图" });
      try {
        await removeStudioAsset(db, env, id);
      } catch {
        await db.prepare("UPDATE sd_jobs SET archived=0 WHERE id=?").bind(id).run();
        return reject("删除失败，请检查存储连接后重试", 502);
      }
      return noStoreJsonResponse({ status: "ok", message: "作品已删除" });
    }

    // =========================================================================
    // 3. 管理员配置与算力管控动作（必须校验 ADMIN_PASSWORD）
    // =========================================================================
    if (!admin) return reject("需要管理员密码", 401);
    if (action === "gdrive_status") {
      const rootOverride =
        typeof body.gdrive_root_folder_id === "string" && body.gdrive_root_folder_id.trim()
          ? body.gdrive_root_folder_id.trim()
          : config.gdrive_root_folder_id;
      const mergedSecrets: Record<string, string> = { ...d1Secrets };
      if (typeof body.gdrive_bridge_url === "string" && body.gdrive_bridge_url.trim()) {
        mergedSecrets.gdrive_bridge_url = body.gdrive_bridge_url.trim();
      }
      if (typeof body.gdrive_bridge_secret === "string" && body.gdrive_bridge_secret.trim()) {
        mergedSecrets.gdrive_bridge_secret = body.gdrive_bridge_secret.trim();
      }
      const gdCreds = getGDriveCredentials(env, rootOverride, mergedSecrets);
      if (!gdCreds) {
        return noStoreJsonResponse(
          {
            status: "error",
            message: "尚未配置 Google Drive 令牌桥（URL + 密钥）或 OAuth 环境变量",
          },
          503,
        );
      }

      const { accessToken } = await getGDriveAccessToken(gdCreds);
      const folders = await ensureGDriveStudioFolders(accessToken, gdCreds.rootFolderId);
      const [checkpoints, loras, vae, controlnet] = await Promise.all([
        listGDriveFolderFiles(accessToken, folders.checkpoints),
        listGDriveFolderFiles(accessToken, folders.loras),
        listGDriveFolderFiles(accessToken, folders.vae),
        listGDriveFolderFiles(accessToken, folders.controlnet),
      ]);

      return noStoreJsonResponse({
        status: "ok",
        message: `Google Drive (${gdCreds.mode === "bridge" ? "Apps Script 桥" : "OAuth"}) 连接正常：${checkpoints.length} 个主模型、${loras.length} 个 LoRA、${vae.length} 个 VAE、${controlnet.length} 个 ControlNet`,
        gdrive_folders: folders,
        gdrive_models: { checkpoints, loras, vae, controlnet },
      });
    }

    if (action === "update_config") {
      const now = Date.now();
      const nextEngine = normalizeEngine(body.engine, config.engine);
      if (
        nextEngine !== config.engine &&
        (await db
          .prepare("SELECT 1 FROM sd_jobs WHERE status IN ('queued','running') LIMIT 1")
          .first())
      )
        return reject("请先完成或取消现有队列再切换引擎");
      const nextPreset: SdModelPresetId = isValidPresetId(body.model_preset)
        ? body.model_preset
        : config.model_preset;
      const nextModelUrl =
        typeof body.model_url === "string" ? body.model_url.trim().slice(0, 500) : config.model_url;
      const nextModelFilename =
        typeof body.model_filename === "string"
          ? body.model_filename.trim().slice(0, 160)
          : config.model_filename;
      const nextSlug =
        typeof body.kaggle_slug === "string" && body.kaggle_slug.trim()
          ? body.kaggle_slug.trim().slice(0, 120)
          : config.kaggle_slug;
      const nextDatasets =
        typeof body.kaggle_datasets === "string"
          ? body.kaggle_datasets.trim().slice(0, 500)
          : config.kaggle_datasets;
      const nextUseGDrive =
        typeof body.use_gdrive === "boolean" ? body.use_gdrive : config.use_gdrive;
      const nextGDriveRoot =
        typeof body.gdrive_root_folder_id === "string" && body.gdrive_root_folder_id.trim()
          ? body.gdrive_root_folder_id.trim().slice(0, 120)
          : config.gdrive_root_folder_id;
      if (nextModelFilename && !/^[^/\\]+\.safetensors$/i.test(nextModelFilename))
        return reject("请输入有效的模型文件名");
      const nextEnableTunnel =
        typeof body.enable_tunnel === "boolean" ? body.enable_tunnel : config.enable_tunnel;
      const nextIdleTimeout = clampInt(body.idle_timeout_min, 5, 120, config.idle_timeout_min);
      const nextAutoWake = typeof body.auto_wake === "boolean" ? body.auto_wake : config.auto_wake;
      const nextSteps = clampInt(body.default_steps, 1, 50, config.default_steps);
      const nextCfg = clampFloat(body.default_cfg, 0, 20, config.default_cfg);
      const nextWidth = clampDimension(body.default_width, config.default_width);
      const nextHeight = clampDimension(body.default_height, config.default_height);

      await db
        .prepare(`
          UPDATE sd_config
          SET engine = ?,
              model_preset = ?,
              model_url = ?,
              model_filename = ?,
              kaggle_slug = ?,
              kaggle_datasets = ?,
              use_gdrive = ?,
              gdrive_root_folder_id = ?,
              enable_tunnel = ?,
              idle_timeout_min = ?,
              auto_wake = ?,
              default_steps = ?,
              default_cfg = ?,
              default_width = ?,
              default_height = ?,
              updated_at = ?
          WHERE id = 'main'
        `)
        .bind(
          nextEngine,
          nextPreset,
          nextModelUrl,
          nextModelFilename,
          nextSlug,
          nextDatasets,
          nextUseGDrive ? 1 : 0,
          nextGDriveRoot,
          nextEnableTunnel ? 1 : 0,
          nextIdleTimeout,
          nextAutoWake ? 1 : 0,
          nextSteps,
          nextCfg,
          nextWidth,
          nextHeight,
          now,
        )
        .run();

      // 手机友好：管理员可直接在页面内保存 Kaggle 与 Google Drive 令牌桥凭据至 D1（留空则保留原值）
      const secretUpdates: Array<[string, unknown]> = [
        ["kaggle_username", body.kaggle_username],
        ["kaggle_key", body.kaggle_key],
        ["gdrive_bridge_url", body.gdrive_bridge_url],
        ["gdrive_bridge_secret", body.gdrive_bridge_secret],
      ];
      for (const [k, rawVal] of secretUpdates) {
        if (typeof rawVal === "string" && rawVal.trim()) {
          await writeSdSecret(db, k, rawVal.trim().slice(0, 500));
        }
      }

      await db
        .prepare("UPDATE sd_worker SET tunnel_requested = ?, updated_at = ? WHERE id = 'main'")
        .bind(nextEnableTunnel ? 1 : 0, now)
        .run();

      const aux = String(body.aux_models ?? config.aux_models)
        .split(/[\n,]+/)
        .map((v) => v.trim())
        .filter((v) => /^(loras|vae|controlnet)\/[^/\\<>:]+\.safetensors$/i.test(v))
        .slice(0, 32)
        .join("\n");
      await db
        .prepare(
          "UPDATE sd_config SET paused=?,user_limit=?,queue_limit=?,max_gpus=?,split_engines=?,relay_mode=?,aux_models=? WHERE id='main'",
        )
        .bind(
          Number(body.paused ?? config.paused),
          clampInt(body.user_limit, 1, 20, config.user_limit),
          clampInt(body.queue_limit, 1, 80, config.queue_limit),
          clampInt(body.max_gpus, 1, 2, config.max_gpus),
          Number(
            typeof body.split_engines === "boolean" ? body.split_engines : config.split_engines,
          ),
          body.relay_mode === "auto" || body.relay_mode === "relay" || body.relay_mode === "quick"
            ? body.relay_mode
            : config.relay_mode,
          aux,
        )
        .run();
      const updated = await readConfigAndWorker(db);
      return noStoreJsonResponse({
        status: "ok",
        message: "引擎、存储与凭据配置已保存",
        config: updated.config,
        worker: computeEffectiveWorkerState(updated.workerRow, true),
      });
    }

    if (action === "wake_worker") {
      if (body.engine && body.engine !== config.engine) return reject("请先保存引擎配置，再唤醒");
      let targetConfig = config;
      if (
        body.engine === "comfyui" ||
        body.engine === "forge" ||
        typeof body.enable_tunnel === "boolean"
      ) {
        const nextEngine = normalizeEngine(body.engine, config.engine);
        const nextTunnel =
          typeof body.enable_tunnel === "boolean" ? body.enable_tunnel : config.enable_tunnel;
        await db
          .prepare(
            "UPDATE sd_config SET engine = ?, enable_tunnel = ?, updated_at = ? WHERE id = 'main'",
          )
          .bind(nextEngine, nextTunnel ? 1 : 0, Date.now())
          .run();
        targetConfig = { ...config, engine: nextEngine, enable_tunnel: nextTunnel };
      }

      const pushRes = await triggerKaggleWake({
        db,
        env,
        request,
        config: targetConfig,
        d1Secrets,
      });
      const fresh = await readConfigAndWorker(db);
      if (!pushRes.ok) {
        return noStoreJsonResponse(
          {
            status: "error",
            message: pushRes.error || "唤醒 Kaggle GPU 失败",
            worker: computeEffectiveWorkerState(fresh.workerRow, true),
          },
          502,
        );
      }

      return noStoreJsonResponse({
        status: "ok",
        message: `已向 Kaggle 提交 ${targetConfig.engine === "forge" ? "SD WebUI Forge" : "ComfyUI"} GPU 启动任务`,
        kaggle_ref: pushRes.ref,
        kaggle_url: pushRes.url,
        config: fresh.config,
        worker: computeEffectiveWorkerState(fresh.workerRow, true),
      });
    }

    if (action === "stop_worker") {
      const now = Date.now();
      const effective = computeEffectiveWorkerState(workerRow, true, now);
      const alreadyStopping = Number(workerRow?.stop_requested || 0) === 1;
      const forceImmediate =
        effective.status === "offline" ||
        effective.status === "error" ||
        effective.status === "waking" ||
        alreadyStopping ||
        Boolean(body.force);

      if (forceImmediate) {
        await db
          .prepare(
            `UPDATE sd_worker
             SET status = 'offline',
                 stop_requested = 0,
                 tunnel_url = '', secondary_url = '',
                 current_job_id = '',
                 kaggle_status = 'complete',
                 session_token_hash = '',
                 status_message = '算力已休眠（旧会话已作废，可立即重新唤醒）',
                 updated_at = ?
             WHERE id = 'main'`,
          )
          .bind(now)
          .run();
        const fresh = await readConfigAndWorker(db);
        return noStoreJsonResponse({
          status: "ok",
          message: "算力已重置为休眠状态，旧会话已作废，现在可以直接重新唤醒",
          worker: computeEffectiveWorkerState(fresh.workerRow, true),
        });
      }

      await db
        .prepare(
          "UPDATE sd_worker SET status = 'stopping', stop_requested = 1, status_message = '已下发休眠指令，等待 Kaggle 算力安全退出（再点一次可强制重置）…', updated_at = ? WHERE id = 'main'",
        )
        .bind(now)
        .run();
      const fresh = await readConfigAndWorker(db);
      return noStoreJsonResponse({
        status: "ok",
        message: "已发送休眠指令，Kaggle Worker 将在数秒内优雅停机（如卡住再点一次可强制重置）",
        worker: computeEffectiveWorkerState(fresh.workerRow, true),
      });
    }

    if (action === "toggle_tunnel") {
      const enable = Boolean(body.enable_tunnel);
      const now = Date.now();
      await Promise.all([
        db
          .prepare("UPDATE sd_config SET enable_tunnel = ?, updated_at = ? WHERE id = 'main'")
          .bind(enable ? 1 : 0, now)
          .run(),
        db
          .prepare("UPDATE sd_worker SET tunnel_requested = ?, updated_at = ? WHERE id = 'main'")
          .bind(enable ? 1 : 0, now)
          .run(),
      ]);
      const fresh = await readConfigAndWorker(db);
      return noStoreJsonResponse({
        status: "ok",
        message: enable
          ? "已请求开启原生 UI 临时 Tunnel（在线 Worker 将在数秒内建立连接）"
          : "已请求关闭原生 UI 临时 Tunnel",
        config: fresh.config,
        worker: computeEffectiveWorkerState(fresh.workerRow, true),
      });
    }

    if (action === "clear_failed") {
      await db.prepare("DELETE FROM sd_jobs WHERE status IN ('failed', 'cancelled')").run();
      return noStoreJsonResponse({ status: "ok", message: "已清理失败与取消记录" });
    }

    return noStoreJsonResponse({ status: "error", message: `未知动作: ${action}` }, 400);
  } catch (err) {
    return noStoreJsonResponse({ status: "error", message: getErrorMessage(err) }, 500);
  }
};
