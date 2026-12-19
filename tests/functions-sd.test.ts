import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { SdActionResponse, SdStatusResponse } from "@shared/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../functions/_lib/env";
import { clearGDriveCaches, getGDriveAccessToken } from "../functions/_lib/gdrive";
import {
  buildKaggleBootstrapScript,
  normalizeKaggleSlug,
  parseKaggleDatasets,
} from "../functions/_lib/kaggle";
// @vitest-environment node
import { onRequestDelete as deleteMedia } from "../functions/api/media";
import { onRequestGet as getMedia } from "../functions/api/media-file";
import { onRequestGet as getSd, onRequestPost as postSd } from "../functions/api/sd";
import { onRequestHead as headSdImage, retryDrive } from "../functions/api/sd-image";
import {
  onRequestGet as getSdImage,
  onRequestPost as postSdImage,
} from "../functions/api/sd-image";

function createMockSdEnv(extraEnv: Partial<Env> = {}) {
  const sqlite = new DatabaseSync(":memory:");
  const db = {
    prepare(sql: string) {
      const stmt = sqlite.prepare(sql);
      let values: SQLInputValue[] = [];
      return {
        bind(...params: SQLInputValue[]) {
          values = params;
          return this;
        },
        async first() {
          return stmt.get(...values) ?? null;
        },
        async run() {
          return { meta: stmt.run(...values) };
        },
        async all() {
          return { results: stmt.all(...values) };
        },
      };
    },
    async batch(stmts: D1PreparedStatement[]) {
      sqlite.exec("BEGIN");
      try {
        const results = await Promise.all(stmts.map((stmt) => stmt.run()));
        sqlite.exec("COMMIT");
        return results;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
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

  return { env, sqlite };
}

function makeCtx<T>(request: Request, env: Env) {
  return {
    request,
    env,
    waitUntil: () => {},
  } as unknown as T;
}

const worker = { "X-SD-Worker-Token": "static-worker-secret" };
const admin = { "X-Admin-Password": "secret-admin-pass" };
const url = "https://web-cenj.pages.dev/api/sd";
async function send(env: Env, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  const resp = await postSd(
    makeCtx(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
      env,
    ),
  );
  return (await resp.json()) as {
    status: string;
    message: string;
    job: { id: string; lease: string; slot: number; visibility: string };
  };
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

    expect((await send(env, { action: "update_config", engine: "forge" }, admin)).status).toBe(
      "error",
    );
    await send(env, { action: "cancel_job", job_id: created.job?.id }, admin);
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
            max_gpus: 2,
            split_engines: true,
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
    expect(adminBody.config?.split_engines).toBe(true);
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

    const token = JSON.parse(fetchMock.mock.calls[0]?.[1].body).text.match(
      /SESSION_TOKEN = "([^"]+)"/,
    )[1];
    await send(env, { action: "toggle_tunnel", enable_tunnel: true }, admin);
    // 2. Worker 上报心跳（含 Tunnel URL）
    const hbResp = await postSd(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-SD-Worker-Token": token,
          },
          body: JSON.stringify({
            action: "worker_heartbeat",
            status: "ready",
            active_engine: "comfyui",
            gpu_name: "Tesla T4 ×2",
            vram_used_mb: 5120,
            vram_total_mb: 15360,
            loaded_model: "sd_xl_turbo_1.0_fp16.safetensors",
            gpu_count: 2,
            secondary_url: `https://cenj-forge.cenjing.workers.dev/_studio#${"a".repeat(64)}`,
            tunnel_url: "https://demo-abc.trycloudflare.com",
            status_message: "待命中",
          }),
        }),
        env,
      ),
    );
    expect(hbResp.status).toBe(200);
    const relay = { action: "worker_relay", engine: "comfyui" };
    expect((await send(env, relay)).status).toBe("error");
    expect((await send(env, relay, { "X-SD-Worker-Token": token })).status).toBe("ok");
    expect(
      (await send(env, { ...relay, engine: "forge" }, { "X-SD-Worker-Token": token })).status,
    ).toBe("error");

    // 3. 访客 GET /api/sd 不应看到 tunnel_url，管理员应看到 tunnel_url
    const guestGet = (await (
      await getSd(makeCtx(new Request("https://web-cenj.pages.dev/api/sd"), env))
    ).json()) as SdStatusResponse;
    expect(guestGet.worker.status).toBe("ready");
    expect(guestGet.worker.tunnel_available).toBe(true);
    expect(guestGet.worker.tunnel_url).toBeUndefined();
    expect(guestGet.worker.secondary_url).toBeUndefined();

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
    expect(adminGet.worker.secondary_url).toContain("cenj-forge.cenjing.workers.dev");
    expect(adminGet.worker.tunnel_url).toBe("https://demo-abc.trycloudflare.com");

    // 4. Worker 认领任务并上传成图二进制到 /api/sd-image
    const claimResp = await postSd(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-SD-Worker-Token": token,
          },
          body: JSON.stringify({ action: "worker_claim" }),
        }),
        env,
      ),
    );
    const claimData = (await claimResp.json()) as { job: { id: string; lease: string } | null };
    expect(claimData.job?.id).toBe(jobId);

    const pngHeader = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const uploadResp = await postSdImage(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd-image", {
          method: "POST",
          headers: {
            "Content-Type": "image/png",
            "X-SD-Worker-Token": token,
            "X-SD-Job-Id": jobId,
            "X-SD-Lease": claimData.job?.lease || "",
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

  it("keeps native backups worker-only and in the dedicated Drive folder", async () => {
    clearGDriveCaches();
    const { env } = createMockSdEnv({
      GDRIVE_CLIENT_ID: "mock",
      GDRIVE_CLIENT_SECRET: "mock",
      GDRIVE_REFRESH_TOKEN: "mock",
    });
    const api = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const path = decodeURIComponent(String(input));
      if (path.includes("oauth2.googleapis.com"))
        return Response.json({ access_token: "mock", expires_in: 3600 });
      if (path.includes("name = 'native'"))
        return Response.json({ files: [{ id: "native-folder" }] });
      if (path.includes("'native-folder' in parents"))
        return Response.json({
          files: path.includes("forge-settings.json") ? [{ id: "prefs", size: "32" }] : [],
        });
      if (path.includes("/files/prefs?alt=media"))
        return Response.json({ "config.json": { theme: "dark" } });
      if (path.includes("/files/prefs?uploadType=media") && init?.method === "PATCH")
        return Response.json({ id: "prefs" });
      if (path.includes("uploadType=multipart")) return Response.json({ id: "output" });
      throw new Error("unexpected drive request");
    });
    vi.stubGlobal("fetch", api);
    const base = { action: "worker_native", operation: "load", engine: "forge" };
    expect((await send(env, base)).status).toBe("error");
    expect(
      (await send(env, { ...base, operation: "image", name: "../unsafe", data: "AA==" }, worker))
        .status,
    ).toBe("error");
    expect(api).not.toHaveBeenCalled();
    expect(await send(env, base, worker)).toEqual({
      status: "ok",
      settings: { "config.json": { theme: "dark" } },
    });
    expect(
      (
        await send(
          env,
          { ...base, operation: "save", settings: { "config.json": { theme: "light" } } },
          worker,
        )
      ).status,
    ).toBe("ok");
    expect(
      (
        await send(
          env,
          { ...base, operation: "image", name: `${"b".repeat(64)}.png`, data: "iVBORw0KGgo=" },
          worker,
        )
      ).status,
    ).toBe("ok");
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

    const { env, sqlite } = createMockSdEnv({
      KAGGLE_USERNAME: "",
      KAGGLE_KEY: "",
      GDRIVE_CLIENT_ID: "mock-client-id",
      GDRIVE_CLIENT_SECRET: "mock-client-secret",
      GDRIVE_REFRESH_TOKEN: "mock-refresh-token",
    });

    // 1. Worker 请求模型列表，不返回令牌
    const tokResp = await postSd(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-SD-Worker-Token": "static-worker-secret",
          },
          body: JSON.stringify({ action: "worker_models" }),
        }),
        env,
      ),
    );
    expect(tokResp.status).toBe(200);
    const tokData = (await tokResp.json()) as { enabled: boolean; access_token?: string };
    expect(tokData.enabled).toBe(true);
    expect(tokData.access_token).toBeUndefined();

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
    await send(env, { action: "worker_heartbeat", status: "ready" }, worker);
    const claimed = await send(env, { action: "worker_claim" }, worker);

    const uploadResp = await postSdImage(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd-image", {
          method: "POST",
          headers: {
            "Content-Type": "image/png",
            "X-SD-Worker-Token": "static-worker-secret",
            "X-SD-Job-Id": jobId,
            "X-SD-Lease": claimed.job.lease,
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
    expect(sqlite.prepare("SELECT * FROM sd_image_blobs").all()).toHaveLength(0);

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
        expect(url).not.toContain("secret=");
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

    // 3. 桥接令牌保留在服务端
    const tokResp = await postSd(
      makeCtx(
        new Request("https://web-cenj.pages.dev/api/sd", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-SD-Worker-Token": "static-worker-secret",
          },
          body: JSON.stringify({ action: "worker_models" }),
        }),
        env,
      ),
    );
    const tokData = (await tokResp.json()) as { enabled: boolean; access_token?: string };
    expect(tokData.enabled).toBe(true);
    expect(tokData.access_token).toBeUndefined();
  });
});

describe("Studio queue and access", () => {
  const local = () => createMockSdEnv({ KAGGLE_KEY: "" });
  const owner = { "X-SD-Owner": crypto.randomUUID() };
  const create = { action: "create_job", prompt: "湖面" };
  const heartbeat = {
    action: "worker_heartbeat",
    status: "ready",
    active_engine: "comfyui",
    gpu_count: 2,
  };
  const claim = { action: "worker_claim" };
  const status = async (env: Env, headers: Record<string, string> = {}) =>
    (await (await getSd(makeCtx(new Request(url, { headers }), env))).json()) as SdStatusResponse;
  const upload = (env: Env, job: { id: string; lease: string }) =>
    postSdImage(
      makeCtx(
        new Request(`${url}-image`, {
          method: "POST",
          headers: { ...worker, "X-SD-Job-Id": job.id, "X-SD-Lease": job.lease },
          body: new Uint8Array([1, 2, 3]),
        }),
        env,
      ),
    );
  afterEach(() => {
    vi.unstubAllGlobals();
    clearGDriveCaches();
  });
  it("deduplicates concurrent wakeups and lists more than one job", async () => {
    const { env } = createMockSdEnv();
    const push = vi.fn(async () => new Response(JSON.stringify({ ref: "demo/test" })));
    vi.stubGlobal("fetch", push);
    await Promise.all([send(env, create), send(env, create)]);
    expect(push).toHaveBeenCalledTimes(1);
    expect((await status(env)).jobs).toHaveLength(2);
  });
  it("isolates slots, refuses late results and protects other users' jobs", async () => {
    const { env } = local();
    await send(env, heartbeat, worker);
    await Promise.all([send(env, create, owner), send(env, create, owner)]);
    const results = await Promise.all(
      [0, 0, 1].map((slot) => send(env, { ...claim, slot }, worker)),
    );
    const jobs = results.map((r) => r.job).filter(Boolean);
    expect(jobs).toHaveLength(2);
    expect(new Set(jobs.map((j) => j.id)).size).toBe(2);
    expect(jobs.map((j) => j.slot).sort()).toEqual([0, 1]);
    const cancel = { action: "cancel_job", job_id: jobs[0]?.id };
    expect((await send(env, cancel)).status).toBe("error");
    expect((await send(env, cancel, owner)).status).toBe("ok");
    expect((await upload(env, jobs[0]!)).ok).toBe(false);
    expect((await upload(env, jobs[1]!)).ok).toBe(true);
    expect((await status(env)).jobs.map((j) => j.status).sort()).toEqual(["cancelled", "done"]);
  });
  it("reclaims a stale job only once and rejects the previous lease", async () => {
    const { env, sqlite } = local();
    await send(env, heartbeat, worker);
    await send(env, create);
    const first = (await send(env, claim, worker)).job;
    sqlite.exec("UPDATE sd_worker SET last_heartbeat_at=1");
    expect((await status(env)).jobs[0]?.status).toBe("queued");
    await send(env, heartbeat, worker);
    const second = (await send(env, claim, worker)).job;
    expect(first.lease).not.toBe(second.lease);
    expect((await upload(env, first)).ok).toBe(false);
    sqlite.exec("UPDATE sd_jobs SET last_progress=1");
    expect((await status(env)).jobs[0]?.status).toBe("failed");
  });
  it("requires an admin session for private lists, downloads and HEAD even for the creator", async () => {
    const { env } = local();
    await send(env, heartbeat, worker);
    expect((await send(env, { ...create, visibility: "private" }, owner)).job).toBeUndefined();
    const job = (await send(env, claim, worker)).job;
    expect((await upload(env, job)).ok).toBe(true);
    expect((await status(env, owner)).jobs).toHaveLength(0);
    const login = await postSd(
      makeCtx(
        new Request(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "login", password: env.ADMIN_PASSWORD }),
        }),
        env,
      ),
    );
    const session = { Cookie: login.headers.get("Set-Cookie")?.split(";")[0] || "" };
    expect((await status(env, session)).jobs[0]?.visibility).toBe("private");
    const read = (headers: Record<string, string>, fn = getSdImage) =>
      fn(makeCtx(new Request(`${url}-image?download=1&id=${job.id}`, { headers }), env));
    expect((await read(owner)).status).toBe(404);
    expect((await read(owner, headSdImage)).status).toBe(404);
    expect((await read(session)).headers.get("Cache-Control")).toContain("no-store");
    expect((await send(env, { action: "save_to_gallery", job_id: job.id }, admin)).status).toBe(
      "error",
    );
    await send(env, { action: "logout" }, session);
    expect((await read(session)).status).toBe(404);
  });
  it("shares gallery storage and preserves a referenced image after studio removal", async () => {
    const { env, sqlite } = local();
    await send(env, heartbeat, worker);
    await send(env, create, owner);
    const job = (await send(env, claim, worker)).job;
    await upload(env, job);
    const save = { action: "save_to_gallery", job_id: job.id };
    expect((await send(env, save, admin)).status).toBe("ok");
    await send(env, save, admin);
    expect(sqlite.prepare("SELECT * FROM media_items").all()).toHaveLength(1);
    expect(sqlite.prepare("SELECT * FROM media_blobs").all()).toHaveLength(0);
    expect((await send(env, { action: "delete_job", job_id: job.id }, owner)).status).toBe("ok");
    expect((await status(env)).jobs).toHaveLength(0);
    const image = await getMedia(
      makeCtx(new Request(`https://example.org/api/media-file?id=med_${job.id}`), env),
    );
    expect(image.status).toBe(200);
    expect((await image.arrayBuffer()).byteLength).toBe(3);
    const deleted = await deleteMedia(
      makeCtx(
        new Request(`https://example.org/api/media?id=med_${job.id}`, {
          method: "DELETE",
          headers: admin,
        }),
        env,
      ),
    );
    expect(deleted.status).toBe(200);
    expect(sqlite.prepare("SELECT * FROM sd_image_blobs").all()).toHaveLength(0);
  });
  it("enforces queue limits, pause, workflow permissions and single GPU fallback", async () => {
    const { env } = local();
    await send(
      env,
      { action: "update_config", user_limit: 1, paused: true, engine: "forge" },
      admin,
    );
    expect((await send(env, create)).status).toBe("error");
    await send(env, { action: "update_config", paused: false }, admin);
    const workflow = { ...create, mode: "workflow", workflow_json: "{}" };
    expect((await send(env, workflow, admin)).status).toBe("error");
    await send(env, { action: "update_config", engine: "comfyui" }, admin);
    expect((await send(env, workflow)).status).toBe("error");
    await send(env, { ...heartbeat, gpu_count: 1 }, worker);
    expect((await send(env, create, owner)).status).toBe("ok");
    expect((await send(env, create, owner)).status).toBe("error");
    expect((await send(env, { ...claim, slot: 1 }, worker)).job).toBeNull();
  });
  it("keeps a rendered image when Drive fails and migrates it when Drive recovers", async () => {
    const { env, sqlite } = createMockSdEnv({
      KAGGLE_KEY: "",
      GDRIVE_CLIENT_ID: "client",
      GDRIVE_CLIENT_SECRET: "example",
      GDRIVE_REFRESH_TOKEN: "refresh",
    });
    await send(env, heartbeat, worker);
    await send(env, create);
    const job = (await send(env, claim, worker)).job;
    const failing = vi.fn(async () => new Response("{}", { status: 503 }));
    vi.stubGlobal("fetch", failing);
    expect((await upload(env, job)).ok).toBe(true);
    expect(failing).toHaveBeenCalledTimes(2);
    expect((await status(env)).jobs[0]?.storage_backend).toBe("d1");
    sqlite.exec("UPDATE sd_jobs SET retry_drive=1");
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            access_token: "token",
            files: [{ id: "folder", name: "mock" }],
            id: "file",
          }),
        ),
    );
    await retryDrive(env.DB!, env, "root", {});
    expect((await status(env)).jobs[0]?.storage_backend).toBe("gdrive");
    expect(sqlite.prepare("SELECT * FROM sd_image_blobs").all()).toHaveLength(0);
  });
  it("falls back to GET when a legacy Apps Script bridge only implements doGet", async () => {
    clearGDriveCaches();
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const target = String(input);
      if (init?.method === "POST") {
        return new Response("<html>Script function not found: doPost</html>", { status: 405 });
      }
      expect(target).toContain("secret=legacy_secret_123");
      return new Response(
        JSON.stringify({ ok: true, access_token: "ya29.legacy-get-token", expires_in: 3300 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const res = await getGDriveAccessToken({
      mode: "bridge",
      bridgeUrl: "https://script.google.com/macros/s/legacy-bridge/exec",
      bridgeSecret: "legacy_secret_123",
      rootFolderId: "root",
    });
    expect(res.accessToken).toBe("ya29.legacy-get-token");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("validates img2img and ControlNet jobs and strips base64 from list responses", async () => {
    const { env } = local();
    const tinyJpeg = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/";

    // Reject img2img without init image
    const missingImg = await send(env, {
      action: "create_job",
      mode: "img2img",
      prompt: "sketch to painting",
    });
    expect(missingImg.status).toBe("error");

    // Reject unauthorized controlnet model
    const unauthCn = await send(env, {
      action: "create_job",
      mode: "txt2img",
      prompt: "house",
      controlnet_model: "canny.safetensors",
      control_image_data: tinyJpeg,
    });
    expect(unauthCn.status).toBe("error");

    // Authorize controlnet model via admin config
    const cfgRes = await send(
      env,
      {
        action: "update_config",
        aux_models: "loras/style.safetensors\ncontrolnet/canny.safetensors",
      },
      admin,
    );
    expect(cfgRes.status).toBe("ok");

    // Create valid img2img + controlnet job
    const okRes = await send(env, {
      action: "create_job",
      mode: "img2img",
      prompt: "cozy cafe watercolor",
      denoise: 0.65,
      init_image_data: tinyJpeg,
      controlnet_model: "canny.safetensors",
      controlnet_weight: 0.9,
      control_image_data: tinyJpeg,
    });
    expect(okRes.status).toBe("ok");
    const created = okRes.job as unknown as Record<string, unknown>;
    expect(created.mode).toBe("img2img");
    expect(created.denoise).toBe(0.65);

    // List API returns boolean flags without base64 payloads
    const listJson = await status(env);
    const listed = listJson.jobs.find((j) => j.id === created.id) as
      | Record<string, unknown>
      | undefined;
    expect(listed?.has_init_image).toBe(true);
    expect(listed?.has_control_image).toBe(true);
    expect(listed?.controlnet_model).toBe("canny.safetensors");
    expect(listed?.init_image_data).toBeUndefined();
    expect(listed?.control_image_data).toBeUndefined();

    // Worker claim receives full base64 payloads
    await send(env, heartbeat, worker);
    const claimed = (await send(env, claim, worker)).job as unknown as Record<string, unknown>;
    expect(claimed?.init_image_data).toBe(tinyJpeg);
    expect(claimed?.control_image_data).toBe(tinyJpeg);
  });

  it("resets waking worker immediately on stop_worker and force-stops on second click", async () => {
    const { env, sqlite } = local();
    // Simulate worker stuck in waking (queued on Kaggle, never sent heartbeat)
    await status(env);
    sqlite.exec(
      `UPDATE sd_worker SET status='waking', kaggle_status='queued', session_token_hash='abc', session_started_at=${Date.now()}, last_heartbeat_at=0 WHERE id='main'`,
    );
    const stoppedWaking = await send(env, { action: "stop_worker" }, admin);
    expect(stoppedWaking.status).toBe("ok");
    expect((await status(env)).worker.status).toBe("offline");

    // Live worker: first stop requests graceful shutdown, second stop force-resets to offline
    await send(env, heartbeat, worker);
    expect((await status(env)).worker.status).toBe("ready");
    const firstStop = await send(env, { action: "stop_worker" }, admin);
    expect(firstStop.status).toBe("ok");
    expect((await status(env)).worker.stop_requested).toBe(true);
    const secondStop = await send(env, { action: "stop_worker" }, admin);
    expect(secondStop.status).toBe("ok");
    expect((await status(env)).worker.status).toBe("offline");
  });
});
