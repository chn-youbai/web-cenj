/**
 * Kaggle GPU AI 画室控制面 API (/api/sd)
 * - 公开：查询状态与作品历史、提交生图任务（txt2img / ComfyUI workflow JSON）、取消排队任务、存入视界画廊
 * - 管理员（ADMIN_PASSWORD）：修改引擎/模型/Google Drive/唤醒/休眠配置、检测网盘模型、手动唤醒/休眠 Kaggle GPU、动态开关原生 UI Tunnel、删除作品
 * - Kaggle Worker（X-SD-Worker-Token）：心跳上报、任务认领、进度更新、失败回传、换取短期 Google Drive Access Token
 */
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
import { verifyAdminPassword } from "../_lib/auth";
import { ensureGalleryTables, ensureSdTables, readSdSecrets, writeSdSecret } from "../_lib/db";
import type { Env } from "../_lib/env";
import {
  DEFAULT_GDRIVE_ROOT_FOLDER_ID,
  deleteGDriveFile,
  ensureGDriveStudioFolders,
  fetchGDriveFileStream,
  getGDriveAccessToken,
  getGDriveCredentials,
  listGDriveFolderFiles,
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

const HEARTBEAT_TTL_MS = 95_000;
const WAKING_TTL_MS = 12 * 60_000;
const MAX_PROMPT_LEN = 2000;
const MAX_NEG_PROMPT_LEN = 1200;
const MAX_WORKFLOW_BYTES = 64 * 1024;
const GALLERY_CHUNK_BYTES = 512 * 1024;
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
  status: string;
  active_engine: string;
  gpu_name: string;
  vram_used_mb: number;
  vram_total_mb: number;
  loaded_model: string;
  tunnel_url: string;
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
    idle_timeout_min: clampInt(row?.idle_timeout_min, 5, 120, 15),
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

  const rawTunnelUrl = effectiveStatus === "offline" ? "" : (row?.tunnel_url || "").trim();
  const tunnelAvailable = Boolean(rawTunnelUrl);

  return {
    status: effectiveStatus,
    raw_status: rawStatus,
    active_engine:
      row?.active_engine === "comfyui" || row?.active_engine === "forge" ? row.active_engine : "",
    gpu_name: row?.gpu_name || "",
    vram_used_mb: Number(row?.vram_used_mb) || 0,
    vram_total_mb: Number(row?.vram_total_mb) || 0,
    loaded_model: row?.loaded_model || "",
    tunnel_available: tunnelAvailable,
    ...(includeTunnelUrl && tunnelAvailable ? { tunnel_url: rawTunnelUrl } : {}),
    status_message:
      effectiveStatus === "offline" && rawStatus !== "offline" && rawStatus !== "error"
        ? "算力会话已休眠或超时离线"
        : row?.status_message || "",
    current_job_id: effectiveStatus === "busy" ? row?.current_job_id || "" : "",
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
    prompt: row.prompt,
    negative_prompt: row.negative_prompt || "",
    engine: normalizeEngine(row.engine, "comfyui"),
    mode: row.mode === "workflow" ? "workflow" : "txt2img",
    width: Number(row.width) || 768,
    height: Number(row.height) || 768,
    steps: Number(row.steps) || 4,
    cfg: Number(row.cfg) || 1,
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
    ...(gdriveId ? { gdrive_file_id: gdriveId } : {}),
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
        "UPDATE sd_worker SET status = 'error', status_message = ?, kaggle_status = 'error', updated_at = ? WHERE id = 'main'",
      )
      .bind(pushRes.error || "唤醒 Kaggle GPU 失败", now)
      .run();
    return pushRes;
  }

  await options.db
    .prepare(`
      UPDATE sd_worker
      SET status = 'waking',
          active_engine = ?,
          tunnel_url = '',
          status_message = ?,
          current_job_id = '',
          kaggle_status = 'queued',
          stop_requested = 0,
          tunnel_requested = ?,
          session_token_hash = ?,
          session_started_at = ?,
          updated_at = ?
      WHERE id = 'main'
    `)
    .bind(
      options.config.engine,
      `已向 Kaggle 推送 ${options.config.engine === "forge" ? "SD WebUI Forge" : "ComfyUI"} GPU 算力任务，正在排队分配显卡…`,
      options.config.enable_tunnel ? 1 : 0,
      sessionTokenHash,
      now,
      now,
    )
    .run();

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
    const limit = clampInt(url.searchParams.get("limit"), 1, 100, 40);

    const adminAuth = verifyAdminPassword(env, request);
    const isAdmin = adminAuth.configured && adminAuth.valid;

    const { config, workerRow: initialWorkerRow, d1Secrets } = await readConfigAndWorker(db);
    const creds = getKaggleCredentials(env, d1Secrets);
    let workerRow = initialWorkerRow;

    if (refreshKaggle && creds) {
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
            "UPDATE sd_worker SET kaggle_status = ?, status = ?, status_message = ?, updated_at = ? WHERE id = 'main'",
          )
          .bind(kStatus.status, nextStatus, nextMsg, now)
          .run();

        const refreshed = await db
          .prepare("SELECT * FROM sd_worker WHERE id = 'main'")
          .first<SdWorkerRow>();
        if (refreshed) {
          workerRow = refreshed;
        }
      }
    }

    const jobsResult = await db
      .prepare("SELECT * FROM sd_jobs ORDER BY created_at DESC LIMIT ?")
      .bind(limit)
      .all<SdJobRow>();

    const jobs = (jobsResult.results || []).map(mapJobRow);
    const worker = computeEffectiveWorkerState(workerRow, isAdmin);
    const gdCreds = getGDriveCredentials(env, config.gdrive_root_folder_id, d1Secrets);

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
      config,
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
    // 1. 公开生图动作（全员无限制生图）
    // =========================================================================
    if (action === "create_job") {
      const mode: SdJobMode = body.mode === "workflow" ? "workflow" : "txt2img";
      const prompt =
        typeof body.prompt === "string" ? body.prompt.trim().slice(0, MAX_PROMPT_LEN) : "";
      const negativePrompt =
        typeof body.negative_prompt === "string"
          ? body.negative_prompt.trim().slice(0, MAX_NEG_PROMPT_LEN)
          : "";
      const rawWorkflow = typeof body.workflow_json === "string" ? body.workflow_json.trim() : "";

      if (mode === "txt2img" && !prompt) {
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

      const engine: SdEngine =
        mode === "workflow" ? "comfyui" : normalizeEngine(body.engine, config.engine);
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

      await db
        .prepare(`
          INSERT INTO sd_jobs (
            id, prompt, negative_prompt, engine, mode, workflow_json,
            width, height, steps, cfg, seed, sampler, nickname,
            status, progress, progress_text, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, '排队等待 GPU 算力…', ?)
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
        )
        .run();

      const createdRow = await db
        .prepare("SELECT * FROM sd_jobs WHERE id = ?")
        .bind(jobId)
        .first<SdJobRow>();

      const effectiveWorker = computeEffectiveWorkerState(workerRow, false, now);
      let autoWoke = false;
      let wakeError: string | undefined;
      if (
        config.auto_wake &&
        effectiveWorker.status === "offline" &&
        getKaggleCredentials(env, d1Secrets)
      ) {
        const wakeRes = await triggerKaggleWake({ db, env, request, config, d1Secrets });
        if (wakeRes.ok) {
          autoWoke = true;
        } else {
          wakeError = wakeRes.error;
        }
      }

      const freshWorker = await db
        .prepare("SELECT * FROM sd_worker WHERE id = 'main'")
        .first<SdWorkerRow>();

      const resp: SdActionResponse = {
        status: "ok",
        message: autoWoke ? "任务已入队，正在自动唤醒 Kaggle GPU…" : "任务已加入渲染队列",
        job: createdRow ? mapJobRow(createdRow) : undefined,
        worker: computeEffectiveWorkerState(freshWorker ?? workerRow, false),
        auto_woke: autoWoke,
        ...(wakeError ? { wake_error: wakeError } : {}),
      };
      return noStoreJsonResponse(resp);
    }

    if (action === "cancel_job") {
      const jobId = typeof body.job_id === "string" ? body.job_id.trim() : "";
      if (!jobId) {
        return noStoreJsonResponse({ status: "error", message: "缺少 job_id" }, 400);
      }
      const adminAuth = verifyAdminPassword(env, request, body);
      const isAdmin = adminAuth.configured && adminAuth.valid;
      const now = Date.now();

      const res = isAdmin
        ? await db
            .prepare(
              "UPDATE sd_jobs SET status = 'cancelled', progress_text = '已取消', finished_at = ? WHERE id = ? AND status IN ('queued', 'running')",
            )
            .bind(now, jobId)
            .run()
        : await db
            .prepare(
              "UPDATE sd_jobs SET status = 'cancelled', progress_text = '已取消', finished_at = ? WHERE id = ? AND status = 'queued'",
            )
            .bind(now, jobId)
            .run();

      const changes = Number((res.meta as { changes?: number } | undefined)?.changes ?? 0);
      if (changes === 0) {
        return noStoreJsonResponse(
          { status: "error", message: "任务不存在或已开始渲染，无法取消" },
          409,
        );
      }
      return noStoreJsonResponse({ status: "ok", message: "已取消排队任务" });
    }

    if (action === "save_to_gallery") {
      const jobId = typeof body.job_id === "string" ? body.job_id.trim() : "";
      if (!jobId) {
        return noStoreJsonResponse({ status: "error", message: "缺少 job_id" }, 400);
      }
      const job = await db
        .prepare("SELECT * FROM sd_jobs WHERE id = ? AND status = 'done'")
        .bind(jobId)
        .first<SdJobRow>();
      if (!job) {
        return noStoreJsonResponse({ status: "error", message: "未找到已完成的成图" }, 404);
      }

      const chunks: Array<{ index: number; data: unknown }> = [];
      let totalBytes = Number(job.image_size) || 0;
      const gdriveId = (job.gdrive_file_id || "").trim();

      if (gdriveId) {
        const gdCreds = getGDriveCredentials(env, config.gdrive_root_folder_id, d1Secrets);
        if (!gdCreds) {
          return noStoreJsonResponse(
            { status: "error", message: "Google Drive 凭据未配置，无法读取成图" },
            503,
          );
        }
        const { accessToken } = await getGDriveAccessToken(gdCreds);
        const driveResp = await fetchGDriveFileStream(accessToken, gdriveId);
        const bytes = new Uint8Array(await driveResp.arrayBuffer());
        totalBytes = bytes.byteLength;
        const count = Math.ceil(bytes.byteLength / GALLERY_CHUNK_BYTES);
        for (let i = 0; i < count; i++) {
          chunks.push({
            index: i,
            data: bytes.slice(
              i * GALLERY_CHUNK_BYTES,
              Math.min(bytes.byteLength, (i + 1) * GALLERY_CHUNK_BYTES),
            ),
          });
        }
      } else {
        const blobs = await db
          .prepare(
            "SELECT chunk_index, data FROM sd_image_blobs WHERE job_id = ? ORDER BY chunk_index ASC",
          )
          .bind(jobId)
          .all<{ chunk_index: number; data: unknown }>();
        for (const blob of blobs.results || []) {
          chunks.push({ index: blob.chunk_index, data: blob.data });
        }
      }

      if (!chunks.length) {
        return noStoreJsonResponse({ status: "error", message: "图片数据不存在" }, 404);
      }

      await ensureGalleryTables(db);
      const mediaId = `med_sd_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 6)}`;
      const now = Date.now();
      const title = job.prompt.slice(0, 48) || "AI 画室作品";
      const desc = `AI 画室 · ${job.engine === "forge" ? "SD Forge" : "ComfyUI"} · ${job.model_used || "SDXL"} · ${job.steps} 步 · Seed ${job.actual_seed ?? job.seed}`;

      await db
        .prepare(`
          INSERT INTO media_items (
            id, kind, title, album, description, visibility, storage_tier,
            mime_type, file_size, width, height, duration, asset_url, asset_id,
            chunks_json, has_thumb, poster_url, downloads, created_at, updated_at
          ) VALUES (?, 'photo', ?, 'AI 画室', ?, 'public', 'cf_d1', ?, ?, ?, ?, 0, '', NULL, '[]', 0, '', 0, ?, ?)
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
        )
        .run();

      for (const chunk of chunks) {
        await db
          .prepare("INSERT INTO media_blobs (media_id, chunk_index, data) VALUES (?, ?, ?)")
          .bind(mediaId, chunk.index, chunk.data)
          .run();
      }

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
      action === "worker_gdrive_token"
    ) {
      const authed = await verifyWorkerToken(
        request,
        env,
        workerRow?.session_token_hash || "",
        body,
      );
      if (!authed) {
        return noStoreJsonResponse({ status: "error", message: "Worker 通信令牌无效" }, 401);
      }

      const now = Date.now();
      const modelSpec = resolveModelSpec(config);

      if (action === "worker_gdrive_token") {
        if (!config.use_gdrive) {
          return noStoreJsonResponse({ status: "ok", enabled: false });
        }
        const gdCreds = getGDriveCredentials(env, config.gdrive_root_folder_id, d1Secrets);
        if (!gdCreds) {
          return noStoreJsonResponse({ status: "ok", enabled: false });
        }
        const { accessToken, expiresInSec } = await getGDriveAccessToken(gdCreds);
        const folders = await ensureGDriveStudioFolders(accessToken, gdCreds.rootFolderId);
        return noStoreJsonResponse({
          status: "ok",
          enabled: true,
          access_token: accessToken,
          expires_in_sec: expiresInSec,
          folders,
        });
      }

      if (action === "worker_heartbeat") {
        const nextStatus = normalizeWorkerStatus(body.status);
        const activeEngine = normalizeEngine(body.active_engine, config.engine);
        const gpuName = typeof body.gpu_name === "string" ? body.gpu_name.slice(0, 120) : "";
        const vramUsed = clampInt(body.vram_used_mb, 0, 131_072, 0);
        const vramTotal = clampInt(body.vram_total_mb, 0, 131_072, 0);
        const loadedModel =
          typeof body.loaded_model === "string" ? body.loaded_model.slice(0, 160) : "";
        const tunnelUrl =
          typeof body.tunnel_url === "string" &&
          /^https:\/\/[a-z0-9.-]+/i.test(body.tunnel_url.trim())
            ? body.tunnel_url.trim().slice(0, 200)
            : "";
        const statusMsg =
          typeof body.status_message === "string" ? body.status_message.slice(0, 240) : "";
        const currentJobId =
          typeof body.current_job_id === "string" ? body.current_job_id.slice(0, 80) : "";

        await db
          .prepare(`
            UPDATE sd_worker
            SET status = ?,
                active_engine = ?,
                gpu_name = ?,
                vram_used_mb = ?,
                vram_total_mb = ?,
                loaded_model = ?,
                tunnel_url = ?,
                status_message = ?,
                current_job_id = ?,
                kaggle_status = CASE WHEN ? = 'offline' THEN 'complete' ELSE 'running' END,
                stop_requested = CASE WHEN ? = 'offline' THEN 0 ELSE stop_requested END,
                last_heartbeat_at = ?,
                updated_at = ?
            WHERE id = 'main'
          `)
          .bind(
            nextStatus,
            activeEngine,
            gpuName,
            vramUsed,
            vramTotal,
            loadedModel,
            tunnelUrl,
            statusMsg,
            currentJobId,
            nextStatus,
            nextStatus,
            now,
            now,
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

        const nextJob = await db
          .prepare("SELECT * FROM sd_jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1")
          .first<SdJobRow>();

        if (!nextJob) {
          return noStoreJsonResponse({
            status: "ok",
            job: null,
            stop_requested: false,
            tunnel_requested: tunnelRequested,
            config,
            model: modelSpec,
          });
        }

        await db
          .prepare(
            "UPDATE sd_jobs SET status = 'running', progress = 5, progress_text = 'GPU 开始渲染…', started_at = ? WHERE id = ? AND status = 'queued'",
          )
          .bind(now, nextJob.id)
          .run();

        await db
          .prepare(
            "UPDATE sd_worker SET status = 'busy', current_job_id = ?, last_heartbeat_at = ?, updated_at = ? WHERE id = 'main'",
          )
          .bind(nextJob.id, now, now)
          .run();

        return noStoreJsonResponse({
          status: "ok",
          job: {
            ...mapJobRow({ ...nextJob, status: "running", progress: 5, started_at: now }),
            workflow_json: nextJob.workflow_json || "",
          },
          stop_requested: false,
          tunnel_requested: tunnelRequested,
          config,
          model: modelSpec,
        });
      }

      if (action === "worker_progress") {
        const jobId = typeof body.job_id === "string" ? body.job_id.trim() : "";
        if (!jobId) {
          return noStoreJsonResponse({ status: "error", message: "缺少 job_id" }, 400);
        }
        const progress = clampInt(body.progress, 0, 99, 0);
        const progressText =
          typeof body.progress_text === "string" ? body.progress_text.slice(0, 120) : "";

        await db
          .prepare(
            "UPDATE sd_jobs SET progress = ?, progress_text = ? WHERE id = ? AND status = 'running'",
          )
          .bind(progress, progressText, jobId)
          .run();

        await db
          .prepare("UPDATE sd_worker SET last_heartbeat_at = ?, updated_at = ? WHERE id = 'main'")
          .bind(now, now)
          .run();

        return noStoreJsonResponse({ status: "ok" });
      }

      if (action === "worker_fail") {
        const jobId = typeof body.job_id === "string" ? body.job_id.trim() : "";
        if (!jobId) {
          return noStoreJsonResponse({ status: "error", message: "缺少 job_id" }, 400);
        }
        const errorMsg =
          typeof body.error_message === "string"
            ? body.error_message.slice(0, 500)
            : "渲染失败，请检查模型或参数";

        await db
          .prepare(
            "UPDATE sd_jobs SET status = 'failed', error_message = ?, progress_text = '渲染失败', finished_at = ? WHERE id = ?",
          )
          .bind(errorMsg, now, jobId)
          .run();

        await db
          .prepare(
            "UPDATE sd_worker SET status = 'ready', current_job_id = '', last_heartbeat_at = ?, updated_at = ? WHERE id = 'main'",
          )
          .bind(now, now)
          .run();

        return noStoreJsonResponse({ status: "ok" });
      }
    }

    // =========================================================================
    // 3. 管理员配置与算力管控动作（必须校验 ADMIN_PASSWORD）
    // =========================================================================
    const adminAuth = verifyAdminPassword(env, request, body);
    if (!adminAuth.configured) {
      return noStoreJsonResponse(
        { status: "error", message: "服务端尚未配置 ADMIN_PASSWORD 环境变量" },
        503,
      );
    }
    if (!adminAuth.valid) {
      return noStoreJsonResponse(
        { status: "error", message: "修改配置或管控算力需要管理员密码" },
        401,
      );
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

      const { accessToken } = await getGDriveAccessToken(gdCreds);
      const folders = await ensureGDriveStudioFolders(accessToken, gdCreds.rootFolderId);
      const [checkpoints, loras, vae] = await Promise.all([
        listGDriveFolderFiles(accessToken, folders.checkpoints),
        listGDriveFolderFiles(accessToken, folders.loras),
        listGDriveFolderFiles(accessToken, folders.vae),
      ]);

      return noStoreJsonResponse({
        status: "ok",
        message: `Google Drive (${gdCreds.mode === "bridge" ? "Apps Script 桥" : "OAuth"}) 连接正常：${checkpoints.length} 个主模型、${loras.length} 个 LoRA、${vae.length} 个 VAE`,
        gdrive_folders: folders,
        gdrive_models: { checkpoints, loras, vae },
      });
    }

    if (action === "update_config") {
      const now = Date.now();
      const nextEngine = normalizeEngine(body.engine, config.engine);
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

      const updated = await readConfigAndWorker(db);
      return noStoreJsonResponse({
        status: "ok",
        message: "引擎、存储与凭据配置已保存",
        config: updated.config,
        worker: computeEffectiveWorkerState(updated.workerRow, true),
      });
    }

    if (action === "wake_worker") {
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
      await db
        .prepare(
          "UPDATE sd_worker SET stop_requested = 1, status_message = '已下发休眠指令，等待 Kaggle 算力安全退出…', updated_at = ? WHERE id = 'main'",
        )
        .bind(now)
        .run();
      const fresh = await readConfigAndWorker(db);
      return noStoreJsonResponse({
        status: "ok",
        message: "已发送休眠指令，Kaggle Worker 将在数秒内优雅停机",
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

    if (action === "delete_job") {
      const jobId = typeof body.job_id === "string" ? body.job_id.trim() : "";
      if (!jobId) {
        return noStoreJsonResponse({ status: "error", message: "缺少 job_id" }, 400);
      }
      const existing = await db
        .prepare("SELECT gdrive_file_id, gdrive_meta_id FROM sd_jobs WHERE id = ?")
        .bind(jobId)
        .first<{ gdrive_file_id?: string; gdrive_meta_id?: string }>();

      const gdCreds = getGDriveCredentials(env, config.gdrive_root_folder_id, d1Secrets);
      if (gdCreds && (existing?.gdrive_file_id || existing?.gdrive_meta_id)) {
        try {
          const { accessToken } = await getGDriveAccessToken(gdCreds);
          await Promise.all([
            existing.gdrive_file_id
              ? deleteGDriveFile(accessToken, existing.gdrive_file_id)
              : Promise.resolve(),
            existing.gdrive_meta_id
              ? deleteGDriveFile(accessToken, existing.gdrive_meta_id)
              : Promise.resolve(),
          ]);
        } catch {
          // best-effort Drive cleanup
        }
      }

      await Promise.all([
        db.prepare("DELETE FROM sd_image_blobs WHERE job_id = ?").bind(jobId).run(),
        db.prepare("DELETE FROM sd_jobs WHERE id = ?").bind(jobId).run(),
      ]);
      return noStoreJsonResponse({ status: "ok", message: "作品记录已删除" });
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
