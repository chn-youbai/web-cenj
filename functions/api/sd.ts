import { BACKEND_ORIGIN } from "../../shared/backend";
import type {
  SdActionResponse,
  SdBillingCurrency,
  SdConfig,
  SdEngine,
  SdIdleAction,
  SdJobItem,
  SdJobMode,
  SdJobStatus,
  SdModelPresetId,
  SdProviderMode,
  SdRemoteModels,
  SdStatusResponse,
  SdWorkerState,
  SdWorkerStatus,
} from "../../shared/types";
import { ensureGalleryTables, ensureSdTables, readSdSecrets, writeSdSecret } from "../_lib/db";
import type { Env } from "../_lib/env";
import {
  DEFAULT_GDRIVE_ROOT_FOLDER_ID,
  clearGDriveCaches,
  ensureGDriveStudioFolders,
  fetchGDriveFileStream,
  getGDriveAccessToken,
  getGDriveCredentials,
  listGDriveFolderFiles,
  nativeDriveFile,
} from "../_lib/gdrive";
import { getErrorMessage, noContentOptions, noStoreJsonResponse, readJsonBody } from "../_lib/http";
import {
  cancelDirectJob,
  probeDirectEngine,
  tickDirectJobs,
  validateDirectEngineUrl,
} from "../_lib/sd-direct";
import { recoverJobs, studioAdmin, studioLogin, studioOwner } from "../_lib/sd-session";
import {
  DEFAULT_CONSOLE_URL,
  SD_MODEL_PRESETS,
  buildAgentLaunchCommand,
  generateSessionToken,
  isSafeModelFilename,
  isValidPresetId,
  parseModelLines,
  resolveModelSpec,
  sanitizeConsoleUrl,
  sanitizeRemoteModels,
  sha256Hex,
  verifyWorkerToken,
} from "../_lib/studio";
/**
 * 云端 GPU（NexGPU 等）AI 画室控制面 API (/api/sd)
 * - 双模并存：
 *   1. direct（直连地址模式）：后端直接调用远端 ComfyUI / SD WebUI Forge HTTP API 并归档至 Drive / D1
 *   2. agent（安全连接器模式）：管理员签发一次性令牌并粘贴单行命令启动 /studio/agent.py，支持 HTTPS 中转与 Drive 自动同步
 * - 公开查询公开作品和提交文生图/图生图，按浏览器标识取消和删除自己的公开任务
 * - 管理员（ADMIN_PASSWORD）：私密作品、工作流、收录画廊、双模算力配置、远端测速、签发连接器命令与停止算力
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
  provider_mode?: string;
  direct_url?: string;
  hourly_rate?: number;
  billing_currency?: string;
  console_url?: string;
  public_models?: string;
  idle_action?: string;
  aux_models: string;
  engine: string;
  model_preset: string;
  model_url: string;
  model_filename: string;
  use_gdrive?: number;
  gdrive_root_folder_id?: string;
  enable_tunnel: number;
  idle_timeout_min: number;
  default_steps: number;
  default_cfg: number;
  default_width: number;
  default_height: number;
  updated_at: number;
}

interface SdWorkerRow {
  gpu_count: number;
  status: string;
  active_engine: string;
  gpu_name: string;
  vram_used_mb: number;
  vram_total_mb: number;
  loaded_model: string;
  tunnel_url: string;
  secondary_url: string;
  remote_models_json?: string;
  status_message: string;
  current_job_id: string;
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
  checkpoint?: string;
  remote_id?: string;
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
  return Math.max(min, Math.min(max, Math.round(num * 1000) / 1000));
}

function clampDimension(value: unknown, fallback: number): number {
  const raw = clampInt(value, 256, 1536, fallback);
  return Math.max(256, Math.min(1536, Math.round(raw / 64) * 64));
}

function normalizeEngine(value: unknown, fallback: SdEngine = "comfyui"): SdEngine {
  return value === "forge" ? "forge" : value === "comfyui" ? "comfyui" : fallback;
}

function normalizeProviderMode(value: unknown, fallback: SdProviderMode = "agent"): SdProviderMode {
  return value === "direct" ? "direct" : value === "agent" ? "agent" : fallback;
}

function normalizeIdleAction(value: unknown, fallback: SdIdleAction = "keep"): SdIdleAction {
  return value === "close_tunnel" || value === "stop_agent" || value === "keep" ? value : fallback;
}

function normalizeCurrency(value: unknown, fallback: SdBillingCurrency = "USD"): SdBillingCurrency {
  return value === "CNY" ? "CNY" : value === "USD" ? "USD" : fallback;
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

function parseStoredRemoteModels(raw: string | undefined): SdRemoteModels | undefined {
  if (!raw) return undefined;
  try {
    const parsed = sanitizeRemoteModels(JSON.parse(raw));
    if (
      parsed.checkpoints.length === 0 &&
      parsed.loras.length === 0 &&
      parsed.controlnet.length === 0
    ) {
      return undefined;
    }
    return parsed;
  } catch {
    return undefined;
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
    provider_mode: normalizeProviderMode(row?.provider_mode, "agent"),
    direct_url: (row?.direct_url || "").trim(),
    hourly_rate: clampFloat(row?.hourly_rate, 0, 1000, 0),
    billing_currency: normalizeCurrency(row?.billing_currency, "USD"),
    console_url:
      row && row.console_url !== undefined ? row.console_url.trim() : DEFAULT_CONSOLE_URL,
    public_models: (row?.public_models || "").trim(),
    idle_action: normalizeIdleAction(row?.idle_action, "keep"),
    aux_models: row?.aux_models || "",
    engine: normalizeEngine(row?.engine, "comfyui"),
    model_preset: isValidPresetId(row?.model_preset) ? row.model_preset : "sdxl_turbo",
    model_url: row?.model_url || "",
    model_filename: row?.model_filename || "",
    use_gdrive: row && row.use_gdrive !== undefined ? Number(row.use_gdrive) === 1 : true,
    gdrive_root_folder_id:
      (row?.gdrive_root_folder_id || "").trim() || DEFAULT_GDRIVE_ROOT_FOLDER_ID,
    enable_tunnel: Number(row?.enable_tunnel || 0) === 1,
    idle_timeout_min: clampInt(row?.idle_timeout_min, 5, 180, 30),
    default_steps: clampInt(row?.default_steps, 1, 50, 4),
    default_cfg: clampFloat(row?.default_cfg, 0, 20, 1.0),
    default_width: clampDimension(row?.default_width, 768),
    default_height: clampDimension(row?.default_height, 768),
    updated_at: Number(row?.updated_at) || now,
  };
}

function computeEffectiveWorkerState(
  row: SdWorkerRow | null,
  includePrivate: boolean,
  config: SdConfig,
  now = Date.now(),
): SdWorkerState {
  const rawStatus = normalizeWorkerStatus(row?.status);
  const lastHb = Number(row?.last_heartbeat_at) || 0;
  const sessionStart = Number(row?.session_started_at) || 0;
  const hbAgeMs = lastHb > 0 ? Math.max(0, now - lastHb) : null;
  const hbAgeSec = hbAgeMs !== null ? Math.round(hbAgeMs / 1000) : null;

  let effectiveStatus: SdWorkerStatus = rawStatus;
  if (config.provider_mode === "direct") {
    if (!config.direct_url) {
      effectiveStatus = "offline";
    } else if (rawStatus === "ready" || rawStatus === "busy" || rawStatus === "error") {
      effectiveStatus = rawStatus;
    } else {
      effectiveStatus = "offline";
    }
  } else {
    if (rawStatus === "ready" || rawStatus === "busy" || rawStatus === "stopping") {
      if (hbAgeMs === null || hbAgeMs > HEARTBEAT_TTL_MS) {
        effectiveStatus = "offline";
      }
    } else if (rawStatus === "starting" || rawStatus === "waking") {
      const startAge = lastHb > 0 ? now - lastHb : now - sessionStart;
      if (startAge > WAKING_TTL_MS) {
        effectiveStatus = "offline";
      }
    }
  }

  const isDirect = config.provider_mode === "direct";
  const isOnline =
    effectiveStatus === "ready" || effectiveStatus === "busy" || effectiveStatus === "starting";
  const sessionOnlineMs = isOnline && sessionStart > 0 ? Math.max(0, now - sessionStart) : 0;

  let rawTunnelUrl = "";
  let secondary = "";
  if (isDirect) {
    if (config.enable_tunnel && config.direct_url) {
      rawTunnelUrl = config.direct_url;
    }
  } else {
    const live =
      (effectiveStatus === "ready" || effectiveStatus === "busy") && row?.tunnel_requested === 1;
    rawTunnelUrl = live ? row?.tunnel_url || "" : "";
    secondary = live && row?.gpu_count === 2 ? row?.secondary_url || "" : "";
  }
  const tunnelAvailable = Boolean(rawTunnelUrl || secondary);
  const remoteModels = includePrivate
    ? parseStoredRemoteModels(row?.remote_models_json)
    : undefined;

  return {
    status: effectiveStatus,
    raw_status: rawStatus,
    gpu_count: row?.gpu_count || 1,
    online_ms: sessionOnlineMs,
    session_online_ms: sessionOnlineMs,
    active_engine:
      row?.active_engine === "comfyui" || row?.active_engine === "forge"
        ? row.active_engine
        : isDirect
          ? config.engine
          : "",
    gpu_name: row?.gpu_name || "",
    vram_used_mb: Number(row?.vram_used_mb) || 0,
    vram_total_mb: Number(row?.vram_total_mb) || 0,
    loaded_model: row?.loaded_model || "",
    tunnel_available: tunnelAvailable,
    ...(includePrivate && secondary ? { secondary_url: secondary } : {}),
    ...(includePrivate && rawTunnelUrl ? { tunnel_url: rawTunnelUrl } : {}),
    ...(remoteModels ? { remote_models: remoteModels } : {}),
    status_message:
      effectiveStatus === "offline" && rawStatus !== "offline" && rawStatus !== "error"
        ? isDirect
          ? "尚未配置直连地址"
          : "连接器未在线或已超时断开"
        : row?.status_message || "",
    current_job_id: includePrivate && effectiveStatus === "busy" ? row?.current_job_id || "" : "",
    stop_requested: Number(row?.stop_requested || 0) === 1,
    tunnel_requested: isDirect ? config.enable_tunnel : Number(row?.tunnel_requested || 0) === 1,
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
    ...(row.checkpoint ? { checkpoint: row.checkpoint } : {}),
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
    const doProbe = url.searchParams.get("probe") === "1";
    const limit = clampInt(url.searchParams.get("limit") ?? 40, 1, 100, 40);

    const isAdmin = await studioAdmin(db, env, request);
    const owner = await studioOwner(request);
    await recoverJobs(db);

    const loaded = await readConfigAndWorker(db);
    const { config, d1Secrets } = loaded;
    let workerRow = loaded.workerRow;

    if (config.provider_mode === "direct" && config.direct_url) {
      const authSecret = d1Secrets.direct_auth || "";
      if (doProbe && isAdmin) {
        try {
          const probe = await probeDirectEngine({
            baseUrl: config.direct_url,
            authSecret,
            engine: config.engine,
          });
          const now = Date.now();
          const hasRunning = Boolean(
            await db
              .prepare(
                "SELECT 1 FROM sd_jobs WHERE status='running' AND lease LIKE 'direct%' LIMIT 1",
              )
              .first(),
          );
          const sessionStart = workerRow?.session_started_at || now;
          await db
            .prepare(
              `UPDATE sd_worker SET status=?, active_engine=?, gpu_name=?, vram_used_mb=?, vram_total_mb=?,
               loaded_model=?, remote_models_json=?, status_message=?, session_started_at=?, last_heartbeat_at=?, updated_at=?
               WHERE id='main'`,
            )
            .bind(
              hasRunning ? "busy" : "ready",
              config.engine,
              probe.gpuName,
              probe.vramUsedMb,
              probe.vramTotalMb,
              probe.loadedModel,
              JSON.stringify(probe.remoteModels),
              `直连正常（${probe.latencyMs} ms）`,
              sessionStart,
              now,
              now,
            )
            .run();
        } catch (err) {
          const msg = getErrorMessage(err);
          await db
            .prepare(
              "UPDATE sd_worker SET status='error', status_message=?, updated_at=? WHERE id='main'",
            )
            .bind(msg.slice(0, 220), Date.now())
            .run();
        }
      }

      await tickDirectJobs({
        db,
        env,
        config,
        authSecret,
        loadedModel: workerRow?.loaded_model || "",
        waitUntil: context.waitUntil.bind(context),
      }).catch(() => undefined);

      workerRow = await db
        .prepare("SELECT * FROM sd_worker WHERE id = 'main'")
        .first<SdWorkerRow>();
    }

    const jobsResult = await db
      .prepare(
        `SELECT id, prompt, negative_prompt, engine, mode, width, height, steps, cfg, seed, sampler,
          nickname, status, progress, progress_text, error_message, image_mime, image_size,
          gdrive_file_id, gdrive_meta_id, actual_seed, model_used, duration_ms, created_at,
          started_at, finished_at, visibility, owner_hash, slot, lora, checkpoint,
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

    const worker = computeEffectiveWorkerState(workerRow, isAdmin, config);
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
    const bridgeUrlHint = (d1Secrets.gdrive_bridge_url || env.GDRIVE_BRIDGE_URL || "").trim();
    const hasBridgeSecret = Boolean(
      (d1Secrets.gdrive_bridge_secret || env.GDRIVE_BRIDGE_SECRET || "").trim(),
    );

    const payload: SdStatusResponse = {
      status: "ok",
      server_time: Date.now(),
      is_admin: isAdmin,
      ...(isAdmin ? { has_direct_auth: Boolean(d1Secrets.direct_auth) } : {}),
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
            direct_url: "",
            console_url: "",
            hourly_rate: 0,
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
  checkpoint?: string;
  nickname?: string;
  job_id?: string;
  // Admin config fields
  provider_mode?: string;
  direct_url?: string;
  direct_auth?: string;
  clear_direct_auth?: boolean;
  hourly_rate?: number;
  billing_currency?: string;
  console_url?: string;
  public_models?: string;
  idle_action?: string;
  model_preset?: string;
  model_url?: string;
  model_filename?: string;
  use_gdrive?: boolean;
  gdrive_root_folder_id?: string;
  enable_tunnel?: boolean;
  idle_timeout_min?: number;
  default_steps?: number;
  default_cfg?: number;
  default_width?: number;
  default_height?: number;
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
  remote_models?: unknown;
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

    if (action === "login" || action === "logout") return studioLogin(db, env, request, body);
    const admin = await studioAdmin(db, env, request, body);
    const owner = await studioOwner(request);
    const reject = (message: string, status = 409) =>
      noStoreJsonResponse({ status: "error", message }, status);

    // =========================================================================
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

      const publicModels = parseModelLines(config.public_models);
      const checkpoint = typeof body.checkpoint === "string" ? body.checkpoint.trim() : "";
      if (checkpoint) {
        if (!isSafeModelFilename(checkpoint)) {
          return reject("底模文件名格式无效", 400);
        }
        const defaultSpec = resolveModelSpec(config);
        const allowed =
          admin || checkpoint === defaultSpec.filename || publicModels.includes(checkpoint);
        if (!allowed) {
          return reject("所选底模未开放");
        }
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
      const current = computeEffectiveWorkerState(workerRow, false, config);
      if (mode === "workflow" && engine !== "comfyui") return reject("工作流需要 ComfyUI 引擎");
      if (
        config.provider_mode === "agent" &&
        ["busy", "ready", "starting"].includes(current.status) &&
        current.active_engine &&
        current.active_engine !== engine
      )
        return reject("切换引擎后请先重启连接器");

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
            status, progress, progress_text, created_at, visibility, owner_hash, lora, checkpoint,
            init_image_data, denoise, controlnet_model, controlnet_weight, control_image_data
          ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, '排队等待 GPU 算力…', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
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
          checkpoint,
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

      if (config.provider_mode === "direct" && config.direct_url) {
        await tickDirectJobs({
          db,
          env,
          config,
          authSecret: d1Secrets.direct_auth || "",
          loadedModel: workerRow?.loaded_model || "",
          waitUntil: context.waitUntil.bind(context),
        }).catch(() => undefined);
      }

      const createdRow = await db
        .prepare("SELECT * FROM sd_jobs WHERE id = ?")
        .bind(jobId)
        .first<SdJobRow>();

      const resp: SdActionResponse = {
        status: "ok",
        message:
          config.provider_mode === "direct" && config.direct_url
            ? "任务已提交至直连 GPU"
            : "任务已加入渲染队列，等待 GPU 连接器认领",
        job: createdRow && (visibility === "public" || admin) ? mapJobRow(createdRow) : undefined,
      };
      return noStoreJsonResponse(resp);
    }

    if (action === "cancel_job") {
      const jobId = typeof body.job_id === "string" ? body.job_id.trim() : "";
      if (!jobId) {
        return noStoreJsonResponse({ status: "error", message: "缺少 job_id" }, 400);
      }
      const cancelled = await db
        .prepare(`UPDATE sd_jobs SET status='cancelled',lease='',progress_text='已取消',finished_at=?
      WHERE id=? AND status IN ('queued','running') AND (?=1 OR (visibility='public' AND owner_hash=? AND owner_hash!=''))
      RETURNING engine, lease, remote_id`)
        .bind(Date.now(), jobId, Number(admin), owner)
        .first<{ engine: string; lease: string; remote_id?: string }>();

      if (!cancelled) {
        return noStoreJsonResponse({ status: "error", message: "任务不可取消或不属于你" }, 409);
      }
      if (config.provider_mode === "direct" && config.direct_url && cancelled.remote_id) {
        const leasePrefix = cancelled.engine === "forge" ? "direct-forge:" : "direct-comfy:";
        context.waitUntil(
          cancelDirectJob({
            baseUrl: config.direct_url,
            authSecret: d1Secrets.direct_auth || "",
            lease: leasePrefix,
            remoteId: cancelled.remote_id,
          }),
        );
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
    // 2. 通用 GPU 连接器协议动作（需 X-SD-Worker-Token）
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
        (Date.now() - workerRow.session_started_at > 24 * 3600000 ||
          computeEffectiveWorkerState(workerRow, false, { ...config, provider_mode: "agent" })
            .status === "offline" ||
          workerRow.status === "error")
      )
        return reject("算力会话已过期", 401);
      if (!authed) {
        return noStoreJsonResponse({ status: "error", message: "连接器通信令牌无效" }, 401);
      }

      const now = Date.now();
      const modelSpec = resolveModelSpec(config);

      if (action === "worker_relay") {
        const active = computeEffectiveWorkerState(workerRow, false, config);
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
        let accessToken: string;
        let folders: Awaited<ReturnType<typeof ensureGDriveStudioFolders>>;
        try {
          ({ accessToken } = await getGDriveAccessToken(creds));
          folders = await ensureGDriveStudioFolders(accessToken, creds.rootFolderId);
        } catch (err) {
          if (body.operation === "cache" || body.file_id) {
            return reject(`Google Drive 访问失败: ${getErrorMessage(err)}`, 502);
          }
          return noStoreJsonResponse({
            status: "ok",
            enabled: false,
            message: getErrorMessage(err),
          });
        }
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
        const allowAll = Boolean(body.all);
        const allowedPublic = parseModelLines(config.public_models).map((x) => x.toLowerCase());
        const files = (await listGDriveFolderFiles(accessToken, folders[folder])).filter(
          (f) =>
            /^[^/\\]+\.(?:safetensors|ckpt)$/i.test(f.name) &&
            (allowAll ||
              (folder === "checkpoints"
                ? f.name.toLowerCase() === modelSpec.filename.toLowerCase() ||
                  allowedPublic.includes(f.name.toLowerCase())
                : config.aux_models.split("\n").includes(`${folder}/${f.name}`))),
        );
        if (body.file_id) {
          const file = files.find((f) => f.id === body.file_id);
          if (!file) return reject("模型不存在", 404);
          const offset = body.offset ?? 0;
          if (
            typeof offset !== "number" ||
            !Number.isSafeInteger(offset) ||
            offset < 0 ||
            offset >= file.size
          )
            return reject("模型大小或下载起点无效", 416);
          if (body.modifiedTime !== undefined && body.modifiedTime !== file.modifiedTime)
            return reject("Drive 模型已更新，请重新同步目录", 409);
          const upstream = await fetchGDriveFileStream(accessToken, file.id, offset);
          // Only forward a verified suffix. Drive may ignore Range and send a complete file.
          const partial = upstream.status === 206;
          const range = `bytes ${offset}-${file.size - 1}/${file.size}`;
          if (
            (partial && upstream.headers.get("Content-Range") !== range) ||
            (!partial && upstream.status !== 200) ||
            /^(text\/html|application\/json)/i.test(upstream.headers.get("Content-Type") || "")
          ) {
            await upstream.body?.cancel();
            return reject("Google Drive 返回的模型内容或范围不正确", 502);
          }
          return new Response(upstream.body, {
            status: upstream.status,
            headers: {
              "Cache-Control": "no-store",
              "Content-Type": "application/octet-stream",
              "Content-Length": String(file.size - (partial ? offset : 0)),
              ...(partial ? { "Content-Range": range } : {}),
            },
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
        const remoteModelsJson =
          body.remote_models && typeof body.remote_models === "object"
            ? JSON.stringify(sanitizeRemoteModels(body.remote_models))
            : workerRow?.remote_models_json || "";
        const nextSessionStart =
          nextStatus === "offline" || nextStatus === "error"
            ? 0
            : workerRow?.session_started_at && workerRow.status !== "offline"
              ? workerRow.session_started_at
              : now;

        await db
          .prepare(`
            UPDATE sd_worker
            SET gpu_count=?,
                session_token_hash=CASE WHEN ? IN ('offline','error') THEN '' ELSE session_token_hash END,
                status = ?,
                active_engine = ?,
                gpu_name = ?,
                vram_used_mb = ?,
                vram_total_mb = ?,
                loaded_model = ?,
                tunnel_url = ?, secondary_url = ?,
                remote_models_json = ?,
                status_message = ?,
                current_job_id = ?,
                stop_requested = CASE WHEN ? = 'offline' THEN 0 ELSE stop_requested END,
                session_started_at = ?,
                last_heartbeat_at = ?,
                updated_at = ?
            WHERE id = 'main' AND session_token_hash=?
          `)
          .bind(
            clampInt(body.gpu_count, 1, 2, 1),
            nextStatus,
            nextStatus,
            activeEngine,
            gpuName,
            vramUsed,
            vramTotal,
            loadedModel,
            tunnelUrl,
            validTunnel(body.secondary_url),
            remoteModelsJson,
            statusMsg,
            currentJobId,
            nextStatus,
            nextSessionStart,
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
                checkpoint: job.checkpoint || "",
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
          error_message=CASE WHEN attempts<2 THEN '' ELSE ? END,progress_text='渲染失败',progress=0,lease='',remote_id='',slot=NULL,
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

    if (action === "probe_direct") {
      const targetUrl =
        typeof body.direct_url === "string" && body.direct_url.trim()
          ? body.direct_url.trim()
          : config.direct_url;
      const validated = validateDirectEngineUrl(targetUrl);
      if (!validated.ok) return reject(validated.error, 400);
      const authSecret =
        typeof body.direct_auth === "string" && body.direct_auth.trim()
          ? body.direct_auth.trim()
          : d1Secrets.direct_auth || "";
      const targetEngine = normalizeEngine(body.engine, config.engine);
      try {
        const probe = await probeDirectEngine({
          baseUrl: validated.url,
          authSecret,
          engine: targetEngine,
        });
        const now = Date.now();
        const sessionStart = workerRow?.session_started_at || now;
        await db
          .prepare(
            `UPDATE sd_worker SET status='ready', active_engine=?, gpu_name=?, vram_used_mb=?, vram_total_mb=?,
             loaded_model=?, remote_models_json=?, status_message=?, current_job_id='', stop_requested=0,
             session_started_at=?, last_heartbeat_at=?, updated_at=?
             WHERE id='main'`,
          )
          .bind(
            targetEngine,
            probe.gpuName,
            probe.vramUsedMb,
            probe.vramTotalMb,
            probe.loadedModel,
            JSON.stringify(probe.remoteModels),
            `直连正常（${probe.latencyMs} ms · 检测到 ${probe.remoteModels.checkpoints.length} 个底模）`,
            sessionStart,
            now,
            now,
          )
          .run();
        const fresh = await readConfigAndWorker(db);
        return noStoreJsonResponse({
          status: "ok",
          message: `连接成功（${probe.latencyMs} ms）：发现 ${probe.remoteModels.checkpoints.length} 个底模、${probe.remoteModels.loras.length} 个 LoRA、${probe.remoteModels.controlnet.length} 个 ControlNet`,
          latency_ms: probe.latencyMs,
          remote_models: probe.remoteModels,
          worker: computeEffectiveWorkerState(fresh.workerRow, true, fresh.config),
        });
      } catch (err) {
        const msg = getErrorMessage(err);
        await db
          .prepare(
            "UPDATE sd_worker SET status='error', status_message=?, updated_at=? WHERE id='main'",
          )
          .bind(msg.slice(0, 220), Date.now())
          .run();
        return noStoreJsonResponse({ status: "error", message: msg }, 502);
      }
    }

    if (action === "mint_agent_token") {
      const now = Date.now();
      const sessionToken = generateSessionToken();
      const sessionTokenHash = await sha256Hex(sessionToken);
      const siteOrigin = resolveSiteOrigin(request);
      const launchCommand = buildAgentLaunchCommand(siteOrigin, sessionToken);

      await recoverJobs(db);
      await db.batch([
        db
          .prepare("UPDATE sd_config SET provider_mode = 'agent', updated_at = ? WHERE id = 'main'")
          .bind(now),
        db
          .prepare(
            `UPDATE sd_worker
             SET status = 'starting',
                 active_engine = ?,
                 tunnel_url = '', secondary_url = '',
                 status_message = '已生成连接器启动命令，等待终端接入…',
                 current_job_id = '',
                 stop_requested = 0,
                 tunnel_requested = ?,
                 session_token_hash = ?,
                 session_started_at = ?,
                 last_heartbeat_at = 0,
                 updated_at = ?
             WHERE id = 'main'`,
          )
          .bind(config.engine, config.enable_tunnel ? 1 : 0, sessionTokenHash, now, now),
      ]);

      const fresh = await readConfigAndWorker(db);
      return noStoreJsonResponse({
        status: "ok",
        message: "已生成一次性连接器启动命令，请粘贴到 NexGPU 网页终端运行",
        agent_token: sessionToken,
        launch_command: launchCommand,
        config: fresh.config,
        worker: computeEffectiveWorkerState(fresh.workerRow, true, fresh.config),
      });
    }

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

      clearGDriveCaches();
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

      const nextProviderMode = normalizeProviderMode(body.provider_mode, config.provider_mode);
      let nextDirectUrl = config.direct_url;
      if (typeof body.direct_url === "string") {
        const trimmedUrl = body.direct_url.trim();
        if (trimmedUrl) {
          const validated = validateDirectEngineUrl(trimmedUrl);
          if (!validated.ok) return reject(validated.error, 400);
          nextDirectUrl = validated.url;
        } else {
          nextDirectUrl = "";
        }
      }

      const nextPreset: SdModelPresetId = isValidPresetId(body.model_preset)
        ? body.model_preset
        : config.model_preset;
      const nextModelUrl =
        typeof body.model_url === "string" ? body.model_url.trim().slice(0, 500) : config.model_url;
      const nextModelFilename =
        typeof body.model_filename === "string"
          ? body.model_filename.trim().slice(0, 160)
          : config.model_filename;
      if (nextModelFilename && !isSafeModelFilename(nextModelFilename))
        return reject("请输入有效的模型文件名（.safetensors / .ckpt）");

      const nextUseGDrive =
        typeof body.use_gdrive === "boolean" ? body.use_gdrive : config.use_gdrive;
      const nextGDriveRoot =
        typeof body.gdrive_root_folder_id === "string" && body.gdrive_root_folder_id.trim()
          ? body.gdrive_root_folder_id.trim().slice(0, 120)
          : config.gdrive_root_folder_id;
      const nextEnableTunnel =
        typeof body.enable_tunnel === "boolean" ? body.enable_tunnel : config.enable_tunnel;
      const nextIdleTimeout = clampInt(body.idle_timeout_min, 5, 180, config.idle_timeout_min);
      const nextIdleAction = normalizeIdleAction(body.idle_action, config.idle_action);
      const nextHourlyRate = clampFloat(body.hourly_rate, 0, 1000, config.hourly_rate);
      const nextCurrency = normalizeCurrency(body.billing_currency, config.billing_currency);
      const nextConsoleUrl =
        body.console_url !== undefined ? sanitizeConsoleUrl(body.console_url) : config.console_url;
      const nextPublicModels = parseModelLines(body.public_models ?? config.public_models).join(
        "\n",
      );
      const nextSteps = clampInt(body.default_steps, 1, 50, config.default_steps);
      const nextCfg = clampFloat(body.default_cfg, 0, 20, config.default_cfg);
      const nextWidth = clampDimension(body.default_width, config.default_width);
      const nextHeight = clampDimension(body.default_height, config.default_height);

      const aux = String(body.aux_models ?? config.aux_models)
        .split(/[\n,]+/)
        .map((v) => v.trim())
        .filter((v) => /^(loras|vae|controlnet)\/[^/\\<>:]+\.(?:safetensors|ckpt)$/i.test(v))
        .slice(0, 32)
        .join("\n");

      await db
        .prepare(`
          UPDATE sd_config
          SET engine = ?,
              provider_mode = ?,
              direct_url = ?,
              hourly_rate = ?,
              billing_currency = ?,
              console_url = ?,
              public_models = ?,
              idle_action = ?,
              model_preset = ?,
              model_url = ?,
              model_filename = ?,
              use_gdrive = ?,
              gdrive_root_folder_id = ?,
              enable_tunnel = ?,
              idle_timeout_min = ?,
              default_steps = ?,
              default_cfg = ?,
              default_width = ?,
              default_height = ?,
              paused = ?,
              user_limit = ?,
              queue_limit = ?,
              max_gpus = ?,
              split_engines = ?,
              relay_mode = ?,
              aux_models = ?,
              updated_at = ?
          WHERE id = 'main'
        `)
        .bind(
          nextEngine,
          nextProviderMode,
          nextDirectUrl,
          nextHourlyRate,
          nextCurrency,
          nextConsoleUrl,
          nextPublicModels,
          nextIdleAction,
          nextPreset,
          nextModelUrl,
          nextModelFilename,
          nextUseGDrive ? 1 : 0,
          nextGDriveRoot,
          nextEnableTunnel ? 1 : 0,
          nextIdleTimeout,
          nextSteps,
          nextCfg,
          nextWidth,
          nextHeight,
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
          now,
        )
        .run();

      if (body.clear_direct_auth) {
        await writeSdSecret(db, "direct_auth", "");
      } else if (typeof body.direct_auth === "string" && body.direct_auth.trim()) {
        await writeSdSecret(db, "direct_auth", body.direct_auth.trim().slice(0, 500));
      }
      const secretUpdates: Array<[string, unknown]> = [
        ["gdrive_bridge_url", body.gdrive_bridge_url],
        ["gdrive_bridge_secret", body.gdrive_bridge_secret],
      ];
      for (const [k, rawVal] of secretUpdates) {
        if (typeof rawVal === "string" && rawVal.trim()) {
          await writeSdSecret(db, k, rawVal.trim().slice(0, 500));
        }
      }

      if (nextProviderMode === "direct" && !nextDirectUrl) {
        await db
          .prepare(
            "UPDATE sd_worker SET status='offline', session_started_at=0, tunnel_requested=?, updated_at=? WHERE id='main'",
          )
          .bind(nextEnableTunnel ? 1 : 0, now)
          .run();
      } else {
        await db
          .prepare("UPDATE sd_worker SET tunnel_requested = ?, updated_at = ? WHERE id = 'main'")
          .bind(nextEnableTunnel ? 1 : 0, now)
          .run();
      }

      const updated = await readConfigAndWorker(db);
      return noStoreJsonResponse({
        status: "ok",
        message: "算力、引擎与模型配置已保存",
        config: updated.config,
        worker: computeEffectiveWorkerState(updated.workerRow, true, updated.config),
      });
    }

    if (action === "stop_worker") {
      const now = Date.now();
      const effective = computeEffectiveWorkerState(workerRow, true, config, now);
      const alreadyStopping = Number(workerRow?.stop_requested || 0) === 1;
      const forceImmediate =
        config.provider_mode === "direct" ||
        effective.status === "offline" ||
        effective.status === "error" ||
        effective.status === "waking" ||
        effective.status === "starting" ||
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
                 session_token_hash = '',
                 session_started_at = 0,
                 status_message = '已断开连接（若为按量付费实例，请记得前往控制台销毁以停止存储计费）',
                 updated_at = ?
             WHERE id = 'main'`,
          )
          .bind(now)
          .run();
        const fresh = await readConfigAndWorker(db);
        return noStoreJsonResponse({
          status: "ok",
          message: "算力会话已断开并重置；请记得前往云控制台销毁实例以停止计费",
          worker: computeEffectiveWorkerState(fresh.workerRow, true, fresh.config),
        });
      }

      await db
        .prepare(
          "UPDATE sd_worker SET status = 'stopping', stop_requested = 1, status_message = '已下发断开指令，等待连接器安全退出（再点一次可强制重置）…', updated_at = ? WHERE id = 'main'",
        )
        .bind(now)
        .run();
      const fresh = await readConfigAndWorker(db);
      return noStoreJsonResponse({
        status: "ok",
        message: "已发送停止指令，连接器将在数秒内优雅退出（如卡住再点一次可强制重置）",
        worker: computeEffectiveWorkerState(fresh.workerRow, true, fresh.config),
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
          ? config.provider_mode === "direct"
            ? "已启用原生界面入口"
            : "已请求开启原生 UI 中转（在线连接器将在数秒内建立连接）"
          : "已关闭原生 UI 入口",
        config: fresh.config,
        worker: computeEffectiveWorkerState(fresh.workerRow, true, fresh.config),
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
