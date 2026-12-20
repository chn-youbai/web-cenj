/**
 * 通用云 GPU（NexGPU 等）AI 画室基础工具：模型预设、令牌鉴权、连接器启动命令与模型清单解析
 */
import type { SdConfig, SdModelPreset, SdModelPresetId, SdRemoteModels } from "../../shared/types";
import { safeEqual } from "./auth";
import { type Env, getEnvString } from "./env";

export const DEFAULT_CONSOLE_URL = "https://console.nexgpu.net/";

export const SD_MODEL_PRESETS: readonly SdModelPreset[] = [
  {
    id: "sdxl_turbo",
    name: "SDXL Turbo 1.0 (FP16)",
    subtitle: "官方 1–4 步极速模型 · 适合快速出图与构图",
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
    name: "自定义模型（远端已有 / Google Drive / 直链）",
    subtitle: "选用远端探测到的底模、Google Drive 缓存或任意公开 .safetensors 直链",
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

export function isSafeModelFilename(name: string): boolean {
  const trimmed = name.trim();
  return (
    Boolean(trimmed) &&
    trimmed.length <= 160 &&
    !trimmed.includes("..") &&
    /^[^/\\<>:\r\n]+\.(?:safetensors|ckpt)$/i.test(trimmed)
  );
}

export function parseModelLines(raw: unknown, maxItems = 24): string[] {
  if (typeof raw !== "string") return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,]+/)) {
    const name = part.trim();
    if (!isSafeModelFilename(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function sanitizeRemoteModels(raw: unknown): SdRemoteModels {
  const empty: SdRemoteModels = { checkpoints: [], loras: [], controlnet: [] };
  if (!raw || typeof raw !== "object") return empty;
  const src = raw as Record<string, unknown>;
  const pick = (key: keyof SdRemoteModels, allowSubdir: boolean): string[] => {
    const list = src[key];
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of list) {
      if (typeof item !== "string") continue;
      const clean = item.trim();
      if (!clean || clean.length > 180 || clean.includes("..")) continue;
      const ok = allowSubdir
        ? /^(?:[a-zA-Z0-9._-]+\/)*[^/\\<>:\r\n]+$/.test(clean)
        : /^[^/\\<>:\r\n]+$/.test(clean);
      if (!ok || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
      if (out.length >= 64) break;
    }
    return out;
  };
  return {
    checkpoints: pick("checkpoints", false),
    loras: pick("loras", true),
    controlnet: pick("controlnet", true),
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

/**
 * 生成在 NexGPU / 任意云 GPU 终端一键运行的通用连接器启动命令
 */
export function buildAgentLaunchCommand(siteOrigin: string, sessionToken: string): string {
  const cleanOrigin = siteOrigin.replace(/\/+$/, "");
  const cleanToken = sessionToken.trim();
  return `curl -fsSL "${cleanOrigin}/studio/agent.py" -o /tmp/cenj_agent.py && WEB_CENJ_SITE_URL="${cleanOrigin}" WEB_CENJ_WORKER_TOKEN="${cleanToken}" python3 /tmp/cenj_agent.py`;
}

export function sanitizeConsoleUrl(raw: unknown): string {
  if (typeof raw !== "string") return DEFAULT_CONSOLE_URL;
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return DEFAULT_CONSOLE_URL;
    }
    return parsed.href;
  } catch {
    return DEFAULT_CONSOLE_URL;
  }
}
