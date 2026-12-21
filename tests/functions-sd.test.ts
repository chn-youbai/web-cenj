import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { SdActionResponse, SdStatusResponse } from "@shared/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../functions/_lib/env";
import { clearGDriveCaches, getGDriveAccessToken } from "../functions/_lib/gdrive";
import { buildDirectAuthHeaders, validateDirectEngineUrl } from "../functions/_lib/sd-direct";
import { buildAgentLaunchCommand } from "../functions/_lib/studio";
// @vitest-environment node
import { onRequestDelete as deleteMedia } from "../functions/api/media";
import { onRequestGet as getMedia } from "../functions/api/media-file";
import { onRequestGet as getSd, onRequestPost as postSd } from "../functions/api/sd";
import {
  onRequestGet as getSdImage,
  onRequestHead as headSdImage,
  onRequestPost as postSdImage,
  retryDrive,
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
    agent_token?: string;
    launch_command?: string;
    remote_models?: { checkpoints: string[]; loras: string[]; controlnet: string[] };
    job: { id: string; lease: string; slot: number; visibility: string; checkpoint?: string };
  };
}

describe("Studio helpers & direct URL guard", () => {
  it("validates public direct engine URLs and blocks private/SSRF targets", () => {
    expect(validateDirectEngineUrl("http://203.0.113.10:9000/")).toEqual({
      ok: true,
      url: "http://203.0.113.10:9000",
    });
    expect(validateDirectEngineUrl("https://gpu.example.com/comfy/")).toEqual({
      ok: true,
      url: "https://gpu.example.com/comfy",
    });
    expect(validateDirectEngineUrl("http://127.0.0.1:8188").ok).toBe(false);
    expect(validateDirectEngineUrl("http://localhost:7860").ok).toBe(false);
    expect(validateDirectEngineUrl("http://10.0.0.5:8188").ok).toBe(false);
    expect(validateDirectEngineUrl("http://169.254.169.254/latest/meta-data").ok).toBe(false);
    expect(validateDirectEngineUrl("http://192.168.1.2:8188").ok).toBe(false);
    expect(validateDirectEngineUrl("ftp://203.0.113.10:9000").ok).toBe(false);
    expect(validateDirectEngineUrl("https://user:pass@gpu.example.com").ok).toBe(false);
  });

  it("builds Basic/Bearer auth headers and agent launch commands", () => {
    expect(buildDirectAuthHeaders("")).toEqual({});
    expect(buildDirectAuthHeaders("alice:secret").Authorization).toMatch(/^Basic /);
    expect(buildDirectAuthHeaders("my-bearer-token")).toEqual({
      Authorization: "Bearer my-bearer-token",
    });
    expect(buildDirectAuthHeaders("Bearer custom-token")).toEqual({
      Authorization: "Bearer custom-token",
    });

    const cmd = buildAgentLaunchCommand("https://web-cenj.pages.dev/", "sdw_test123");
    expect(cmd).toContain("https://web-cenj.pages.dev/studio/agent.py");
    expect(cmd).toContain('WEB_CENJ_WORKER_TOKEN="sdw_test123"');
    expect(cmd).toContain("python3 /tmp/cenj_agent.py");
  });
});

describe("Cloudflare Pages Functions: /api/sd & /api/sd-image", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearGDriveCaches();
  });

  it("allows open guest job submission and blocks unauthenticated config updates", async () => {
    const { env } = createMockSdEnv();

    const createResp = await postSd(
      makeCtx(
        new Request(url, {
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

    const deniedResp = await postSd(
      makeCtx(
        new Request(url, {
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

    const adminResp = await postSd(
      makeCtx(
        new Request(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Admin-Password": "secret-admin-pass",
          },
          body: JSON.stringify({
            action: "update_config",
            engine: "forge",
            provider_mode: "agent",
            model_preset: "sdxl_lightning",
            enable_tunnel: true,
            max_gpus: 2,
            split_engines: true,
            idle_timeout_min: 20,
            idle_action: "close_tunnel",
            hourly_rate: 1.68,
            billing_currency: "CNY",
            console_url: "https://console.nexgpu.net/",
            public_models: "a.safetensors\nb.safetensors",
          }),
        }),
        env,
      ),
    );
    expect(adminResp.status).toBe(200);
    const adminBody = (await adminResp.json()) as SdActionResponse;
    expect(adminBody.config?.engine).toBe("forge");
    expect(adminBody.config?.provider_mode).toBe("agent");
    expect(adminBody.config?.enable_tunnel).toBe(true);
    expect(adminBody.config?.split_engines).toBe(true);
    expect(adminBody.config?.idle_timeout_min).toBe(20);
    expect(adminBody.config?.idle_action).toBe("close_tunnel");
    expect(adminBody.config?.hourly_rate).toBe(1.68);
    expect(adminBody.config?.billing_currency).toBe("CNY");
    expect(adminBody.config?.public_models).toBe("a.safetensors\nb.safetensors");
  });

  it("mints one-time agent tokens, redacts admin fields from guests, and completes image roundtrip", async () => {
    const { env } = createMockSdEnv();

    // Start in direct mode without a URL to guard against false 401 when minting an agent token
    await send(env, { action: "update_config", provider_mode: "direct", direct_url: "" }, admin);

    const minted = await send(env, { action: "mint_agent_token" }, admin);
    expect(minted.status).toBe("ok");
    expect(minted.agent_token).toMatch(/^sdw_/);
    expect(minted.launch_command).toContain("/studio/agent.py");
    expect((minted as { config?: { provider_mode?: string } }).config?.provider_mode).toBe("agent");
    const token = minted.agent_token || "";

    await send(
      env,
      {
        action: "update_config",
        provider_mode: "agent",
        direct_url: "http://203.0.113.20:9000",
        hourly_rate: 0.45,
        billing_currency: "USD",
        console_url: "https://console.nexgpu.net/",
      },
      admin,
    );
    await send(env, { action: "toggle_tunnel", enable_tunnel: true }, admin);

    const submitData = await send(env, { action: "create_job", prompt: "alpine lake sunrise" });
    const jobId = submitData.job?.id ?? "";
    expect(jobId).toBeTruthy();

    // Agent heartbeat reports remote_models and tunnel URL
    const hbResp = await postSd(
      makeCtx(
        new Request(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-SD-Worker-Token": token,
          },
          body: JSON.stringify({
            action: "worker_heartbeat",
            status: "ready",
            active_engine: "comfyui",
            gpu_name: "RTX 4090 ×2",
            vram_used_mb: 5120,
            vram_total_mb: 24576,
            loaded_model: "sd_xl_turbo_1.0_fp16.safetensors",
            gpu_count: 2,
            remote_models: {
              checkpoints: ["sd_xl_turbo_1.0_fp16.safetensors"],
              loras: ["film.safetensors"],
              controlnet: ["canny.safetensors"],
            },
            secondary_url: `https://cenj-forge.cenjing.workers.dev/_studio#${"a".repeat(64)}`,
            tunnel_url: "https://demo-abc.trycloudflare.com",
            status_message: "已接管 2 路 GPU 已就绪",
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

    const guestGet = (await (
      await getSd(makeCtx(new Request(url), env))
    ).json()) as SdStatusResponse;
    expect(guestGet.worker.status).toBe("ready");
    expect(guestGet.worker.tunnel_available).toBe(true);
    expect(guestGet.worker.tunnel_url).toBeUndefined();
    expect(guestGet.worker.secondary_url).toBeUndefined();
    expect(guestGet.worker.remote_models).toBeUndefined();
    expect(guestGet.config.direct_url).toBe("");
    expect(guestGet.config.console_url).toBe("");
    expect(guestGet.config.hourly_rate).toBe(0);

    const adminGet = (await (
      await getSd(makeCtx(new Request(url, { headers: admin }), env))
    ).json()) as SdStatusResponse;
    expect(adminGet.is_admin).toBe(true);
    expect(adminGet.config.direct_url).toBe("http://203.0.113.20:9000");
    expect(adminGet.config.hourly_rate).toBe(0.45);
    expect(adminGet.worker.session_online_ms).toBeGreaterThanOrEqual(0);
    expect(adminGet.worker.remote_models?.checkpoints).toEqual([
      "sd_xl_turbo_1.0_fp16.safetensors",
    ]);
    expect(adminGet.worker.secondary_url).toContain("cenj-forge.cenjing.workers.dev");
    expect(adminGet.worker.tunnel_url).toBe("https://demo-abc.trycloudflare.com");

    const claimResp = await postSd(
      makeCtx(
        new Request(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-SD-Worker-Token": token },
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
        new Request(`${url}-image`, {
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

    const imgResp = await getSdImage(makeCtx(new Request(`${url}-image?id=${jobId}`), env));
    expect(imgResp.status).toBe(200);
    expect(imgResp.headers.get("Content-Type")).toBe("image/png");
    expect(Array.from(new Uint8Array(await imgResp.arrayBuffer()))).toEqual(Array.from(pngHeader));
  });

  it("supports direct mode ComfyUI probe, async submit/poll/archive, and remote cancel", async () => {
    const fakePng = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
    let interrupted = false;
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const target = String(input);
      if (target.endsWith("/system_stats")) {
        return Response.json({
          devices: [{ name: "RTX 4090", vram_total: 24 * 1024 ** 3, vram_free: 20 * 1024 ** 3 }],
        });
      }
      if (target.endsWith("/object_info/CheckpointLoaderSimple")) {
        return Response.json({
          CheckpointLoaderSimple: {
            input: { required: { ckpt_name: [["sdxl_base.safetensors", "turbo.safetensors"]] } },
          },
        });
      }
      if (target.endsWith("/object_info/LoraLoader")) {
        return Response.json({
          LoraLoader: { input: { required: { lora_name: [["style.safetensors"]] } } },
        });
      }
      if (target.endsWith("/object_info/ControlNetLoader")) {
        return Response.json({
          ControlNetLoader: { input: { required: { control_net_name: [["canny.safetensors"]] } } },
        });
      }
      if (target.endsWith("/prompt") && init?.method === "POST") {
        expect(new Headers(init.headers).get("Authorization")).toBe("Bearer top-secret");
        return Response.json({ prompt_id: "prompt-123" });
      }
      if (target.includes("/history/prompt-123")) {
        return Response.json({
          "prompt-123": {
            status: { status_str: "success" },
            outputs: {
              "9": {
                images: [{ filename: "out.png", subfolder: "_studio_queue", type: "output" }],
              },
            },
          },
        });
      }
      if (target.includes("/view?")) {
        return new Response(fakePng, { status: 200, headers: { "Content-Type": "image/png" } });
      }
      if (target.endsWith("/queue") && init?.method === "POST") {
        interrupted = true;
        return Response.json({ ok: true });
      }
      if (target.endsWith("/interrupt")) {
        interrupted = true;
        return Response.json({ ok: true });
      }
      throw new Error(`Unexpected direct fetch: ${target}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { env, sqlite } = createMockSdEnv();
    await send(
      env,
      {
        action: "update_config",
        provider_mode: "direct",
        engine: "comfyui",
        direct_url: "http://203.0.113.55:9000",
        direct_auth: "top-secret",
        public_models: "turbo.safetensors",
      },
      admin,
    );

    const probe = await send(env, { action: "probe_direct" }, admin);
    expect(probe.status).toBe("ok");
    expect(probe.remote_models?.checkpoints).toEqual([
      "sdxl_base.safetensors",
      "turbo.safetensors",
    ]);

    // Reject checkpoint outside public_models whitelist for guest
    const deniedCkpt = await send(env, {
      action: "create_job",
      prompt: "test",
      checkpoint: "sdxl_base.safetensors",
    });
    expect(deniedCkpt.status).toBe("error");

    // Submit with whitelisted checkpoint -> immediately dispatched to ComfyUI
    const created = await send(env, {
      action: "create_job",
      prompt: "sunset harbor",
      checkpoint: "turbo.safetensors",
    });
    expect(created.status).toBe("ok");
    expect(created.job?.checkpoint).toBe("turbo.safetensors");

    // Next GET poll fetches /history + /view and finalizes image
    const afterPoll = (await (
      await getSd(makeCtx(new Request(url), env))
    ).json()) as SdStatusResponse;
    const finished = afterPoll.jobs.find((j) => j.id === created.job?.id);
    expect(finished?.status).toBe("done");
    expect(finished?.image_url).toBeTruthy();

    // Cancel running direct job hits remote /queue & /interrupt
    sqlite.exec(
      `INSERT INTO sd_jobs (id, prompt, engine, mode, status, created_at, remote_id, lease) VALUES ('sd_cancel', 'x', 'comfyui', 'txt2img', 'running', ${Date.now()}, 'prompt-999', 'direct-comfy:prompt-999')`,
    );
    const pending: Promise<unknown>[] = [];
    await postSd({
      request: new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...admin },
        body: JSON.stringify({ action: "cancel_job", job_id: "sd_cancel" }),
      }),
      env,
      waitUntil: (p: Promise<unknown>) => pending.push(p),
    } as unknown as Parameters<typeof postSd>[0]);
    await Promise.all(pending);
    expect(interrupted).toBe(true);
  });

  it("supports direct mode Forge probe and direct render with checkpoint override", async () => {
    const fakePng = new Uint8Array([137, 80, 78, 71, 5, 6, 7, 8]);
    let seenOverride = "";
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const target = String(input);
      if (target.endsWith("/sdapi/v1/sd-models")) {
        return Response.json([
          {
            title: "realvisxl.safetensors [abc123]",
            filename: "/workspace/models/realvisxl.safetensors",
            model_name: "realvisxl",
          },
        ]);
      }
      if (target.endsWith("/sdapi/v1/loras")) return Response.json([]);
      if (target.endsWith("/controlnet/model_list")) return Response.json({ model_list: [] });
      if (target.endsWith("/sdapi/v1/txt2img")) {
        const body = JSON.parse(String(init?.body || "{}"));
        seenOverride = body.override_settings?.sd_model_checkpoint || "";
        return Response.json({
          images: [btoa(String.fromCharCode(...fakePng))],
          info: JSON.stringify({ seed: 777 }),
        });
      }
      if (target.includes("/sdapi/v1/progress")) return Response.json({ progress: 0.5 });
      throw new Error(`Unexpected Forge fetch: ${target}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { env } = createMockSdEnv();
    await send(
      env,
      {
        action: "update_config",
        provider_mode: "direct",
        engine: "forge",
        direct_url: "http://203.0.113.88:7860",
        public_models: "realvisxl.safetensors",
      },
      admin,
    );

    const probe = await send(env, { action: "probe_direct" }, admin);
    expect(probe.status).toBe("ok");
    expect(probe.remote_models?.checkpoints).toEqual(["realvisxl.safetensors"]);

    const pending: Promise<unknown>[] = [];
    const resp = await postSd({
      request: new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_job",
          prompt: "warm tea on desk",
          checkpoint: "realvisxl.safetensors",
        }),
      }),
      env,
      waitUntil: (p: Promise<unknown>) => pending.push(p),
    } as unknown as Parameters<typeof postSd>[0]);
    const created = (await resp.json()) as SdActionResponse;
    await Promise.all(pending);

    expect(seenOverride).toBe("realvisxl.safetensors");
    const statusJson = (await (
      await getSd(makeCtx(new Request(url), env))
    ).json()) as SdStatusResponse;
    const job = statusJson.jobs.find((j) => j.id === created.job?.id);
    expect(job?.status).toBe("done");
    expect(job?.actual_seed).toBe(777);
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

  it("resumes only matching Drive model versions and validates the returned range", async () => {
    clearGDriveCaches();
    const { env } = createMockSdEnv({
      GDRIVE_CLIENT_ID: "mock-client-id",
      GDRIVE_CLIENT_SECRET: "mock-client-secret",
      GDRIVE_REFRESH_TOKEN: "mock-refresh-token",
    });
    let range = "bytes 3-5/6";
    const requested: (string | null)[] = [];
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      if (input.includes("oauth2.googleapis.com"))
        return Response.json({ access_token: "mock", expires_in: 3600 });
      if (input.includes("alt=media")) {
        requested.push(new Headers(init.headers).get("Range"));
        return new Response("def", { status: 206, headers: { "Content-Range": range } });
      }
      return Response.json({
        files: [{ id: "m", name: "model.safetensors", size: "6", modifiedTime: "v1" }],
      });
    });
    const download = (offset: number, modifiedTime = "v1") =>
      postSd(
        makeCtx(
          new Request(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...worker },
            body: JSON.stringify({
              action: "worker_models",
              file_id: "m",
              all: true,
              offset,
              modifiedTime,
            }),
          }),
          env,
        ),
      );
    const resp = await download(3);
    expect(resp.status).toBe(206);
    expect(resp.headers.get("Content-Range")).toBe(range);
    expect(await resp.text()).toBe("def");
    expect((await download(6)).status).toBe(416);
    expect((await download(3, "old")).status).toBe(409);
    range = "bytes 1-5/6";
    expect((await download(3)).status).toBe(502);
    expect(requested).toEqual(["bytes=3-", "bytes=3-"]);
    clearGDriveCaches();
  });

  it("stores and streams AI Studio outputs via Google Drive when GDRIVE_* secrets are configured", async () => {
    clearGDriveCaches();
    const fakePng = new Uint8Array([137, 80, 78, 71, 9, 8, 7, 6]);
    let uploadCalls = 0;

    const fetchMock = vi.fn().mockImplementation(async (input: string | URL) => {
      const target = String(input);
      if (target.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "ya29.mock-token", expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (target.includes("www.googleapis.com/drive/v3/files?q=")) {
        return new Response(JSON.stringify({ files: [{ id: "folder_mock_id", name: "mock" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (target.includes("www.googleapis.com/upload/drive/v3/files?uploadType=multipart")) {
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
      if (target.includes("www.googleapis.com/drive/v3/files/gd_img_001?alt=media")) {
        return new Response(fakePng, {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { env, sqlite } = createMockSdEnv({
      GDRIVE_CLIENT_ID: "mock-client-id",
      GDRIVE_CLIENT_SECRET: "mock-client-secret",
      GDRIVE_REFRESH_TOKEN: "mock-refresh-token",
    });

    const tokResp = await postSd(
      makeCtx(
        new Request(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...worker },
          body: JSON.stringify({ action: "worker_models" }),
        }),
        env,
      ),
    );
    expect(tokResp.status).toBe(200);
    const tokData = (await tokResp.json()) as { enabled: boolean; access_token?: string };
    expect(tokData.enabled).toBe(true);
    expect(tokData.access_token).toBeUndefined();

    const created = await send(env, { action: "create_job", prompt: "drive test" });
    const jobId = created.job?.id ?? "";
    expect(jobId).toBeTruthy();
    await send(env, { action: "worker_heartbeat", status: "ready" }, worker);
    const claimed = await send(env, { action: "worker_claim" }, worker);

    const uploadResp = await postSdImage(
      makeCtx(
        new Request(`${url}-image`, {
          method: "POST",
          headers: {
            "Content-Type": "image/png",
            ...worker,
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

    const getResp = await getSdImage(makeCtx(new Request(`${url}-image?id=${jobId}`), env));
    expect(getResp.status).toBe(200);
    expect(getResp.headers.get("X-SD-Storage")).toBe("gdrive");
    expect(Array.from(new Uint8Array(await getResp.arrayBuffer()))).toEqual(Array.from(fakePng));
  });

  it("saves direct auth and Apps Script Bridge secrets in D1 without leaking them", async () => {
    clearGDriveCaches();
    const fetchMock = vi.fn().mockImplementation(async (input: string | URL) => {
      const target = String(input);
      if (target.startsWith("https://script.google.com/macros/s/demo-bridge/exec")) {
        expect(target).not.toContain("secret=");
        return new Response(
          JSON.stringify({ ok: true, access_token: "ya29.bridge-token", expires_in: 3300 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (target.includes("www.googleapis.com/drive/v3/files?q=")) {
        return new Response(JSON.stringify({ files: [{ id: "folder_bridge_id", name: "mock" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { env } = createMockSdEnv();

    const saveResp = await postSd(
      makeCtx(
        new Request(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...admin },
          body: JSON.stringify({
            action: "update_config",
            direct_auth: "d1-direct-secret",
            gdrive_bridge_url: "https://script.google.com/macros/s/demo-bridge/exec",
            gdrive_bridge_secret: "gd_secret_test",
          }),
        }),
        env,
      ),
    );
    expect(saveResp.status).toBe(200);

    const statusData = (await (
      await getSd(makeCtx(new Request(url, { headers: admin }), env))
    ).json()) as SdStatusResponse;
    expect(statusData.has_direct_auth).toBe(true);
    expect(statusData.gdrive_configured).toBe(true);
    expect(statusData.gdrive_mode).toBe("bridge");
    expect(JSON.stringify(statusData)).not.toContain("gd_secret_test");
    expect(JSON.stringify(statusData)).not.toContain("d1-direct-secret");

    await send(env, { action: "update_config", clear_direct_auth: true }, admin);
    const cleared = (await (
      await getSd(makeCtx(new Request(url, { headers: admin }), env))
    ).json()) as SdStatusResponse;
    expect(cleared.has_direct_auth).toBe(false);
  });
});

describe("Studio queue and access", () => {
  const local = () => createMockSdEnv();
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

  it("queues concurrent agent-mode jobs cleanly without external wakeup calls", async () => {
    const { env } = local();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await Promise.all([send(env, create), send(env, create)]);
    expect(fetchSpy).not.toHaveBeenCalled();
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

    const missingImg = await send(env, {
      action: "create_job",
      mode: "img2img",
      prompt: "sketch to painting",
    });
    expect(missingImg.status).toBe("error");

    const unauthCn = await send(env, {
      action: "create_job",
      mode: "txt2img",
      prompt: "house",
      controlnet_model: "canny.safetensors",
      control_image_data: tinyJpeg,
    });
    expect(unauthCn.status).toBe("error");

    const cfgRes = await send(
      env,
      {
        action: "update_config",
        aux_models: "loras/style.safetensors\ncontrolnet/canny.safetensors",
      },
      admin,
    );
    expect(cfgRes.status).toBe("ok");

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

    const listJson = await status(env);
    const listed = listJson.jobs.find((j) => j.id === created.id) as
      | Record<string, unknown>
      | undefined;
    expect(listed?.has_init_image).toBe(true);
    expect(listed?.has_control_image).toBe(true);
    expect(listed?.controlnet_model).toBe("canny.safetensors");
    expect(listed?.init_image_data).toBeUndefined();
    expect(listed?.control_image_data).toBeUndefined();

    await send(env, heartbeat, worker);
    const claimed = (await send(env, claim, worker)).job as unknown as Record<string, unknown>;
    expect(claimed?.init_image_data).toBe(tinyJpeg);
    expect(claimed?.control_image_data).toBe(tinyJpeg);
  });

  it("resets starting agent immediately on stop_worker and force-stops live agent on second click", async () => {
    const { env, sqlite } = local();
    await status(env);
    sqlite.exec(
      `UPDATE sd_worker SET status='starting', session_token_hash='abc', session_started_at=${Date.now()}, last_heartbeat_at=0 WHERE id='main'`,
    );
    const stoppedStarting = await send(env, { action: "stop_worker" }, admin);
    expect(stoppedStarting.status).toBe("ok");
    expect((await status(env)).worker.status).toBe("offline");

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
