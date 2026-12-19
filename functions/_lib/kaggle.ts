/**
 * Kaggle REST API 客户端、SDXL 模型预设与 Worker 通信令牌工具
 */
import type { SdConfig, SdModelPreset, SdModelPresetId } from "../../shared/types";
import { safeEqual } from "./auth";
import { type Env, getEnvString } from "./env";

export const KAGGLE_API_BASE = "https://www.kaggle.com/api/v1";

export const SD_MODEL_PRESETS: readonly SdModelPreset[] = [
  {
    id: "sdxl_turbo",
    name: "SDXL Turbo 1.0 (FP16)",
    subtitle: "官方 1–4 步极速模型 · T4 单张 ~2 秒 · 适合快速出图与构图",
    filename: "sd_xl_turbo_1.0_fp16.safetensors",
    url: "https://huggingface.co/stabilityai/sdxl-turbo/resolve/main/sd_xl_turbo_1.0_fp16.safetensors",
    recommendedSteps: 4,
    recommendedCfg: 1.0,
    recommendedWidth: 768,
    recommendedHeight: 768,
    recommendedSampler: "euler_ancestral",
  },
  {
    id: "sdxl_lightning",
    name: "DreamShaper XL Turbo v2.1",
    subtitle: "4–8 步高画质风格化 SDXL · 兼顾速度与构图美学",
    filename: "DreamShaperXL_Turbo_v2_1.safetensors",
    url: "https://huggingface.co/Lykon/dreamshaper-xl-v2-turbo/resolve/main/DreamShaperXL_Turbo_v2_1.safetensors",
    recommendedSteps: 6,
    recommendedCfg: 2.0,
    recommendedWidth: 1024,
    recommendedHeight: 1024,
    recommendedSampler: "dpmpp_sde",
  },
  {
    id: "realvis_lightning",
    name: "RealVisXL V4.0 Lightning",
    subtitle: "5 步写实摄影风 SDXL Lightning · 细腻光影与人像",
    filename: "RealVisXL_V4.0_Lightning.safetensors",
    url: "https://huggingface.co/SG161222/RealVisXL_V4.0_Lightning/resolve/main/RealVisXL_V4.0_Lightning.safetensors",
    recommendedSteps: 5,
    recommendedCfg: 1.5,
    recommendedWidth: 1024,
    recommendedHeight: 1024,
    recommendedSampler: "dpmpp_sde",
  },
  {
    id: "custom",
    name: "自定义模型（直链 / Kaggle Dataset）",
    subtitle: "指定任意公开 .safetensors 直链，或挂载 Kaggle Dataset 零等待加载",
    filename: "",
    url: "",
    recommendedSteps: 6,
    recommendedCfg: 2.0,
    recommendedWidth: 1024,
    recommendedHeight: 1024,
    recommendedSampler: "euler_ancestral",
  },
] as const;

export function getModelPreset(id: string): SdModelPreset {
  return (
    SD_MODEL_PRESETS.find((preset) => preset.id === id) ?? (SD_MODEL_PRESETS[0] as SdModelPreset)
  );
}

export function isValidPresetId(value: unknown): value is SdModelPresetId {
  return SD_MODEL_PRESETS.some((preset) => preset.id === value);
}

export function resolveModelSpec(config: SdConfig): { filename: string; url: string } {
  if (config.model_preset === "custom") {
    const url = config.model_url.trim();
    let filename = config.model_filename.trim();
    if (!filename && url) {
      const cleanPath = url.split("?")[0] ?? "";
      const parts = cleanPath.split("/").filter(Boolean);
      filename = parts[parts.length - 1] ?? "custom_model.safetensors";
    }
    return {
      filename: filename || "custom_model.safetensors",
      url,
    };
  }
  const preset = getModelPreset(config.model_preset);
  return {
    filename: config.model_filename.trim() || preset.filename,
    url: config.model_url.trim() || preset.url,
  };
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function generateSessionToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `sdw_${hex}`;
}

export function extractWorkerToken(
  request: Request,
  body?: Record<string, unknown> | null,
): string {
  const headerToken = (request.headers.get("X-SD-Worker-Token") || "").trim();
  if (headerToken) return headerToken;
  const auth = request.headers.get("Authorization") || "";
  if (auth.startsWith("Bearer ")) {
    return auth.slice(7).trim();
  }
  if (body && typeof body.worker_token === "string" && body.worker_token.trim()) {
    return body.worker_token.trim();
  }
  return "";
}

export async function verifyWorkerToken(
  request: Request,
  env: Env,
  sessionTokenHash: string,
  body?: Record<string, unknown> | null,
): Promise<boolean> {
  const provided = extractWorkerToken(request, body);
  if (!provided) return false;

  const staticSecret = getEnvString(env, "SD_WORKER_SECRET");
  if (!sessionTokenHash && staticSecret && safeEqual(provided, staticSecret)) {
    return true;
  }

  if (sessionTokenHash) {
    const providedHash = await sha256Hex(provided);
    if (safeEqual(providedHash, sessionTokenHash)) {
      return true;
    }
  }

  return false;
}

export function getKaggleCredentials(
  env: Env,
  d1Secrets: Record<string, string> = {},
): { username: string; key: string } | null {
  const username = (d1Secrets.kaggle_username || getEnvString(env, "KAGGLE_USERNAME")).trim();
  const key = (d1Secrets.kaggle_key || getEnvString(env, "KAGGLE_KEY")).trim();
  if (!username || !key) return null;
  return { username, key };
}

function buildKaggleAuthHeader(username: string, key: string): string {
  return `Basic ${btoa(`${username}:${key}`)}`;
}

export function normalizeKaggleSlug(
  rawSlug: string,
  username: string,
): {
  owner: string;
  slug: string;
  fullSlug: string;
} {
  const cleanUser = username.trim().toLowerCase();
  const trimmed = rawSlug.trim().replace(/^\/+|\/+$/g, "");
  let owner = cleanUser;
  let slug = "web-cenj-sd-worker";

  if (trimmed.includes("/")) {
    const [maybeOwner, maybeSlug] = trimmed.split("/", 2);
    if (maybeOwner?.trim()) owner = maybeOwner.trim().toLowerCase();
    if (maybeSlug?.trim()) slug = maybeSlug.trim().toLowerCase();
  } else if (trimmed) {
    slug = trimmed.toLowerCase();
  }

  slug = slug.replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "web-cenj-sd-worker";
  return {
    owner,
    slug,
    fullSlug: `${owner}/${slug}`,
  };
}

export function parseKaggleDatasets(raw: string): string[] {
  if (!raw.trim()) return [];
  const seen = new Set<string>();
  const list: string[] = [];
  for (const part of raw.split(/[\n,;]+/)) {
    const clean = part.trim().replace(/^\/+|\/+$/g, "");
    if (clean.includes("/") && !seen.has(clean)) {
      seen.add(clean);
      list.push(clean);
    }
  }
  return list.slice(0, 10);
}

/**
 * 推送到 Kaggle Private GPU Script 的极简引导程序：
 * 仅携带站点地址与本次一次性会话令牌，启动后自动拉取最新版 /kaggle/worker.py 运行。
 */
export function buildKaggleBootstrapScript(siteOrigin: string, sessionToken: string): string {
  const cleanOrigin = siteOrigin.replace(/\/+$/, "");
  return [
    "# Web-Cenj Kaggle GPU Worker Bootstrap (auto-generated)",
    "import os",
    "import subprocess",
    "import sys",
    "import urllib.request",
    "",
    `SITE_URL = ${JSON.stringify(cleanOrigin)}`,
    `SESSION_TOKEN = ${JSON.stringify(sessionToken)}`,
    'WORKER_PATH = "/kaggle/working/web_cenj_sd_worker.py"',
    "",
    'os.environ["WEB_CENJ_SITE_URL"] = SITE_URL',
    'os.environ["WEB_CENJ_WORKER_TOKEN"] = SESSION_TOKEN',
    "",
    'script_url = SITE_URL + "/kaggle/worker.py"',
    'print("[bootstrap] Downloading worker from", script_url, flush=True)',
    'req = urllib.request.Request(script_url, headers={"User-Agent": "web-cenj-kaggle-bootstrap/1.0"})',
    "with urllib.request.urlopen(req, timeout=30) as resp:",
    "    code = resp.read()",
    'if len(code) < 500 or b"def main(" not in code:',
    '    raise RuntimeError("Downloaded worker.py appears invalid or truncated")',
    'with open(WORKER_PATH, "wb") as f:',
    "    f.write(code)",
    'print("[bootstrap] Launching worker...", flush=True)',
    "rc = subprocess.call([sys.executable, WORKER_PATH])",
    "if rc != 0:",
    '    raise SystemExit(f"Worker exited with code {rc}")',
    "",
  ].join("\n");
}

export interface KagglePushResult {
  ok: boolean;
  ref?: string;
  url?: string;
  versionNumber?: number;
  error?: string;
}

export async function pushKaggleWorkerKernel(options: {
  username: string;
  key: string;
  kaggleSlug: string;
  kaggleDatasets: string;
  siteOrigin: string;
  sessionToken: string;
}): Promise<KagglePushResult> {
  const { fullSlug, slug } = normalizeKaggleSlug(options.kaggleSlug, options.username);
  const datasets = parseKaggleDatasets(options.kaggleDatasets);
  const scriptText = buildKaggleBootstrapScript(options.siteOrigin, options.sessionToken);

  const payload: Record<string, unknown> = {
    slug: fullSlug,
    newTitle: slug,
    text: scriptText,
    language: "python",
    kernelType: "script",
    isPrivate: true,
    enableGpu: true,
    enableTpu: false,
    enableInternet: true,
    datasetDataSources: datasets,
    competitionDataSources: [],
    kernelDataSources: [],
  };

  try {
    const resp = await fetch(`${KAGGLE_API_BASE}/kernels/push`, {
      method: "POST",
      headers: {
        Authorization: buildKaggleAuthHeader(options.username, options.key),
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const text = await resp.text();
    let data: Record<string, unknown> = {};
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      // non-json response
    }

    if (!resp.ok || data.error) {
      const errMsg =
        (typeof data.error === "string" && data.error) ||
        (typeof data.message === "string" && data.message) ||
        `Kaggle API 返回 HTTP ${resp.status}`;
      return { ok: false, error: errMsg };
    }

    const ref = typeof data.ref === "string" ? data.ref : fullSlug;
    const url =
      typeof data.url === "string" && data.url ? data.url : `https://www.kaggle.com/code/${ref}`;
    const versionNumber = typeof data.versionNumber === "number" ? data.versionNumber : undefined;

    return { ok: true, ref, url, versionNumber };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "调用 Kaggle API 失败",
    };
  }
}

export interface KaggleStatusResult {
  ok: boolean;
  status?: string;
  failureMessage?: string;
  error?: string;
}

export async function fetchKaggleKernelStatus(options: {
  username: string;
  key: string;
  kaggleSlug: string;
}): Promise<KaggleStatusResult> {
  const { owner, slug } = normalizeKaggleSlug(options.kaggleSlug, options.username);
  const url = `${KAGGLE_API_BASE}/kernels/status?userName=${encodeURIComponent(owner)}&kernelSlug=${encodeURIComponent(slug)}`;

  try {
    const resp = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: buildKaggleAuthHeader(options.username, options.key),
        Accept: "application/json",
      },
    });

    const text = await resp.text();
    let data: Record<string, unknown> = {};
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      // non-json
    }

    if (!resp.ok) {
      return {
        ok: false,
        error:
          (typeof data.message === "string" && data.message) ||
          `Kaggle 状态查询 HTTP ${resp.status}`,
      };
    }

    return {
      ok: true,
      status: typeof data.status === "string" ? data.status : "",
      failureMessage: typeof data.failureMessage === "string" ? data.failureMessage : "",
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "查询 Kaggle 状态失败",
    };
  }
}
