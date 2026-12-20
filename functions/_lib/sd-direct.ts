/**
 * 直连云 GPU（NexGPU 等）ComfyUI / SD WebUI Forge HTTP 客户端
 * - 严格 SSRF 地址校验（拦截回环、内网、保留段与本站自环地址）
 * - 支持一键测速与自动拉取 Checkpoint / LoRA / ControlNet 模型列表
 * - 支持 ComfyUI 异步队列推进与 SD Forge 直调出图，成图复用 finalizeRenderedJobImage 归档至 Drive / D1
 */
import type { SdConfig, SdEngine, SdRemoteModels } from "../../shared/types";
import { finalizeRenderedJobImage } from "../api/sd-image";
import type { Env } from "./env";
import { resolveModelSpec, sanitizeRemoteModels } from "./studio";

const FORGE_SAMPLER_MAP: Record<string, string> = {
  euler: "Euler",
  euler_ancestral: "Euler a",
  dpmpp_2m: "DPM++ 2M",
  dpmpp_sde: "DPM++ SDE",
  dpmpp_2m_sde: "DPM++ 2M SDE",
  lcm: "LCM",
  ddim: "DDIM",
};

export interface DirectJobRow {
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
  checkpoint?: string;
  lora?: string;
  init_image_data?: string;
  denoise?: number;
  controlnet_model?: string;
  controlnet_weight?: number;
  control_image_data?: string;
  lease: string;
  remote_id?: string;
  attempts?: number;
  started_at?: number | null;
}

export interface DirectProbeResult {
  gpuName: string;
  vramUsedMb: number;
  vramTotalMb: number;
  loadedModel: string;
  remoteModels: SdRemoteModels;
  latencyMs: number;
}

function isPrivateOrReservedIpv4(hostname: string): boolean {
  const m = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateOrReservedIpv6(rawHost: string): boolean {
  const host = rawHost.toLowerCase();
  if (!host.includes(":")) return false;
  if (host === "::" || host === "::1") return true;
  if (host.startsWith("fc") || host.startsWith("fd")) return true;
  if (
    host.startsWith("fe8") ||
    host.startsWith("fe9") ||
    host.startsWith("fea") ||
    host.startsWith("feb")
  ) {
    return true;
  }
  const v4Mapped = host.match(/::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i);
  if (v4Mapped?.[1]) {
    return isPrivateOrReservedIpv4(v4Mapped[1]);
  }
  if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/i.test(host)) {
    return true;
  }
  return false;
}

export function validateDirectEngineUrl(
  raw: string,
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "请输入远端引擎地址（如 http://公网IP:端口）" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "远端引擎地址格式无效" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "仅支持 http:// 或 https:// 协议" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "请勿在 URL 中内嵌账号密码，改用「访问凭据」栏填写" };
  }
  const host = parsed.hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "")
    .toLowerCase();
  if (!host) {
    return { ok: false, error: "远端地址缺少主机名" };
  }
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "web-cenj.pages.dev" ||
    /\.edgeone\.(?:dev|cool|run)$/.test(host) ||
    /^(?:\d+|0x[0-9a-f]+)$/i.test(host)
  ) {
    return { ok: false, error: "不允许直连本地、内网或本站地址" };
  }
  if (isPrivateOrReservedIpv4(host) || isPrivateOrReservedIpv6(host)) {
    return { ok: false, error: "不允许直连私有网段或保留 IP 地址" };
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return { ok: true, url: `${parsed.origin}${cleanPath}` };
}

export function buildDirectAuthHeaders(rawSecret: string): Record<string, string> {
  const clean = rawSecret.trim();
  if (!clean) return {};
  if (/^(?:Basic|Bearer)\s+\S+/i.test(clean)) {
    return { Authorization: clean };
  }
  if (clean.includes(":")) {
    return { Authorization: `Basic ${btoa(clean)}` };
  }
  return { Authorization: `Bearer ${clean}` };
}

async function directFetch(
  url: string,
  authSecret: string,
  init: RequestInit = {},
  timeoutMs = 15_000,
): Promise<Response> {
  const headers = new Headers(init.headers);
  const authHeaders = buildDirectAuthHeaders(authSecret);
  for (const [k, v] of Object.entries(authHeaders)) {
    headers.set(k, v);
  }
  const resp = await fetch(url, {
    ...init,
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (resp.status >= 300 && resp.status < 400) {
    throw new Error(`远端引擎返回重定向（HTTP ${resp.status}），请填写最终直连地址`);
  }
  return resp;
}

function extractComfyComboOptions(objInfo: unknown, nodeName: string, inputKey: string): string[] {
  if (!objInfo || typeof objInfo !== "object") return [];
  const node = (objInfo as Record<string, unknown>)[nodeName];
  if (!node || typeof node !== "object") return [];
  const input = (node as { input?: { required?: Record<string, unknown> } }).input?.required;
  const field = input?.[inputKey];
  if (!Array.isArray(field) || !Array.isArray(field[0])) return [];
  return field[0].filter((x): x is string => typeof x === "string" && x.trim().length > 0);
}

export async function probeDirectEngine(opts: {
  baseUrl: string;
  authSecret: string;
  engine: SdEngine;
}): Promise<DirectProbeResult> {
  const validated = validateDirectEngineUrl(opts.baseUrl);
  if (!validated.ok) throw new Error(validated.error);
  const base = validated.url;
  const started = Date.now();

  if (opts.engine === "comfyui") {
    const statsResp = await directFetch(`${base}/system_stats`, opts.authSecret, {}, 12_000);
    if (!statsResp.ok) {
      throw new Error(`ComfyUI 连接失败（HTTP ${statsResp.status}）`);
    }
    const stats = (await statsResp.json()) as {
      devices?: Array<{ name?: string; vram_total?: number; vram_free?: number }>;
    };
    const dev = stats.devices?.[0];
    const vramTotalMb = dev?.vram_total ? Math.round(dev.vram_total / (1024 * 1024)) : 0;
    const vramFreeMb = dev?.vram_free ? Math.round(dev.vram_free / (1024 * 1024)) : 0;
    const vramUsedMb = vramTotalMb > 0 ? Math.max(0, vramTotalMb - vramFreeMb) : 0;
    const gpuName = (dev?.name || "ComfyUI GPU").slice(0, 120);

    const [ckptJson, loraJson, cnJson] = await Promise.all([
      directFetch(`${base}/object_info/CheckpointLoaderSimple`, opts.authSecret, {}, 10_000)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      directFetch(`${base}/object_info/LoraLoader`, opts.authSecret, {}, 10_000)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      directFetch(`${base}/object_info/ControlNetLoader`, opts.authSecret, {}, 10_000)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);

    const remoteModels = sanitizeRemoteModels({
      checkpoints: extractComfyComboOptions(ckptJson, "CheckpointLoaderSimple", "ckpt_name"),
      loras: extractComfyComboOptions(loraJson, "LoraLoader", "lora_name"),
      controlnet: extractComfyComboOptions(cnJson, "ControlNetLoader", "control_net_name"),
    });

    return {
      gpuName,
      vramUsedMb,
      vramTotalMb,
      loadedModel: remoteModels.checkpoints[0] || "",
      remoteModels,
      latencyMs: Math.max(1, Date.now() - started),
    };
  }

  // SD WebUI Forge
  const modelsResp = await directFetch(`${base}/sdapi/v1/sd-models`, opts.authSecret, {}, 12_000);
  if (!modelsResp.ok) {
    throw new Error(`SD Forge 连接失败（HTTP ${modelsResp.status}）`);
  }
  const modelsRaw = (await modelsResp.json()) as Array<{ model_name?: string; filename?: string }>;
  const checkpoints = Array.isArray(modelsRaw)
    ? modelsRaw
        .map((m) => {
          const fname = (m.filename || "").split(/[\\/]/).pop() || "";
          return fname || m.model_name || "";
        })
        .filter(Boolean)
    : [];

  const [lorasRaw, cnRaw, memRaw, optRaw] = await Promise.all([
    directFetch(`${base}/sdapi/v1/loras`, opts.authSecret, {}, 10_000)
      .then((r) => (r.ok ? r.json() : []))
      .catch(() => []),
    directFetch(`${base}/controlnet/model_list`, opts.authSecret, {}, 8_000)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    directFetch(`${base}/sdapi/v1/memory`, opts.authSecret, {}, 8_000)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    directFetch(`${base}/sdapi/v1/options`, opts.authSecret, {}, 8_000)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
  ]);

  const loras = Array.isArray(lorasRaw)
    ? (lorasRaw as Array<{ name?: string; path?: string }>)
        .map((l) => {
          const file = (l.path || "").split(/[\\/]/).pop() || "";
          return file || (l.name ? `${l.name}.safetensors` : "");
        })
        .filter(Boolean)
    : [];
  const controlnet = Array.isArray((cnRaw as { model_list?: unknown[] } | null)?.model_list)
    ? ((cnRaw as { model_list: unknown[] }).model_list.filter(
        (x): x is string => typeof x === "string",
      ) as string[])
    : [];

  const cudaMem = (memRaw as { cuda?: { system?: { used?: number; total?: number } } } | null)?.cuda
    ?.system;
  const vramUsedMb = cudaMem?.used ? Math.round(cudaMem.used / (1024 * 1024)) : 0;
  const vramTotalMb = cudaMem?.total ? Math.round(cudaMem.total / (1024 * 1024)) : 0;
  const loadedModel =
    typeof (optRaw as { sd_model_checkpoint?: unknown } | null)?.sd_model_checkpoint === "string"
      ? String((optRaw as { sd_model_checkpoint: string }).sd_model_checkpoint).slice(0, 160)
      : checkpoints[0] || "";

  return {
    gpuName: "SD Forge GPU",
    vramUsedMb,
    vramTotalMb,
    loadedModel,
    remoteModels: sanitizeRemoteModels({ checkpoints, loras, controlnet }),
    latencyMs: Math.max(1, Date.now() - started),
  };
}

function decodeDataUrl(dataUrl: string): { bytes: Uint8Array; mime: string; ext: string } {
  const m = dataUrl.trim().match(/^data:(image\/(png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m?.[1] || !m[2] || !m[3]) {
    throw new Error("输入图片格式无效");
  }
  const binary = atob(m[3]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { bytes, mime: m[1], ext: m[2] === "jpeg" ? "jpg" : m[2] };
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function stripExt(name: string): string {
  return name.replace(/\.(?:safetensors|ckpt)$/i, "");
}

function buildComfyWorkflow(job: DirectJobRow, ckptName: string, actualSeed: number) {
  const steps = Math.max(1, Math.min(50, Math.round(job.steps || 4)));
  const cfg = Number.isFinite(job.cfg) ? job.cfg : 1.0;
  const width = Math.max(256, Math.min(1536, Math.round((job.width || 768) / 64) * 64));
  const height = Math.max(256, Math.min(1536, Math.round((job.height || 768) / 64) * 64));
  const sampler = job.sampler || "euler_ancestral";
  const scheduler = steps <= 8 ? "sgm_uniform" : "karras";
  return {
    "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: ckptName } },
    "5": { class_type: "EmptyLatentImage", inputs: { width, height, batch_size: 1 } },
    "6": { class_type: "CLIPTextEncode", inputs: { text: job.prompt || "", clip: ["4", 1] } },
    "7": {
      class_type: "CLIPTextEncode",
      inputs: { text: job.negative_prompt || "", clip: ["4", 1] },
    },
    "3": {
      class_type: "KSampler",
      inputs: {
        seed: actualSeed,
        steps,
        cfg,
        sampler_name: sampler,
        scheduler,
        denoise: 1.0,
        model: ["4", 0],
        positive: ["6", 0],
        negative: ["7", 0],
        latent_image: ["5", 0],
      },
    },
    "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
    "9": {
      class_type: "SaveImage",
      inputs: { filename_prefix: "_studio_queue/web_cenj", images: ["8", 0] },
    },
  } as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
}

async function uploadComfyImage(
  baseUrl: string,
  authSecret: string,
  dataUrl: string,
  filename: string,
): Promise<string> {
  const { bytes, mime, ext } = decodeDataUrl(dataUrl);
  const fullName = `${filename}.${ext}`;
  const form = new FormData();
  form.append("image", new Blob([bytes], { type: mime }), fullName);
  form.append("overwrite", "true");
  const resp = await directFetch(
    `${baseUrl}/upload/image`,
    authSecret,
    { method: "POST", body: form },
    25_000,
  );
  if (!resp.ok) throw new Error(`上传参考图到 ComfyUI 失败（HTTP ${resp.status}）`);
  const json = (await resp.json()) as { name?: string };
  if (!json.name) throw new Error("ComfyUI 未返回上传图片文件名");
  return json.name;
}

async function markJobFailedOrRetry(
  db: D1Database,
  jobId: string,
  lease: string,
  errorMessage: string,
): Promise<void> {
  const now = Date.now();
  await db
    .prepare(`UPDATE sd_jobs SET status=CASE WHEN attempts<2 THEN 'queued' ELSE 'failed' END,
      error_message=CASE WHEN attempts<2 THEN '' ELSE ? END,
      progress_text='渲染失败',progress=0,lease='',remote_id='',slot=NULL,
      finished_at=CASE WHEN attempts<2 THEN NULL ELSE ? END
      WHERE id=? AND status='running' AND lease=?`)
    .bind(errorMessage.slice(0, 500), now, jobId, lease)
    .run();
}

function resolveDefaultCheckpoint(config: SdConfig, loadedModel: string): string {
  if (config.model_preset === "custom" && config.model_filename.trim()) {
    return config.model_filename.trim();
  }
  if (config.model_filename.trim()) return config.model_filename.trim();
  if (loadedModel.trim()) return loadedModel.trim();
  return resolveModelSpec(config).filename;
}

async function submitDirectComfyJob(opts: {
  db: D1Database;
  baseUrl: string;
  authSecret: string;
  config: SdConfig;
  loadedModel: string;
  job: DirectJobRow;
}): Promise<void> {
  const { db, baseUrl, authSecret, config, loadedModel, job } = opts;
  const ckptName = (job.checkpoint || "").trim() || resolveDefaultCheckpoint(config, loadedModel);
  const actualSeed =
    typeof job.seed === "number" && job.seed >= 0
      ? Math.floor(job.seed)
      : Math.floor(Math.random() * 2_147_483_647) + 1;

  let workflow: Record<string, { class_type: string; inputs: Record<string, unknown> }>;
  if (job.mode === "workflow" && job.workflow_json) {
    workflow = JSON.parse(job.workflow_json.replace(/__MODEL__/g, ckptName)) as Record<
      string,
      { class_type: string; inputs: Record<string, unknown> }
    >;
  } else {
    workflow = buildComfyWorkflow(job, ckptName, actualSeed);
    if (job.lora && workflow["3"] && workflow["6"] && workflow["7"]) {
      workflow["10"] = {
        class_type: "LoraLoader",
        inputs: {
          model: ["4", 0],
          clip: ["4", 1],
          lora_name: job.lora,
          strength_model: 1.0,
          strength_clip: 1.0,
        },
      };
      workflow["3"].inputs.model = ["10", 0];
      workflow["6"].inputs.clip = ["10", 1];
      workflow["7"].inputs.clip = ["10", 1];
    }
    if (job.mode === "img2img" && job.init_image_data && workflow["3"]) {
      const uploaded = await uploadComfyImage(
        baseUrl,
        authSecret,
        job.init_image_data,
        `${job.id}_init`,
      );
      workflow["11"] = { class_type: "LoadImage", inputs: { image: uploaded } };
      workflow["12"] = {
        class_type: "VAEEncode",
        inputs: { pixels: ["11", 0], vae: ["4", 2] },
      };
      workflow["3"].inputs.latent_image = ["12", 0];
      workflow["3"].inputs.denoise = Math.max(0.05, Math.min(1.0, Number(job.denoise ?? 0.7)));
    }
    if (job.controlnet_model && job.control_image_data && workflow["3"]) {
      const ctrlUploaded = await uploadComfyImage(
        baseUrl,
        authSecret,
        job.control_image_data,
        `${job.id}_ctrl`,
      );
      workflow["13"] = { class_type: "LoadImage", inputs: { image: ctrlUploaded } };
      workflow["14"] = {
        class_type: "ControlNetLoader",
        inputs: { control_net_name: job.controlnet_model },
      };
      workflow["15"] = {
        class_type: "ControlNetApplyAdvanced",
        inputs: {
          positive: workflow["3"].inputs.positive,
          negative: workflow["3"].inputs.negative,
          control_net: ["14", 0],
          image: ["13", 0],
          strength: Math.max(0, Math.min(2, Number(job.controlnet_weight ?? 0.8))),
          start_percent: 0.0,
          end_percent: 1.0,
        },
      };
      workflow["3"].inputs.positive = ["15", 0];
      workflow["3"].inputs.negative = ["15", 1];
    }
  }

  for (const node of Object.values(workflow)) {
    if (node?.class_type === "SaveImage" && node.inputs) {
      node.inputs.filename_prefix = "_studio_queue/web_cenj";
    }
  }

  const resp = await directFetch(
    `${baseUrl}/prompt`,
    authSecret,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: workflow, client_id: "web-cenj-direct" }),
    },
    25_000,
  );
  if (!resp.ok) {
    throw new Error(`ComfyUI 拒绝任务（HTTP ${resp.status}）`);
  }
  const queued = (await resp.json()) as { prompt_id?: string };
  if (!queued.prompt_id) {
    throw new Error("ComfyUI 未返回 prompt_id");
  }
  await db
    .prepare(
      "UPDATE sd_jobs SET remote_id=?, actual_seed=?, model_used=?, progress=18, progress_text='已提交至 ComfyUI，排队采样中…', last_progress=? WHERE id=? AND status='running' AND lease=?",
    )
    .bind(queued.prompt_id, actualSeed, ckptName, Date.now(), job.id, job.lease)
    .run();
}

async function pollDirectComfyJob(opts: {
  db: D1Database;
  env: Env;
  baseUrl: string;
  authSecret: string;
  job: DirectJobRow;
}): Promise<void> {
  const { db, env, baseUrl, authSecret, job } = opts;
  const promptId = (job.remote_id || "").trim();
  if (!promptId) return;

  const histResp = await directFetch(
    `${baseUrl}/history/${encodeURIComponent(promptId)}`,
    authSecret,
    {},
    12_000,
  );
  if (!histResp.ok) return;
  const hist = (await histResp.json()) as Record<
    string,
    {
      status?: { status_str?: string; messages?: unknown };
      outputs?: Record<
        string,
        { images?: Array<{ filename?: string; subfolder?: string; type?: string }> }
      >;
    }
  >;
  const entry = hist[promptId];
  if (entry) {
    if (entry.status?.status_str === "error") {
      await markJobFailedOrRetry(db, job.id, job.lease, "ComfyUI 工作流执行出错");
      return;
    }
    const outputs = entry.outputs || {};
    for (const nodeOut of Object.values(outputs)) {
      const img = nodeOut?.images?.[0];
      if (!img?.filename) continue;
      const qs = new URLSearchParams({
        filename: img.filename,
        subfolder: img.subfolder || "",
        type: img.type || "output",
      });
      const imgResp = await directFetch(`${baseUrl}/view?${qs.toString()}`, authSecret, {}, 30_000);
      if (!imgResp.ok) {
        throw new Error(`拉取 ComfyUI 成图失败（HTTP ${imgResp.status}）`);
      }
      const bytes = new Uint8Array(await imgResp.arrayBuffer());
      const mime =
        (imgResp.headers.get("Content-Type") || "image/png").split(";")[0] || "image/png";
      const durationMs = job.started_at ? Math.max(0, Date.now() - Number(job.started_at)) : 0;
      await finalizeRenderedJobImage({
        db,
        env,
        jobId: job.id,
        lease: job.lease,
        bytes,
        mime,
        width: job.width,
        height: job.height,
        durationMs,
      });
      await db
        .prepare(
          "UPDATE sd_worker SET status='ready', current_job_id='', updated_at=? WHERE id='main'",
        )
        .bind(Date.now())
        .run();
      return;
    }
    await markJobFailedOrRetry(
      db,
      job.id,
      job.lease,
      "ComfyUI 工作流未输出任何图片节点（请确认包含 SaveImage）",
    );
    return;
  }

  // Still queued or executing on ComfyUI
  const queueResp = await directFetch(`${baseUrl}/queue`, authSecret, {}, 8_000).catch(() => null);
  if (queueResp?.ok) {
    const q = (await queueResp.json()) as {
      queue_running?: unknown[][];
      queue_pending?: unknown[][];
    };
    const isRunning =
      Array.isArray(q.queue_running) && q.queue_running.some((x) => x[1] === promptId);
    const isPending =
      Array.isArray(q.queue_pending) && q.queue_pending.some((x) => x[1] === promptId);
    if (isRunning || isPending) {
      await db
        .prepare(
          "UPDATE sd_jobs SET progress=?, progress_text=?, last_progress=? WHERE id=? AND status='running' AND lease=?",
        )
        .bind(
          isRunning ? 55 : 22,
          isRunning ? "ComfyUI 采样渲染中…" : "ComfyUI 队列等待中…",
          Date.now(),
          job.id,
          job.lease,
        )
        .run();
    }
  }
}

async function runDirectForgeJob(opts: {
  db: D1Database;
  env: Env;
  baseUrl: string;
  authSecret: string;
  config: SdConfig;
  loadedModel: string;
  job: DirectJobRow;
}): Promise<void> {
  const { db, env, baseUrl, authSecret, config, loadedModel, job } = opts;
  const started = Date.now();
  try {
    if (job.mode === "workflow") {
      throw new Error("当前引擎为 SD WebUI Forge，请切换 ComfyUI 运行工作流 JSON");
    }
    const ckpt = (job.checkpoint || "").trim() || resolveDefaultCheckpoint(config, loadedModel);
    const actualSeed =
      typeof job.seed === "number" && job.seed >= 0
        ? Math.floor(job.seed)
        : Math.floor(Math.random() * 2_147_483_647) + 1;
    const steps = Math.max(1, Math.min(50, Math.round(job.steps || 4)));
    const payload: Record<string, unknown> = {
      prompt: job.lora ? `${job.prompt || ""} <lora:${stripExt(job.lora)}:1>` : job.prompt || "",
      negative_prompt: job.negative_prompt || "",
      steps,
      cfg_scale: Number.isFinite(job.cfg) ? job.cfg : 1.0,
      width: Math.max(256, Math.min(1536, Math.round((job.width || 768) / 64) * 64)),
      height: Math.max(256, Math.min(1536, Math.round((job.height || 768) / 64) * 64)),
      seed: actualSeed,
      sampler_name: FORGE_SAMPLER_MAP[job.sampler || "euler_ancestral"] || "Euler a",
      scheduler: steps <= 8 ? "SGM Uniform" : "Karras",
      batch_size: 1,
      save_images: false,
    };
    if (ckpt) {
      payload.override_settings = { sd_model_checkpoint: ckpt };
    }
    const isImg2Img = job.mode === "img2img" && Boolean(job.init_image_data);
    if (isImg2Img && job.init_image_data) {
      const { bytes } = decodeDataUrl(job.init_image_data);
      payload.init_images = [encodeBase64(bytes)];
      payload.denoising_strength = Math.max(0.05, Math.min(1.0, Number(job.denoise ?? 0.7)));
    }
    if (job.controlnet_model && job.control_image_data) {
      const { bytes } = decodeDataUrl(job.control_image_data);
      payload.alwayson_scripts = {
        controlnet: {
          args: [
            {
              enabled: true,
              image: encodeBase64(bytes),
              module: "none",
              model: stripExt(job.controlnet_model),
              weight: Math.max(0, Math.min(2, Number(job.controlnet_weight ?? 0.8))),
              guidance_start: 0.0,
              guidance_end: 1.0,
            },
          ],
        },
      };
    }

    const endpoint = isImg2Img ? "img2img" : "txt2img";
    const resp = await directFetch(
      `${baseUrl}/sdapi/v1/${endpoint}`,
      authSecret,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      180_000,
    );
    if (!resp.ok) {
      throw new Error(`SD Forge 渲染请求失败（HTTP ${resp.status}）`);
    }
    const result = (await resp.json()) as { images?: string[]; info?: string };
    const b64 = result.images?.[0];
    if (!b64) {
      throw new Error("SD Forge 未返回图片");
    }
    const cleanB64 = b64.includes(",") ? b64.split(",").pop() || "" : b64;
    const rawBin = atob(cleanB64);
    const bytes = new Uint8Array(rawBin.length);
    for (let i = 0; i < rawBin.length; i++) {
      bytes[i] = rawBin.charCodeAt(i);
    }
    let resolvedSeed = actualSeed;
    try {
      const info = JSON.parse(result.info || "{}") as { seed?: unknown };
      if (typeof info.seed === "number" && Number.isFinite(info.seed)) {
        resolvedSeed = Math.floor(info.seed);
      }
    } catch {
      // keep requested seed
    }
    await finalizeRenderedJobImage({
      db,
      env,
      jobId: job.id,
      lease: job.lease,
      bytes,
      mime: "image/png",
      width: job.width,
      height: job.height,
      actualSeed: resolvedSeed,
      modelUsed: ckpt,
      durationMs: Math.max(0, Date.now() - started),
    });
    await db
      .prepare(
        "UPDATE sd_worker SET status='ready', current_job_id='', updated_at=? WHERE id='main'",
      )
      .bind(Date.now())
      .run();
  } catch (err) {
    const message = err instanceof Error ? err.message : "SD Forge 渲染失败";
    await markJobFailedOrRetry(db, job.id, job.lease, message);
    await db
      .prepare(
        "UPDATE sd_worker SET status='error', status_message=?, current_job_id='', updated_at=? WHERE id='main'",
      )
      .bind(message.slice(0, 220), Date.now())
      .run();
  }
}

async function claimNextDirectJob(
  db: D1Database,
  engine: SdEngine,
  leasePrefix: string,
): Promise<DirectJobRow | null> {
  const now = Date.now();
  const lease = `${leasePrefix}:${crypto.randomUUID()}`;
  const job = await db
    .prepare(`UPDATE sd_jobs SET status='running', lease=?, slot=0, attempts=attempts+1,
      progress=10, progress_text='正在连接直连 GPU…', started_at=?, last_progress=?
      WHERE id=(SELECT id FROM sd_jobs WHERE status='queued' AND engine=? ORDER BY created_at, rowid LIMIT 1)
      AND NOT EXISTS(SELECT 1 FROM sd_jobs WHERE status='running' AND lease LIKE 'direct%')
      RETURNING *`)
    .bind(lease, now, now, engine)
    .first<DirectJobRow>();
  return job ?? null;
}

export async function tickDirectJobs(opts: {
  db: D1Database;
  env: Env;
  config: SdConfig;
  authSecret: string;
  loadedModel: string;
  waitUntil: (p: Promise<unknown>) => void;
}): Promise<void> {
  const { db, env, config, authSecret, loadedModel, waitUntil } = opts;
  const validated = validateDirectEngineUrl(config.direct_url);
  if (!validated.ok) return;
  const baseUrl = validated.url;

  const running = await db
    .prepare("SELECT * FROM sd_jobs WHERE status='running' AND lease LIKE 'direct%' LIMIT 1")
    .first<DirectJobRow>();

  if (running) {
    if (running.lease.startsWith("direct-comfy:")) {
      try {
        await pollDirectComfyJob({ db, env, baseUrl, authSecret, job: running });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "ComfyUI 状态查询失败";
        await markJobFailedOrRetry(db, running.id, running.lease, msg);
      }
      return;
    }
    if (running.lease.startsWith("direct-forge:")) {
      const progResp = await directFetch(
        `${baseUrl}/sdapi/v1/progress?skip_current_image=true`,
        authSecret,
        {},
        5_000,
      ).catch(() => null);
      if (progResp?.ok) {
        const p = (await progResp.json()) as {
          progress?: number;
          state?: { sampling_step?: number; sampling_steps?: number };
        };
        const pct = Math.max(10, Math.min(95, Math.round(Number(p.progress || 0) * 95)));
        const text = p.state?.sampling_steps
          ? `Step ${p.state.sampling_step ?? 0}/${p.state.sampling_steps}`
          : "SD Forge 渲染中…";
        await db
          .prepare(
            "UPDATE sd_jobs SET progress=?, progress_text=?, last_progress=? WHERE id=? AND status='running' AND lease=?",
          )
          .bind(pct, text, Date.now(), running.id, running.lease)
          .run();
      }
      return;
    }
  }

  // No direct job running: try claiming next queued job for current engine
  if (config.engine === "comfyui") {
    const claimed = await claimNextDirectJob(db, "comfyui", "direct-comfy");
    if (!claimed) return;
    await db
      .prepare(
        "UPDATE sd_worker SET status='busy', active_engine='comfyui', current_job_id=?, status_message='直连 ComfyUI 渲染中…', last_heartbeat_at=?, updated_at=? WHERE id='main'",
      )
      .bind(claimed.id, Date.now(), Date.now())
      .run();
    try {
      await submitDirectComfyJob({
        db,
        baseUrl,
        authSecret,
        config,
        loadedModel,
        job: claimed,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "提交 ComfyUI 任务失败";
      await markJobFailedOrRetry(db, claimed.id, claimed.lease, msg);
      await db
        .prepare(
          "UPDATE sd_worker SET status='error', status_message=?, current_job_id='', updated_at=? WHERE id='main'",
        )
        .bind(msg.slice(0, 220), Date.now())
        .run();
    }
  } else {
    const claimed = await claimNextDirectJob(db, "forge", "direct-forge");
    if (!claimed) return;
    await db
      .prepare(
        "UPDATE sd_worker SET status='busy', active_engine='forge', current_job_id=?, status_message='直连 SD Forge 渲染中…', last_heartbeat_at=?, updated_at=? WHERE id='main'",
      )
      .bind(claimed.id, Date.now(), Date.now())
      .run();
    waitUntil(
      runDirectForgeJob({
        db,
        env,
        baseUrl,
        authSecret,
        config,
        loadedModel,
        job: claimed,
      }),
    );
  }
}

export async function cancelDirectJob(opts: {
  baseUrl: string;
  authSecret: string;
  lease: string;
  remoteId: string;
}): Promise<void> {
  const validated = validateDirectEngineUrl(opts.baseUrl);
  if (!validated.ok) return;
  const base = validated.url;
  try {
    if (opts.lease.startsWith("direct-comfy:")) {
      if (opts.remoteId) {
        await directFetch(
          `${base}/queue`,
          opts.authSecret,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ delete: [opts.remoteId] }),
          },
          5_000,
        );
      }
      await directFetch(`${base}/interrupt`, opts.authSecret, { method: "POST" }, 5_000);
    } else if (opts.lease.startsWith("direct-forge:")) {
      await directFetch(`${base}/sdapi/v1/interrupt`, opts.authSecret, { method: "POST" }, 5_000);
    }
  } catch {
    // best-effort cancel
  }
}
