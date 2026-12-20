import { ensureSdTables, readSdSecrets } from "../_lib/db";
import type { Env } from "../_lib/env";
import {
  clearGDriveCaches,
  deleteGDriveFile,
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
/**
 * 云端 GPU AI 画室成品图二进制上传与流式读取 (/api/sd-image)
 * - 优先存储到 Google Drive（web-cenj-studio/outputs/<id>.png + <id>.json 元数据），不占用 Cloudflare D1 空间
 * - 若未配置 Google Drive Secrets 或关闭了开关，自动降级存储至 Cloudflare D1 分块（sd_image_blobs）
 * - GET / HEAD ?id=<job_id>[&download=1]：自动按存储后端零拷贝流式输出成图
 */
import { studioAdmin } from "../_lib/sd-session";
import { verifyWorkerToken } from "../_lib/studio";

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

export async function handleGetImage(
  context: EventContext<Env, string, unknown>,
  isHead: boolean,
  galleryId?: string,
): Promise<Response> {
  const db = context.env.DB;
  if (!db) {
    return jsonResponse({ status: "error", message: "Cloudflare D1 数据库未绑定" }, 503);
  }
  await ensureSdTables(db);

  const url = new URL(context.request.url);
  const jobId = galleryId || (url.searchParams.get("id") || "").trim();
  const isDownload = url.searchParams.get("download") === "1";

  if (!jobId) {
    return jsonResponse({ status: "error", message: "缺少作品 id" }, 400);
  }

  const job = await db
    .prepare(
      "SELECT id, image_mime, image_size, gdrive_file_id, status,visibility,archived FROM sd_jobs WHERE id = ?",
    )
    .bind(jobId)
    .first<{
      id: string;
      image_mime: string;
      image_size: number;
      gdrive_file_id?: string;
      visibility: string;
      archived: number;
      status: string;
    }>();

  if (
    !job ||
    job.status !== "done" ||
    (job.archived && !galleryId) ||
    (job.visibility !== "public" &&
      (galleryId || !(await studioAdmin(db, context.env, context.request))))
  ) {
    return jsonResponse({ status: "error", message: "作品图片不存在" }, 404);
  }

  const mime = job.image_mime || "image/png";
  const totalSize = Number(job.image_size) || 0;
  const gdriveFileId = (job.gdrive_file_id || "").trim();
  const fileName = `${job.id}${mimeToExt(mime)}`;

  const baseHeaders: Record<string, string> = {
    ...DEFAULT_CORS_HEADERS,
    "Content-Type": mime,
    "Cache-Control": "private, no-store",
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

export interface FinalizeJobImageOptions {
  db: D1Database;
  env: Env;
  jobId: string;
  lease: string;
  bytes: Uint8Array;
  mime: string;
  width?: number;
  height?: number;
  actualSeed?: number | null;
  modelUsed?: string;
  durationMs?: number;
}

export interface FinalizeJobImageResult {
  ok: boolean;
  status: number;
  message?: string;
  storage?: "gdrive" | "d1";
  gdriveFileId?: string;
}

export async function finalizeRenderedJobImage(
  opts: FinalizeJobImageOptions,
): Promise<FinalizeJobImageResult> {
  const { db, env, jobId, lease, bytes } = opts;
  if (bytes.byteLength === 0) {
    return { ok: false, status: 400, message: "上传图片内容为空" };
  }
  if (bytes.byteLength > MAX_SD_IMAGE_BYTES) {
    return { ok: false, status: 413, message: "单张成图不能超过 20 MB" };
  }

  const [cfgRow, d1Secrets, existing] = await Promise.all([
    db
      .prepare("SELECT use_gdrive, gdrive_root_folder_id FROM sd_config WHERE id = 'main'")
      .first<{ use_gdrive?: number; gdrive_root_folder_id?: string }>(),
    readSdSecrets(db),
    db
      .prepare(
        "SELECT id, prompt, negative_prompt, engine, mode, width, height, steps, cfg, seed, sampler, nickname FROM sd_jobs WHERE id = ? AND status='running' AND lease=?",
      )
      .bind(jobId, lease)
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
      }>(),
  ]);

  if (!existing) {
    return { ok: false, status: 404, message: "对应任务不存在" };
  }

  const rawMime = (opts.mime || "image/png").split(";")[0]?.trim().toLowerCase();
  const mime =
    rawMime === "image/webp" || rawMime === "image/jpeg" || rawMime === "image/png"
      ? rawMime
      : "image/png";

  const width = opts.width || existing.width || 768;
  const height = opts.height || existing.height || 768;
  const actualSeed =
    opts.actualSeed !== undefined && opts.actualSeed !== null && Number.isFinite(opts.actualSeed)
      ? Math.floor(opts.actualSeed)
      : null;
  const modelUsed = (opts.modelUsed || "").slice(0, 160);
  const durationMs = Math.max(0, Math.round(opts.durationMs || 0));
  const now = Date.now();

  const useGDrive = cfgRow ? Number(cfgRow.use_gdrive ?? 1) === 1 : true;
  const gdCreds = useGDrive
    ? getGDriveCredentials(env, cfgRow?.gdrive_root_folder_id || "", d1Secrets)
    : null;

  let gdriveFileId = "";
  let gdriveMetaId = "";
  let storageBackend: "gdrive" | "d1" = "d1";

  let cleanupToken = "";
  for (let attempt = 0; gdCreds && attempt < 2; attempt++) {
    try {
      const { accessToken } = await getGDriveAccessToken(gdCreds);
      const folders = await ensureGDriveStudioFolders(accessToken, gdCreds.rootFolderId);
      cleanupToken = accessToken;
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
      break;
    } catch {
      clearGDriveCaches();
    }
  }

  const batch: D1PreparedStatement[] = [];
  if (!gdriveFileId) {
    for (let offset = 0; offset < bytes.length; offset += SD_CHUNK_BYTES) {
      batch.push(
        db
          .prepare(`INSERT OR REPLACE INTO sd_image_blobs(job_id,chunk_index,data)
          SELECT id,?,? FROM sd_jobs WHERE id=? AND status='running' AND lease=?`)
          .bind(
            offset / SD_CHUNK_BYTES,
            bytes.slice(offset, offset + SD_CHUNK_BYTES),
            jobId,
            lease,
          ),
      );
    }
  }
  batch.push(
    db
      .prepare(`
        UPDATE sd_jobs
        SET status = 'done',lease='',remote_id='',retry_drive=?,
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
        WHERE id = ? AND status='running' AND lease=?
      `)
      .bind(
        gdCreds && !gdriveFileId ? now + 60000 : 0,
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
        lease,
      ),
  );
  const result = await db.batch(batch);
  if (!result.at(-1)?.meta.changes) {
    if (cleanupToken)
      await Promise.allSettled([
        deleteGDriveFile(cleanupToken, gdriveFileId),
        deleteGDriveFile(cleanupToken, gdriveMetaId),
      ]);
    return { ok: false, status: 409, message: "任务已取消或过期" };
  }

  return {
    ok: true,
    status: 200,
    storage: storageBackend,
    gdriveFileId: gdriveFileId || undefined,
  };
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const db = env.DB;

  if (!db) {
    return noStoreJsonResponse({ status: "error", message: "Cloudflare D1 数据库未绑定" }, 503);
  }

  try {
    await ensureSdTables(db);
    const workerRow = await db
      .prepare(
        "SELECT session_token_hash,session_started_at,status FROM sd_worker WHERE id = 'main'",
      )
      .first<{ session_started_at: number; status: string; session_token_hash?: string }>();

    const authed = await verifyWorkerToken(request, env, workerRow?.session_token_hash || "");
    if (
      !authed ||
      (workerRow?.session_token_hash &&
        (Date.now() - workerRow.session_started_at > 24 * 3600000 ||
          ["offline", "error"].includes(workerRow.status)))
    ) {
      return noStoreJsonResponse({ status: "error", message: "Worker 通信令牌无效" }, 401);
    }

    const url = new URL(request.url);
    const jobId = (request.headers.get("X-SD-Job-Id") || url.searchParams.get("id") || "").trim();
    if (!jobId) {
      return noStoreJsonResponse({ status: "error", message: "缺少 X-SD-Job-Id" }, 400);
    }

    const lease = request.headers.get("X-SD-Lease") || "";
    if (!lease) return noStoreJsonResponse({ status: "error", message: "任务凭据已过期" }, 409);

    const rawBuffer = await request.arrayBuffer();
    const bytes = new Uint8Array(rawBuffer);
    const rawSeed = request.headers.get("X-SD-Seed");
    const actualSeed =
      rawSeed !== null && Number.isFinite(Number(rawSeed)) ? Math.floor(Number(rawSeed)) : null;

    const finalized = await finalizeRenderedJobImage({
      db,
      env,
      jobId,
      lease,
      bytes,
      mime: request.headers.get("X-SD-Mime") || request.headers.get("Content-Type") || "image/png",
      width: Number(request.headers.get("X-SD-Width")) || undefined,
      height: Number(request.headers.get("X-SD-Height")) || undefined,
      actualSeed,
      modelUsed: decodeHeaderSafe(request.headers.get("X-SD-Model") || ""),
      durationMs: Number(request.headers.get("X-SD-Duration-Ms")) || 0,
    });

    if (!finalized.ok) {
      return noStoreJsonResponse(
        { status: "error", message: finalized.message || "保存图片失败" },
        finalized.status,
      );
    }

    return noStoreJsonResponse({
      status: "ok",
      job_id: jobId,
      storage: finalized.storage,
      gdrive_file_id: finalized.gdriveFileId,
      image_url: `/api/sd-image?id=${encodeURIComponent(jobId)}`,
      size: bytes.byteLength,
    });
  } catch (err) {
    return noStoreJsonResponse({ status: "error", message: getErrorMessage(err) }, 500);
  }
};

// Drain at most one pending upload per poll. The retry timestamp doubles as a lock.
export async function retryDrive(
  db: D1Database,
  env: Env,
  root: string,
  secrets: Record<string, string>,
) {
  const creds = getGDriveCredentials(env, root, secrets);
  if (!creds) return;
  const now = Date.now();
  const job = await db
    .prepare(`UPDATE sd_jobs SET retry_drive=? WHERE id=(SELECT id FROM sd_jobs
    WHERE status='done' AND retry_drive>0 AND retry_drive<=? AND gdrive_file_id='' ORDER BY retry_drive LIMIT 1)
    RETURNING id,image_size,image_mime,prompt,negative_prompt,actual_seed,model_used,width,height,steps,cfg,sampler`)
    .bind(now + 300000, now)
    .first<{ id: string; image_size: number; image_mime: string }>();
  if (!job) return;
  const { accessToken } = await getGDriveAccessToken(creds);
  const { outputs: parentId } = await ensureGDriveStudioFolders(accessToken, creds.rootFolderId);
  const bytes = new Uint8Array(job.image_size);
  let pos = 0;
  for (let idx = 0; pos < bytes.length; idx++) {
    const row = await db
      .prepare("SELECT data FROM sd_image_blobs WHERE job_id=? AND chunk_index=?")
      .bind(job.id, idx)
      .first<{ data: unknown }>();
    const chunk = toUint8Array(row?.data);
    if (!chunk.length) return;
    bytes.set(chunk, pos);
    pos += chunk.length;
  }
  const file = await uploadGDriveMultipart({
    accessToken,
    parentId,
    name: job.id + mimeToExt(job.image_mime),
    mimeType: job.image_mime,
    bytes,
  });
  const meta = await uploadGDriveMultipart({
    accessToken,
    parentId,
    name: `${job.id}.json`,
    mimeType: "application/json",
    bytes: new TextEncoder().encode(JSON.stringify({ ...job, image_file_id: file.id })),
  }).catch(() => null);
  const result = await db.batch([
    db
      .prepare(
        "UPDATE sd_jobs SET gdrive_file_id=?,gdrive_meta_id=?,retry_drive=0 WHERE id=? AND retry_drive=?",
      )
      .bind(file.id, meta?.id || "", job.id, now + 300000),
    db
      .prepare(
        "DELETE FROM sd_image_blobs WHERE job_id=? AND EXISTS(SELECT 1 FROM sd_jobs WHERE id=? AND gdrive_file_id=?)",
      )
      .bind(job.id, job.id, file.id),
  ]);
  if (!result[0]?.meta.changes)
    await Promise.allSettled([
      deleteGDriveFile(accessToken, file.id),
      deleteGDriveFile(accessToken, meta?.id || ""),
    ]);
}

export async function removeStudioAsset(db: D1Database, env: Env, id: string) {
  const row = await db
    .prepare("SELECT gdrive_file_id,gdrive_meta_id FROM sd_jobs WHERE id=? AND archived=1")
    .bind(id)
    .first<{ gdrive_file_id: string; gdrive_meta_id: string }>();
  if (!row) return;
  if (row.gdrive_file_id) {
    const creds = getGDriveCredentials(env, "", await readSdSecrets(db));
    if (!creds) throw new Error("缺少 Drive 凭据");
    const { accessToken } = await getGDriveAccessToken(creds);
    await deleteGDriveFile(accessToken, row.gdrive_meta_id);
    await deleteGDriveFile(accessToken, row.gdrive_file_id);
  }
  await db.batch([
    db.prepare("DELETE FROM sd_image_blobs WHERE job_id=?").bind(id),
    db.prepare("DELETE FROM sd_jobs WHERE id=? AND archived=1").bind(id),
  ]);
}
