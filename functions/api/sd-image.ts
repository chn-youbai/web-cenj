/**
 * Kaggle GPU AI 画室成品图二进制上传与流式读取 (/api/sd-image)
 * - 优先存储到 Google Drive（web-cenj-studio/outputs/<id>.png + <id>.json 元数据），不占用 Cloudflare D1 空间
 * - 若未配置 Google Drive Secrets 或关闭了开关，自动降级存储至 Cloudflare D1 分块（sd_image_blobs）
 * - GET / HEAD ?id=<job_id>[&download=1]：自动按存储后端零拷贝流式输出成图
 */
import { ensureSdTables, readSdSecrets } from "../_lib/db";
import type { Env } from "../_lib/env";
import {
  ensureGDriveStudioFolders,
  fetchGDriveFileStream,
  getGDriveAccessToken,
  getGDriveCredentials,
  uploadGDriveMultipart,
} from "../_lib/gdrive";
import {
  DEFAULT_CORS_HEADERS,
  getErrorMessage,
  jsonResponse,
  noContentOptions,
  noStoreJsonResponse,
} from "../_lib/http";
import { verifyWorkerToken } from "../_lib/kaggle";

const SD_CHUNK_BYTES = 512 * 1024;
const MAX_SD_IMAGE_BYTES = 20 * 1024 * 1024;

function toUint8Array(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) return new Uint8Array(data as number[]);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return new Uint8Array(0);
}

function mimeToExt(mime: string): string {
  const m = mime.toLowerCase();
  if (m.includes("webp")) return ".webp";
  if (m.includes("jpeg") || m.includes("jpg")) return ".jpg";
  return ".png";
}

function decodeHeaderSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export const onRequestOptions: PagesFunction<Env> = async () => {
  return noContentOptions("GET, HEAD, POST, OPTIONS");
};

export const onRequestHead: PagesFunction<Env> = async (context) => {
  return handleGetImage(context, true);
};

export const onRequestGet: PagesFunction<Env> = async (context) => {
  return handleGetImage(context, false);
};

async function handleGetImage(
  context: EventContext<Env, string, unknown>,
  isHead: boolean,
): Promise<Response> {
  const db = context.env.DB;
  if (!db) {
    return jsonResponse({ status: "error", message: "Cloudflare D1 数据库未绑定" }, 503);
  }
  await ensureSdTables(db);

  const url = new URL(context.request.url);
  const jobId = (url.searchParams.get("id") || "").trim();
  const isDownload = url.searchParams.get("download") === "1";

  if (!jobId) {
    return jsonResponse({ status: "error", message: "缺少作品 id" }, 400);
  }

  const job = await db
    .prepare("SELECT id, image_mime, image_size, gdrive_file_id, status FROM sd_jobs WHERE id = ?")
    .bind(jobId)
    .first<{
      id: string;
      image_mime: string;
      image_size: number;
      gdrive_file_id?: string;
      status: string;
    }>();

  if (!job || job.status !== "done") {
    return jsonResponse({ status: "error", message: "作品图片不存在" }, 404);
  }

  const mime = job.image_mime || "image/png";
  const totalSize = Number(job.image_size) || 0;
  const gdriveFileId = (job.gdrive_file_id || "").trim();
  const fileName = `${job.id}${mimeToExt(mime)}`;

  const baseHeaders: Record<string, string> = {
    ...DEFAULT_CORS_HEADERS,
    "Content-Type": mime,
    "Cache-Control": "public, max-age=31536000, immutable",
    "Content-Disposition": `${isDownload ? "attachment" : "inline"}; filename="${fileName}"`,
    "X-SD-Storage": gdriveFileId ? "gdrive" : "d1",
  };
  if (totalSize > 0) {
    baseHeaders["Content-Length"] = String(totalSize);
  }

  if (isHead) {
    return new Response(null, { status: 200, headers: baseHeaders });
  }

  // 1. Google Drive 零拷贝流式读取
  if (gdriveFileId) {
    const [cfgRow, d1Secrets] = await Promise.all([
      db
        .prepare("SELECT gdrive_root_folder_id FROM sd_config WHERE id = 'main'")
        .first<{ gdrive_root_folder_id?: string }>(),
      readSdSecrets(db),
    ]);
    const gdCreds = getGDriveCredentials(
      context.env,
      cfgRow?.gdrive_root_folder_id || "",
      d1Secrets,
    );
    if (!gdCreds) {
      return jsonResponse(
        { status: "error", message: "服务端未配置 Google Drive 凭据，无法读取网盘图片" },
        503,
      );
    }
    try {
      const { accessToken } = await getGDriveAccessToken(gdCreds);
      const upstream = await fetchGDriveFileStream(accessToken, gdriveFileId);
      return new Response(upstream.body, { status: 200, headers: baseHeaders });
    } catch (err) {
      return jsonResponse({ status: "error", message: getErrorMessage(err) }, 502);
    }
  }

  // 2. 兼容历史 D1 分块回退读取
  if (totalSize <= 0) {
    return jsonResponse({ status: "error", message: "作品图片不存在" }, 404);
  }

  const chunkCount = Math.max(1, Math.ceil(totalSize / SD_CHUNK_BYTES));
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (let idx = 0; idx < chunkCount; idx++) {
          const row = await db
            .prepare("SELECT data FROM sd_image_blobs WHERE job_id = ? AND chunk_index = ?")
            .bind(job.id, idx)
            .first<{ data: unknown }>();
          if (!row) {
            throw new Error(`Missing SD image chunk ${idx}`);
          }
          controller.enqueue(toUint8Array(row.data));
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
  });

  return new Response(stream, { status: 200, headers: baseHeaders });
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const db = env.DB;

  if (!db) {
    return noStoreJsonResponse({ status: "error", message: "Cloudflare D1 数据库未绑定" }, 503);
  }

  try {
    await ensureSdTables(db);
    const [workerRow, cfgRow, d1Secrets] = await Promise.all([
      db
        .prepare("SELECT session_token_hash FROM sd_worker WHERE id = 'main'")
        .first<{ session_token_hash?: string }>(),
      db
        .prepare("SELECT use_gdrive, gdrive_root_folder_id FROM sd_config WHERE id = 'main'")
        .first<{ use_gdrive?: number; gdrive_root_folder_id?: string }>(),
      readSdSecrets(db),
    ]);

    const authed = await verifyWorkerToken(request, env, workerRow?.session_token_hash || "");
    if (!authed) {
      return noStoreJsonResponse({ status: "error", message: "Worker 通信令牌无效" }, 401);
    }

    const url = new URL(request.url);
    const jobId = (request.headers.get("X-SD-Job-Id") || url.searchParams.get("id") || "").trim();
    if (!jobId) {
      return noStoreJsonResponse({ status: "error", message: "缺少 X-SD-Job-Id" }, 400);
    }

    const existing = await db
      .prepare(
        "SELECT id, prompt, negative_prompt, engine, mode, width, height, steps, cfg, seed, sampler, nickname FROM sd_jobs WHERE id = ?",
      )
      .bind(jobId)
      .first<{
        id: string;
        prompt: string;
        negative_prompt: string;
        engine: string;
        mode: string;
        width: number;
        height: number;
        steps: number;
        cfg: number;
        seed: number;
        sampler: string;
        nickname: string;
      }>();
    if (!existing) {
      return noStoreJsonResponse({ status: "error", message: "对应任务不存在" }, 404);
    }

    const rawBuffer = await request.arrayBuffer();
    const bytes = new Uint8Array(rawBuffer);
    if (bytes.byteLength === 0) {
      return noStoreJsonResponse({ status: "error", message: "上传图片内容为空" }, 400);
    }
    if (bytes.byteLength > MAX_SD_IMAGE_BYTES) {
      return noStoreJsonResponse({ status: "error", message: "单张成图不能超过 20 MB" }, 413);
    }

    const rawMime = (
      request.headers.get("X-SD-Mime") ||
      request.headers.get("Content-Type") ||
      "image/png"
    )
      .split(";")[0]
      ?.trim()
      .toLowerCase();
    const mime =
      rawMime === "image/webp" || rawMime === "image/jpeg" || rawMime === "image/png"
        ? rawMime
        : "image/png";

    const width = Number(request.headers.get("X-SD-Width")) || existing.width || 768;
    const height = Number(request.headers.get("X-SD-Height")) || existing.height || 768;
    const rawSeed = request.headers.get("X-SD-Seed");
    const actualSeed =
      rawSeed !== null && Number.isFinite(Number(rawSeed)) ? Math.floor(Number(rawSeed)) : null;
    const modelUsed = decodeHeaderSafe(request.headers.get("X-SD-Model") || "").slice(0, 160);
    const durationMs = Math.max(
      0,
      Math.round(Number(request.headers.get("X-SD-Duration-Ms")) || 0),
    );
    const now = Date.now();

    const useGDrive = cfgRow ? Number(cfgRow.use_gdrive ?? 1) === 1 : true;
    const gdCreds = useGDrive
      ? getGDriveCredentials(env, cfgRow?.gdrive_root_folder_id || "", d1Secrets)
      : null;

    let gdriveFileId = "";
    let gdriveMetaId = "";
    let storageBackend: "gdrive" | "d1" = "d1";

    if (gdCreds) {
      const { accessToken } = await getGDriveAccessToken(gdCreds);
      const folders = await ensureGDriveStudioFolders(accessToken, gdCreds.rootFolderId);
      const ext = mimeToExt(mime);
      const imgFile = await uploadGDriveMultipart({
        accessToken,
        parentId: folders.outputs,
        name: `${jobId}${ext}`,
        mimeType: mime,
        bytes,
      });
      gdriveFileId = imgFile.id;
      storageBackend = "gdrive";

      // 同步写入作品元数据 JSON 至 Google Drive outputs/，方便离线归档与迁移
      const metaPayload = JSON.stringify(
        {
          id: jobId,
          prompt: existing.prompt,
          negative_prompt: existing.negative_prompt,
          engine: existing.engine,
          mode: existing.mode,
          width,
          height,
          steps: existing.steps,
          cfg: existing.cfg,
          seed: actualSeed ?? existing.seed,
          sampler: existing.sampler,
          nickname: existing.nickname,
          model_used: modelUsed,
          duration_ms: durationMs,
          image_file_id: gdriveFileId,
          image_mime: mime,
          image_size: bytes.byteLength,
          created_at: new Date(now).toISOString(),
        },
        null,
        2,
      );
      try {
        const metaFile = await uploadGDriveMultipart({
          accessToken,
          parentId: folders.outputs,
          name: `${jobId}.json`,
          mimeType: "application/json",
          bytes: new TextEncoder().encode(metaPayload),
        });
        gdriveMetaId = metaFile.id;
      } catch {
        // metadata JSON upload failure should not fail the image job
      }
    } else {
      await db.prepare("DELETE FROM sd_image_blobs WHERE job_id = ?").bind(jobId).run();
      const totalChunks = Math.ceil(bytes.byteLength / SD_CHUNK_BYTES);
      for (let idx = 0; idx < totalChunks; idx++) {
        const start = idx * SD_CHUNK_BYTES;
        const end = Math.min(bytes.byteLength, start + SD_CHUNK_BYTES);
        const slice = bytes.slice(start, end);
        await db
          .prepare("INSERT INTO sd_image_blobs (job_id, chunk_index, data) VALUES (?, ?, ?)")
          .bind(jobId, idx, slice)
          .run();
      }
    }

    await db
      .prepare(`
        UPDATE sd_jobs
        SET status = 'done',
            progress = 100,
            progress_text = '生成完成',
            error_message = '',
            image_mime = ?,
            image_size = ?,
            gdrive_file_id = ?,
            gdrive_meta_id = ?,
            width = ?,
            height = ?,
            actual_seed = ?,
            model_used = ?,
            duration_ms = ?,
            finished_at = ?
        WHERE id = ?
      `)
      .bind(
        mime,
        bytes.byteLength,
        gdriveFileId,
        gdriveMetaId,
        width,
        height,
        actualSeed,
        modelUsed,
        durationMs,
        now,
        jobId,
      )
      .run();

    await db
      .prepare(
        "UPDATE sd_worker SET status = 'ready', current_job_id = '', last_heartbeat_at = ?, updated_at = ? WHERE id = 'main'",
      )
      .bind(now, now)
      .run();

    return noStoreJsonResponse({
      status: "ok",
      job_id: jobId,
      storage: storageBackend,
      gdrive_file_id: gdriveFileId || undefined,
      image_url: `/api/sd-image?id=${encodeURIComponent(jobId)}`,
      size: bytes.byteLength,
    });
  } catch (err) {
    return noStoreJsonResponse({ status: "error", message: getErrorMessage(err) }, 500);
  }
};
