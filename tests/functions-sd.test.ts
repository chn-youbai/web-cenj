import type { SdActionResponse, SdStatusResponse } from "@shared/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../functions/_lib/env";
import { clearGDriveCaches } from "../functions/_lib/gdrive";
import {
  buildKaggleBootstrapScript,
  normalizeKaggleSlug,
  parseKaggleDatasets,
} from "../functions/_lib/kaggle";
import { onRequestGet as getSd, onRequestPost as postSd } from "../functions/api/sd";
import {
  onRequestGet as getSdImage,
  onRequestPost as postSdImage,
} from "../functions/api/sd-image";

interface MockConfigRow {
  id: string;
  engine: string;
  model_preset: string;
  model_url: string;
  model_filename: string;
  kaggle_slug: string;
  kaggle_datasets: string;
  use_gdrive: number;
  gdrive_root_folder_id: string;
  enable_tunnel: number;
  idle_timeout_min: number;
  auto_wake: number;
  default_steps: number;
  default_cfg: number;
  default_width: number;
  default_height: number;
  updated_at: number;
}

interface MockWorkerRow {
  id: string;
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

interface MockJobRow {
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
  gdrive_file_id: string;
  gdrive_meta_id: string;
  actual_seed: number | null;
  model_used: string;
  duration_ms: number;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}

function createMockSdEnv(extraEnv: Partial<Env> = {}) {
  const now = Date.now();
  const config: MockConfigRow = {
    id: "main",
    engine: "comfyui",
    model_preset: "sdxl_turbo",
    model_url: "",
    model_filename: "",
    kaggle_slug: "web-cenj-sd-worker",
    kaggle_datasets: "",
    use_gdrive: 1,
    gdrive_root_folder_id: "root_folder_123",
    enable_tunnel: 0,
    idle_timeout_min: 15,
    auto_wake: 1,
    default_steps: 4,
    default_cfg: 1.0,
    default_width: 768,
    default_height: 768,
    updated_at: now,
  };

  const worker: MockWorkerRow = {
    id: "main",
    status: "offline",
    active_engine: "",
    gpu_name: "",
    vram_used_mb: 0,
    vram_total_mb: 0,
    loaded_model: "",
    tunnel_url: "",
    status_message: "",
    current_job_id: "",
    kaggle_status: "",
    stop_requested: 0,
    tunnel_requested: 0,
    session_token_hash: "",
    session_started_at: 0,
    last_heartbeat_at: 0,
    updated_at: now,
  };

  const jobs: MockJobRow[] = [];
  const blobs = new Map<string, Uint8Array>();
  const secrets = new Map<string, string>();

  const db = {
    prepare(sql: string) {
      const s = sql.replace(/\s+/g, " ").trim();
      let args: unknown[] = [];

      const stmt = {
        bind(...params: unknown[]) {
          args = params;
          return stmt;
        },
        async first() {
          if (s.includes("FROM sd_config")) return { ...config };
          if (s.includes("FROM sd_worker")) return { ...worker };
          if (s.includes("FROM sd_jobs WHERE status = 'queued'")) {
            const queued = jobs
              .filter((j) => j.status === "queued")
              .sort((a, b) => a.created_at - b.created_at);
            return queued[0] ? { ...queued[0] } : null;
          }
          if (s.includes("FROM sd_jobs WHERE id = ?")) {
            const id = String(args[0]);
            const found = jobs.find((j) => j.id === id);
            return found ? { ...found } : null;
          }
          if (s.includes("FROM sd_image_blobs WHERE job_id = ? AND chunk_index = ?")) {
            const key = `${String(args[0])}:${Number(args[1])}`;
            const data = blobs.get(key);
            return data ? { data } : null;
          }
          return null;
        },
        async all() {
          if (s.includes("FROM sd_secrets")) {
            return {
              results: Array.from(secrets.entries()).map(([key, value]) => ({ key, value })),
            };
          }
          if (s.includes("FROM sd_jobs ORDER BY created_at DESC")) {
            const limit = Number(args[0]) || 40;
            const sorted = [...jobs].sort((a, b) => b.created_at - a.created_at).slice(0, limit);
            return { results: sorted.map((j) => ({ ...j })) };
          }
          return { results: [] };
        },
        async run() {
          let changes = 1;
          if (s.startsWith("INSERT INTO sd_jobs")) {
            jobs.push({
              id: String(args[0]),
              prompt: String(args[1]),
              negative_prompt: String(args[2]),
              engine: String(args[3]),
              mode: String(args[4]),
              workflow_json: String(args[5]),
              width: Number(args[6]),
              height: Number(args[7]),
              steps: Number(args[8]),
              cfg: Number(args[9]),
              seed: Number(args[10]),
              sampler: String(args[11]),
              nickname: String(args[12]),
              status: "queued",
              progress: 0,
              progress_text: "排队等待 GPU 算力…",
              error_message: "",
              image_mime: "",
              image_size: 0,
              gdrive_file_id: "",
              gdrive_meta_id: "",
              actual_seed: null,
              model_used: "",
              duration_ms: 0,
              created_at: Number(args[13]),
              started_at: null,
              finished_at: null,
            });
          } else if (s.startsWith("UPDATE sd_config SET engine = ?, model_preset = ?")) {
            config.engine = String(args[0]);
            config.model_preset = String(args[1]);
            config.model_url = String(args[2]);
            config.model_filename = String(args[3]);
            config.kaggle_slug = String(args[4]);
            config.kaggle_datasets = String(args[5]);
            config.use_gdrive = Number(args[6]);
            config.gdrive_root_folder_id = String(args[7]);
            config.enable_tunnel = Number(args[8]);
            config.idle_timeout_min = Number(args[9]);
            config.auto_wake = Number(args[10]);
            config.default_steps = Number(args[11]);
            config.default_cfg = Number(args[12]);
            config.default_width = Number(args[13]);
            config.default_height = Number(args[14]);
            config.updated_at = Number(args[15]);
          } else if (s.startsWith("UPDATE sd_config SET engine = ?, enable_tunnel = ?")) {
            config.engine = String(args[0]);
            config.enable_tunnel = Number(args[1]);
            config.updated_at = Number(args[2]);
          } else if (s.startsWith("UPDATE sd_config SET enable_tunnel = ?")) {
            config.enable_tunnel = Number(args[0]);
            config.updated_at = Number(args[1]);
          } else if (s.startsWith("UPDATE sd_worker SET status = 'waking'")) {
            worker.status = "waking";
            worker.active_engine = String(args[0]);
            worker.tunnel_url = "";
            worker.status_message = String(args[1]);
            worker.current_job_id = "";
            worker.kaggle_status = "queued";
            worker.stop_requested = 0;
            worker.tunnel_requested = Number(args[2]);
            worker.session_token_hash = String(args[3]);
            worker.session_started_at = Number(args[4]);
            worker.updated_at = Number(args[5]);
          } else if (s.startsWith("UPDATE sd_worker SET status = ?, active_engine = ?")) {
            worker.status = String(args[0]);
            worker.active_engine = String(args[1]);
            worker.gpu_name = String(args[2]);
            worker.vram_used_mb = Number(args[3]);
            worker.vram_total_mb = Number(args[4]);
            worker.loaded_model = String(args[5]);
            worker.tunnel_url = String(args[6]);
            worker.status_message = String(args[7]);
            worker.current_job_id = String(args[8]);
            worker.kaggle_status = worker.status === "offline" ? "complete" : "running";
            if (worker.status === "offline") worker.stop_requested = 0;
            worker.last_heartbeat_at = Number(args[11]);
            worker.updated_at = Number(args[12]);
          } else if (s.startsWith("UPDATE sd_worker SET status = 'busy'")) {
            worker.status = "busy";
            worker.current_job_id = String(args[0]);
            worker.last_heartbeat_at = Number(args[1]);
            worker.updated_at = Number(args[2]);
          } else if (s.startsWith("UPDATE sd_worker SET status = 'ready'")) {
            worker.status = "ready";
            worker.current_job_id = "";
            worker.last_heartbeat_at = Number(args[0]);
            worker.updated_at = Number(args[1]);
          } else if (s.startsWith("UPDATE sd_worker SET stop_requested = 1")) {
            worker.stop_requested = 1;
            worker.status_message = "已下发休眠指令，等待 Kaggle 算力安全退出…";
            worker.updated_at = Number(args[0]);
          } else if (s.startsWith("UPDATE sd_worker SET tunnel_requested = ?")) {
            worker.tunnel_requested = Number(args[0]);
            worker.updated_at = Number(args[1]);
          } else if (s.startsWith("UPDATE sd_jobs SET status = 'running'")) {
            const job = jobs.find((j) => j.id === String(args[1]) && j.status === "queued");
            if (job) {
              job.status = "running";
              job.progress = 5;
              job.started_at = Number(args[0]);
            } else {
              changes = 0;
            }
          } else if (s.startsWith("UPDATE sd_jobs SET status = 'done'")) {
            const job = jobs.find((j) => j.id === String(args[10]));
            if (job) {
              job.status = "done";
              job.progress = 100;
              job.progress_text = "生成完成";
              job.image_mime = String(args[0]);
              job.image_size = Number(args[1]);
              job.gdrive_file_id = String(args[2]);
              job.gdrive_meta_id = String(args[3]);
              job.width = Number(args[4]);
              job.height = Number(args[5]);
              job.actual_seed = args[6] === null ? null : Number(args[6]);
              job.model_used = String(args[7]);
              job.duration_ms = Number(args[8]);
              job.finished_at = Number(args[9]);
            }
          } else if (s.startsWith("UPDATE sd_jobs SET status = 'cancelled'")) {
            const job = jobs.find((j) => j.id === String(args[1]));
            if (job && (job.status === "queued" || s.includes("'running'"))) {
              job.status = "cancelled";
              job.finished_at = Number(args[0]);
            } else {
              changes = 0;
            }
          } else if (s.startsWith("DELETE FROM sd_image_blobs WHERE job_id = ?")) {
            const prefix = `${String(args[0])}:`;
            for (const key of Array.from(blobs.keys())) {
              if (key.startsWith(prefix)) blobs.delete(key);
            }
          } else if (s.startsWith("INSERT INTO sd_image_blobs")) {
            blobs.set(`${String(args[0])}:${Number(args[1])}`, args[2] as Uint8Array);
          } else if (s.startsWith("INSERT INTO sd_secrets")) {
            secrets.set(String(args[0]), String(args[1]));
          } else if (s.startsWith("DELETE FROM sd_secrets")) {
            secrets.delete(String(args[0]));
          } else if (s.startsWith("DELETE FROM sd_jobs WHERE id = ?")) {
            const idx = jobs.findIndex((j) => j.id === String(args[0]));
            if (idx >= 0) jobs.splice(idx, 1);
          }
          return { success: true, meta: { changes } };
        },
      };
      return stmt as unknown as D1PreparedStatement;
    },
  } as unknown as D1Database;

  const env: Env = {
    DB: db,
    ADMIN_PASSWORD: "secret-admin-pass",
    SD_WORKER_SECRET: "static-worker-secret",
    KAGGLE_USERNAME: "youbai443",
    KAGGLE_KEY: "fake-kaggle-api-key",
    ...extraEnv,
  };

  return { env, config, worker, jobs, blobs };
}

function makeCtx<T>(request: Request, env: Env) {
  return {
    request,
    env,
    waitUntil: () => {},
  } as unknown as T;
}

describe("Kaggle helpers", () => {
  it("normalizes slugs and dataset lists cleanly", () => {
    expect(normalizeKaggleSlug("my-sd-worker", "YouBai443")).toEqual({
      owner: "youbai443",
      slug: "my-sd-worker",
      fullSlug: "youbai443/my-sd-worker",
    });
    expect(normalizeKaggleSlug("Alice/Custom_Worker!", "youbai443").fullSlug).toBe(
      "alice/custom-worker",
    );
    expect(parseKaggleDatasets("a/ds1, b/ds2; invalid, a/ds1")).toEqual(["a/ds1", "b/ds2"]);

    const script = buildKaggleBootstrapScript("https://web-cenj.pages.dev/", "sdw_test123");
    expect(script).toContain("https://web-cenj.pages.dev");
    expect(script).toContain("/kaggle/worker.py");
    expect(script).toContain("sdw_test123");
  });
});

describe("Cloudflare Pages Functions: /api/sd & /api/sd-image", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("allows open guest job submission and blocks unauthenticated config updates", async () => {
    const { env } = createMockSdEnv({ KAGGLE_USERNAME: "", KAGGLE_KEY: "" });

    // 1. 访客免密提交生图任务成功
    const createResp = await postSd(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "create_job",
            prompt: "warm parchment Kyoto street at dusk",
            width: 768,
            height: 768,
            steps: 4,
            cfg: 1.0,
            nickname: "旅人",
          }),
        }),
        env,
      ),
    );
    expect(createResp.status).toBe(200);
    const created = (await createResp.json()) as SdActionResponse;
    expect(created.status).toBe("ok");
    expect(created.job?.status).toBe("queued");
    expect(created.job?.nickname).toBe("旅人");

    // 2. 访客尝试修改引擎配置被 401 拦截
    const deniedResp = await postSd(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "update_config", engine: "forge" }),
        }),
        env,
      ),
    );
    expect(deniedResp.status).toBe(401);

    // 3. 管理员携带 ADMIN_PASSWORD 成功切换至 SD Forge 并开启混合 Tunnel
    const adminResp = await postSd(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Admin-Password": "secret-admin-pass",
          },
          body: JSON.stringify({
            action: "update_config",
            engine: "forge",
            model_preset: "sdxl_lightning",
            enable_tunnel: true,
            idle_timeout_min: 20,
          }),
        }),
        env,
      ),
    );
    expect(adminResp.status).toBe(200);
    const adminBody = (await adminResp.json()) as SdActionResponse;
    expect(adminBody.config?.engine).toBe("forge");
    expect(adminBody.config?.enable_tunnel).toBe(true);
    expect(adminBody.config?.idle_timeout_min).toBe(20);
  });

  it("hides native Tunnel URL from guests while exposing it to admin, and completes worker image roundtrip", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ref: "youbai443/web-cenj-sd-worker",
          url: "https://www.kaggle.com/code/youbai443/web-cenj-sd-worker",
          versionNumber: 3,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { env } = createMockSdEnv();

    // 1. 访客提交任务触发自动唤醒 Kaggle GPU
    const submitResp = await postSd(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "create_job",
            prompt: "alpine lake sunrise",
          }),
        }),
        env,
      ),
    );
    const submitData = (await submitResp.json()) as SdActionResponse;
    expect(submitData.auto_woke).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const jobId = submitData.job?.id ?? "";
    expect(jobId).toBeTruthy();

    // 2. Worker 上报心跳（含 Tunnel URL）
    const hbResp = await postSd(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-SD-Worker-Token": "static-worker-secret",
          },
          body: JSON.stringify({
            action: "worker_heartbeat",
            status: "ready",
            active_engine: "comfyui",
            gpu_name: "Tesla T4 ×2",
            vram_used_mb: 5120,
            vram_total_mb: 15360,
            loaded_model: "sd_xl_turbo_1.0_fp16.safetensors",
            tunnel_url: "https://demo-abc.trycloudflare.com",
            status_message: "待命中",
          }),
        }),
        env,
      ),
    );
    expect(hbResp.status).toBe(200);

    // 3. 访客 GET /api/sd 不应看到 tunnel_url，管理员应看到 tunnel_url
    const guestGet = (await (
      await getSd(makeCtx(new Request("https://web-cenj.pages.dev/api/sd"), env))
    ).json()) as SdStatusResponse;
    expect(guestGet.worker.status).toBe("ready");
    expect(guestGet.worker.tunnel_available).toBe(true);
    expect(guestGet.worker.tunnel_url).toBeUndefined();

    const adminGet = (await (
      await getSd(
        makeCtx(
          new Request("https://web-cenj.pages.dev/api/sd", {
            headers: { "X-Admin-Password": "secret-admin-pass" },
          }),
          env,
        ),
      )
    ).json()) as SdStatusResponse;
    expect(adminGet.is_admin).toBe(true);
    expect(adminGet.worker.tunnel_url).toBe("https://demo-abc.trycloudflare.com");

    // 4. Worker 认领任务并上传成图二进制到 /api/sd-image
    const claimResp = await postSd(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-SD-Worker-Token": "static-worker-secret",
          },
          body: JSON.stringify({ action: "worker_claim" }),
        }),
        env,
      ),
    );
    const claimData = (await claimResp.json()) as { job: { id: string } | null };
    expect(claimData.job?.id).toBe(jobId);

    const pngHeader = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const uploadResp = await postSdImage(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd-image", {
          method: "POST",
          headers: {
            "Content-Type": "image/png",
            "X-SD-Worker-Token": "static-worker-secret",
            "X-SD-Job-Id": jobId,
            "X-SD-Seed": "424242",
            "X-SD-Model": "sd_xl_turbo_1.0_fp16.safetensors",
            "X-SD-Duration-Ms": "2150",
          },
          body: pngHeader,
        }),
        env,
      ),
    );
    expect(uploadResp.status).toBe(200);

    // 5. 公开流式读取成图
    const imgResp = await getSdImage(
      makeCtx(new Request(`https://web-cenj.pages.dev/api/sd-image?id=${jobId}`), env),
    );
    expect(imgResp.status).toBe(200);
    expect(imgResp.headers.get("Content-Type")).toBe("image/png");
    const received = new Uint8Array(await imgResp.arrayBuffer());
    expect(Array.from(received)).toEqual(Array.from(pngHeader));
  });

  it("stores and streams AI Studio outputs via Google Drive when GDRIVE_* secrets are configured", async () => {
    clearGDriveCaches();
    const fakePng = new Uint8Array([137, 80, 78, 71, 9, 8, 7, 6]);
    let uploadCalls = 0;

    const fetchMock = vi.fn().mockImplementation(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "ya29.mock-token", expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("www.googleapis.com/drive/v3/files?q=")) {
        return new Response(JSON.stringify({ files: [{ id: "folder_mock_id", name: "mock" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("www.googleapis.com/upload/drive/v3/files?uploadType=multipart")) {
        uploadCalls += 1;
        return new Response(
          JSON.stringify({
            id: uploadCalls === 1 ? "gd_img_001" : "gd_meta_001",
            name: uploadCalls === 1 ? "job.png" : "job.json",
            size: String(fakePng.byteLength),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("www.googleapis.com/drive/v3/files/gd_img_001?alt=media")) {
        return new Response(fakePng, {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { env, blobs } = createMockSdEnv({
      KAGGLE_USERNAME: "",
      KAGGLE_KEY: "",
      GDRIVE_CLIENT_ID: "mock-client-id",
      GDRIVE_CLIENT_SECRET: "mock-client-secret",
      GDRIVE_REFRESH_TOKEN: "mock-refresh-token",
    });

    // 1. Worker 换取短期 Google Drive Access Token
    const tokResp = await postSd(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-SD-Worker-Token": "static-worker-secret",
          },
          body: JSON.stringify({ action: "worker_gdrive_token" }),
        }),
        env,
      ),
    );
    expect(tokResp.status).toBe(200);
    const tokData = (await tokResp.json()) as { enabled: boolean; access_token?: string };
    expect(tokData.enabled).toBe(true);
    expect(tokData.access_token).toBe("ya29.mock-token");

    // 2. 创建任务并上传成图 -> 应走 Google Drive 且不占用 D1 sd_image_blobs
    const createResp = await postSd(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "create_job", prompt: "drive test" }),
        }),
        env,
      ),
    );
    const jobId = ((await createResp.json()) as SdActionResponse).job?.id ?? "";
    expect(jobId).toBeTruthy();

    const uploadResp = await postSdImage(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd-image", {
          method: "POST",
          headers: {
            "Content-Type": "image/png",
            "X-SD-Worker-Token": "static-worker-secret",
            "X-SD-Job-Id": jobId,
          },
          body: fakePng,
        }),
        env,
      ),
    );
    expect(uploadResp.status).toBe(200);
    const uploadJson = (await uploadResp.json()) as { storage: string; gdrive_file_id: string };
    expect(uploadJson.storage).toBe("gdrive");
    expect(uploadJson.gdrive_file_id).toBe("gd_img_001");
    expect(blobs.size).toBe(0);

    // 3. 浏览器读取成图 -> 从 Google Drive 零拷贝流式返回
    const getResp = await getSdImage(
      makeCtx(new Request(`https://web-cenj.pages.dev/api/sd-image?id=${jobId}`), env),
    );
    expect(getResp.status).toBe(200);
    expect(getResp.headers.get("X-SD-Storage")).toBe("gdrive");
    expect(Array.from(new Uint8Array(await getResp.arrayBuffer()))).toEqual(Array.from(fakePng));
  });

  it("saves Kaggle and Apps Script Bridge secrets in D1 via admin config and mints Drive tokens via bridge", async () => {
    clearGDriveCaches();
    const fetchMock = vi.fn().mockImplementation(async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith("https://script.google.com/macros/s/demo-bridge/exec")) {
        expect(url).toContain("secret=gd_secret_test");
        return new Response(
          JSON.stringify({ ok: true, access_token: "ya29.bridge-token", expires_in: 3300 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("www.googleapis.com/drive/v3/files?q=")) {
        return new Response(JSON.stringify({ files: [{ id: "folder_bridge_id", name: "mock" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { env } = createMockSdEnv({
      KAGGLE_USERNAME: "",
      KAGGLE_KEY: "",
    });

    // 1. 管理员通过网页配置台保存 Apps Script 桥与 Kaggle 凭据至 D1
    const saveResp = await postSd(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Admin-Password": "secret-admin-pass",
          },
          body: JSON.stringify({
            action: "update_config",
            kaggle_username: "youbai443",
            kaggle_key: "d1-saved-kaggle-key",
            gdrive_bridge_url: "https://script.google.com/macros/s/demo-bridge/exec",
            gdrive_bridge_secret: "gd_secret_test",
          }),
        }),
        env,
      ),
    );
    expect(saveResp.status).toBe(200);

    // 2. GET /api/sd 返回 bridge 模式，且绝不泄露 secret 明文
    const statusData = (await (
      await getSd(
        makeCtx(
          new Request("https://web-cenj.pages.dev/api/sd", {
            headers: { "X-Admin-Password": "secret-admin-pass" },
          }),
          env,
        ),
      )
    ).json()) as SdStatusResponse;
    expect(statusData.kaggle_configured).toBe(true);
    expect(statusData.kaggle_username_hint).toBe("youbai443");
    expect(statusData.gdrive_configured).toBe(true);
    expect(statusData.gdrive_mode).toBe("bridge");
    expect(JSON.stringify(statusData)).not.toContain("gd_secret_test");
    expect(JSON.stringify(statusData)).not.toContain("d1-saved-kaggle-key");

    // 3. Worker 通过桥接换取短期 Drive Access Token
    const tokResp = await postSd(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-SD-Worker-Token": "static-worker-secret",
          },
          body: JSON.stringify({ action: "worker_gdrive_token" }),
        }),
        env,
      ),
    );
    const tokData = (await tokResp.json()) as { enabled: boolean; access_token?: string };
    expect(tokData.enabled).toBe(true);
    expect(tokData.access_token).toBe("ya29.bridge-token");
  });
});
