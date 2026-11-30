import type {
  PanChunkMeta,
  PanChunkUploadResponse,
  PanFileItem,
  PanListResponse,
  PanUploadResponse,
} from "../../shared/types";
import { ensurePanTables } from "../_lib/db";
import { type Env, getEnvString } from "../_lib/env";
import {
  getErrorMessage,
  jsonResponse,
  noContentOptions,
  noStoreJsonResponse,
  readJsonBody,
} from "../_lib/http";
import {
  buildPanCorsHeaders,
  ensureFolderHierarchy,
  recordPanApiKeyUsage,
  resolvePanAuth,
  sanitizeFolderPath,
} from "../_lib/pan-auth";
import {
  CF_D1_MAX_BYTES,
  type PanFileRow,
  deletePanFileRecord,
  generatePanId,
  normalizeCategory,
  normalizeVisibility,
  rowToPanItem,
  saveD1Blobs,
  uploadStreamToGitHub,
} from "../_lib/pan-storage";

export { CF_D1_CHUNK_BYTES, CF_D1_MAX_BYTES } from "../_lib/pan-storage";

const GH_SINGLE_MAX_BYTES = 90 * 1024 * 1024;

function decodeHeaderValue(raw: string | null): string {
  if (!raw) return "";
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

export const onRequestOptions: PagesFunction<Env> = async (context) => {
  const origin = context.request.headers.get("Origin");
  if (origin) {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers":
          "Content-Type, Authorization, Range, X-API-Key, X-Admin-Password, x-admin-key, X-Access-Pwd, X-GitHub-Token, X-File-Name, X-Pan-Visibility, X-Pan-Category, X-Pan-Note, X-Pan-Mime, X-Pan-Size, X-Pan-Folder, X-Pan-Overwrite, X-Pan-Storage-Tier",
        "Access-Control-Max-Age": "86400",
        Vary: "Origin",
      },
    });
  }
  return noContentOptions("GET, POST, PATCH, DELETE, OPTIONS");
};

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const db = context.env.DB;
  if (!db) {
    return noStoreJsonResponse(
      {
        status: "error",
        isAdmin: false,
        files: [],
        stats: { total: 0, publicCount: 0, privateCount: 0, totalBytes: 0, cfUsedBytes: 0 },
        message: "Cloudflare D1 数据库未绑定",
      } satisfies PanListResponse,
      503,
    );
  }

  const authCtx = await resolvePanAuth(context.env, context.request);
  const corsHeaders = buildPanCorsHeaders(context.request, authCtx);

  const hasApiKeyAttempt = Boolean(
    context.request.headers.get("X-API-Key") ||
      context.request.headers.get("Authorization") ||
      new URL(context.request.url).searchParams.get("api_key"),
  );

  if (hasApiKeyAttempt && !authCtx.authenticated) {
    return noStoreJsonResponse(
      {
        status: "error",
        isAdmin: false,
        files: [],
        stats: { total: 0, publicCount: 0, privateCount: 0, totalBytes: 0, cfUsedBytes: 0 },
        message: authCtx.authError || "鉴权失败",
      } satisfies PanListResponse,
      authCtx.authStatus || 401,
      corsHeaders,
    );
  }

  if (authCtx.authenticated && authCtx.keyRecord) {
    if (!authCtx.canRead) {
      return noStoreJsonResponse(
        {
          status: "error",
          isAdmin: false,
          files: [],
          stats: { total: 0, publicCount: 0, privateCount: 0, totalBytes: 0, cfUsedBytes: 0 },
          message: "该 API Key 无读取权限",
        } satisfies PanListResponse,
        403,
        corsHeaders,
      );
    }
    recordPanApiKeyUsage(context, authCtx);
  }

  const canViewPrivate = authCtx.isAdmin || (authCtx.authenticated && authCtx.canPrivate);
  const query = canViewPrivate
    ? "SELECT * FROM pan_files ORDER BY created_at DESC"
    : "SELECT * FROM pan_files WHERE visibility = 'public' ORDER BY created_at DESC";
  const folderQuery = canViewPrivate
    ? "SELECT visibility, path, created_at FROM pan_folders ORDER BY path ASC"
    : "SELECT visibility, path, created_at FROM pan_folders WHERE visibility = 'public' ORDER BY path ASC";

  const fetchListAndFolders = () =>
    Promise.all([
      db.prepare(query).all<PanFileRow>(),
      db.prepare(folderQuery).all<{ visibility: string; path: string; created_at: number }>(),
    ]);

  let fileRowsResult: PanFileRow[] = [];
  let folderRowsResult: { visibility: string; path: string; created_at: number }[] = [];
  try {
    const [filesResp, foldersResp] = await fetchListAndFolders();
    fileRowsResult = filesResp.results || [];
    folderRowsResult = foldersResp.results || [];
    if (fileRowsResult.length === 0 && folderRowsResult.length === 0) {
      await ensurePanTables(db);
      const [retryFiles, retryFolders] = await fetchListAndFolders();
      fileRowsResult = retryFiles.results || [];
      folderRowsResult = retryFolders.results || [];
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/no such (table|column)/i.test(msg)) {
      await ensurePanTables(db);
      const [retryFiles, retryFolders] = await fetchListAndFolders();
      fileRowsResult = retryFiles.results || [];
      folderRowsResult = retryFolders.results || [];
    } else {
      throw err;
    }
  }

  let files = fileRowsResult.map(rowToPanItem);
  let folders = folderRowsResult.map((row) => ({
    path: row.path,
    visibility: normalizeVisibility(row.visibility),
    created_at: Number(row.created_at) || 0,
  }));

  const url = new URL(context.request.url);
  const folderParam = url.searchParams.get("folder");
  if (folderParam !== null) {
    const parsedFolder = sanitizeFolderPath(folderParam);
    if (!parsedFolder.ok) {
      return noStoreJsonResponse(
        {
          status: "error",
          isAdmin: authCtx.isAdmin,
          files: [],
          folders: [],
          stats: { total: 0, publicCount: 0, privateCount: 0, totalBytes: 0, cfUsedBytes: 0 },
          message: parsedFolder.error,
        } satisfies PanListResponse,
        400,
        corsHeaders,
      );
    }
    files = files.filter((f) => (f.folder_path || "") === parsedFolder.path);
  }

  const visFilter = url.searchParams.get("visibility");
  if (visFilter === "public" || visFilter === "private") {
    files = files.filter((f) => f.visibility === visFilter);
    folders = folders.filter((f) => f.visibility === visFilter);
  }

  let publicCount = 0;
  let privateCount = 0;
  let totalBytes = 0;
  let cfUsedBytes = 0;

  for (const f of files) {
    if (f.visibility === "private") privateCount += 1;
    else publicCount += 1;
    totalBytes += f.size;
    if (f.storage_tier === "cf_d1") cfUsedBytes += f.size;
  }

  return noStoreJsonResponse(
    {
      status: "ok",
      isAdmin: authCtx.isAdmin,
      files,
      folders,
      stats: {
        total: files.length,
        publicCount,
        privateCount,
        totalBytes,
        cfUsedBytes,
      },
    } satisfies PanListResponse,
    200,
    corsHeaders,
  );
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const db = context.env.DB;
  if (!db) {
    return jsonResponse({ status: "error", error: "Cloudflare D1 数据库未绑定" }, 503);
  }
  await ensurePanTables(db);

  const url = new URL(context.request.url);
  const action = (url.searchParams.get("action") || "upload").toLowerCase();

  try {
    if (action === "mkdir") {
      const parsed = await readJsonBody<{
        path?: string;
        visibility?: string;
        password?: string;
      }>(context.request);
      if (!parsed.ok) {
        return jsonResponse({ status: "error", error: "请求体必须为 JSON" }, 400);
      }

      const body = parsed.data;
      const authCtx = await resolvePanAuth(context.env, context.request, body);
      const corsHeaders = buildPanCorsHeaders(context.request, authCtx);

      if (authCtx.providedCredentials && !authCtx.authenticated) {
        return jsonResponse(
          { status: "error", error: authCtx.authError || "鉴权失败" },
          authCtx.authStatus || 401,
          corsHeaders,
        );
      }
      if (authCtx.authenticated && authCtx.keyRecord && !authCtx.canWrite) {
        return jsonResponse({ status: "error", error: "该 API Key 无写入权限" }, 403, corsHeaders);
      }

      const visibility = normalizeVisibility(body.visibility);
      if (visibility === "private" && !(authCtx.authenticated && authCtx.canPrivate)) {
        return jsonResponse(
          { status: "error", error: "创建私密文件夹需要管理密码或带私密权限的 API Key" },
          authCtx.authenticated ? 403 : 401,
          corsHeaders,
        );
      }

      const folderParsed = sanitizeFolderPath(body.path);
      if (!folderParsed.ok || !folderParsed.path) {
        return jsonResponse(
          { status: "error", error: folderParsed.ok ? "文件夹名称不能为空" : folderParsed.error },
          400,
          corsHeaders,
        );
      }

      const now = Date.now();
      await ensureFolderHierarchy(db, visibility, folderParsed.path, now);
      recordPanApiKeyUsage(context, authCtx);

      return jsonResponse(
        {
          status: "ok",
          folder: {
            path: folderParsed.path,
            visibility,
            created_at: now,
          },
        },
        201,
        corsHeaders,
      );
    }

    if (action === "batch") {
      const parsed = await readJsonBody<{
        op?: string;
        file_ids?: string[];
        folders?: Array<{ path?: string; visibility?: string }>;
        target_folder?: string;
        visibility?: string;
        password?: string;
      }>(context.request);
      if (!parsed.ok) {
        return jsonResponse({ status: "error", error: "请求体必须为 JSON" }, 400);
      }

      const body = parsed.data;
      const authCtx = await resolvePanAuth(context.env, context.request, body);
      const corsHeaders = buildPanCorsHeaders(context.request, authCtx);

      if (!authCtx.authenticated) {
        if (!authCtx.providedCredentials && !getEnvString(context.env, "ADMIN_PASSWORD")) {
          return jsonResponse(
            { status: "error", error: "服务端未配置 ADMIN_PASSWORD" },
            503,
            corsHeaders,
          );
        }
        return jsonResponse(
          { status: "error", error: authCtx.authError || "批量修改或删除需要管理密码或 API Key" },
          authCtx.authStatus || 401,
          corsHeaders,
        );
      }

      const op = (body.op || "").toLowerCase();
      if (op !== "move" && op !== "visibility" && op !== "delete") {
        return jsonResponse(
          { status: "error", error: "op 仅支持 move、visibility 或 delete" },
          400,
          corsHeaders,
        );
      }
      if (op === "delete" && authCtx.keyRecord && !authCtx.canDelete) {
        return jsonResponse({ status: "error", error: "该 API Key 无删除权限" }, 403, corsHeaders);
      }
      if (op !== "delete" && authCtx.keyRecord && !authCtx.canWrite) {
        return jsonResponse({ status: "error", error: "该 API Key 无编辑权限" }, 403, corsHeaders);
      }

      const fileIds = Array.isArray(body.file_ids)
        ? Array.from(new Set(body.file_ids.map((v) => String(v || "").trim()).filter(Boolean)))
        : [];
      const rawFolders = Array.isArray(body.folders) ? body.folders : [];
      const cleanFolders: Array<{ path: string; visibility: "public" | "private" | null }> = [];
      for (const f of rawFolders) {
        const sp = sanitizeFolderPath(f?.path);
        if (!sp.ok || !sp.path) {
          return jsonResponse(
            { status: "error", error: sp.ok ? "文件夹路径无效" : sp.error },
            400,
            corsHeaders,
          );
        }
        const vis = f?.visibility ? normalizeVisibility(f.visibility) : null;
        if (vis === "private" && !authCtx.canPrivate) {
          return jsonResponse(
            { status: "error", error: "该 API Key 无权操作私密目录" },
            403,
            corsHeaders,
          );
        }
        cleanFolders.push({ path: sp.path, visibility: vis });
      }

      if (fileIds.length === 0 && cleanFolders.length === 0) {
        return jsonResponse({ status: "error", error: "未选择任何文件或文件夹" }, 400, corsHeaders);
      }

      const now = Date.now();
      let affectedFiles = 0;
      let affectedFolders = 0;

      if (op === "move") {
        const targetParsed = sanitizeFolderPath(body.target_folder || "");
        if (!targetParsed.ok) {
          return jsonResponse({ status: "error", error: targetParsed.error }, 400, corsHeaders);
        }
        const targetFolder = targetParsed.path;

        // Validate folder self-nesting before applying
        for (const folder of cleanFolders) {
          const baseName = folder.path.split("/").pop() || folder.path;
          const destPath = targetFolder ? `${targetFolder}/${baseName}` : baseName;
          if (destPath.startsWith(`${folder.path}/`)) {
            return jsonResponse(
              { status: "error", error: `不能将目录 /${folder.path} 移动到其自身子目录下` },
              400,
              corsHeaders,
            );
          }
        }

        for (const id of fileIds) {
          const existing = await db
            .prepare("SELECT * FROM pan_files WHERE id = ?")
            .bind(id)
            .first<PanFileRow>();
          if (!existing) continue;
          if (existing.visibility === "private" && !authCtx.canPrivate) {
            return jsonResponse(
              { status: "error", error: "该 API Key 无权移动私密文件" },
              403,
              corsHeaders,
            );
          }
          if (targetFolder) {
            await ensureFolderHierarchy(
              db,
              normalizeVisibility(existing.visibility),
              targetFolder,
              now,
            );
          }
          await db
            .prepare("UPDATE pan_files SET folder_path = ?, updated_at = ? WHERE id = ?")
            .bind(targetFolder, now, id)
            .run();
          affectedFiles += 1;
        }

        for (const folder of cleanFolders) {
          const baseName = folder.path.split("/").pop() || folder.path;
          const destPath = targetFolder ? `${targetFolder}/${baseName}` : baseName;
          if (destPath === folder.path) continue;
          const visList: Array<"public" | "private"> = folder.visibility
            ? [folder.visibility]
            : authCtx.canPrivate
              ? ["public", "private"]
              : ["public"];

          for (const vis of visList) {
            const subFolders = await db
              .prepare(
                "SELECT path FROM pan_folders WHERE visibility = ? AND (path = ? OR path LIKE ?)",
              )
              .bind(vis, folder.path, `${folder.path}/%`)
              .all<{ path: string }>();
            const subFiles = await db
              .prepare(
                "SELECT id, folder_path FROM pan_files WHERE visibility = ? AND (folder_path = ? OR folder_path LIKE ?)",
              )
              .bind(vis, folder.path, `${folder.path}/%`)
              .all<{ id: string; folder_path: string }>();

            if ((subFolders.results?.length || 0) === 0 && (subFiles.results?.length || 0) === 0) {
              continue;
            }
            await ensureFolderHierarchy(db, vis, destPath, now);
            for (const sf of subFolders.results || []) {
              const suffix = sf.path.slice(folder.path.length);
              await ensureFolderHierarchy(db, vis, `${destPath}${suffix}`, now);
            }
            await db
              .prepare("DELETE FROM pan_folders WHERE visibility = ? AND (path = ? OR path LIKE ?)")
              .bind(vis, folder.path, `${folder.path}/%`)
              .run();
            for (const sf of subFiles.results || []) {
              const suffix = (sf.folder_path || "").slice(folder.path.length);
              await db
                .prepare("UPDATE pan_files SET folder_path = ?, updated_at = ? WHERE id = ?")
                .bind(`${destPath}${suffix}`, now, sf.id)
                .run();
              affectedFiles += 1;
            }
            affectedFolders += 1;
          }
        }
      } else if (op === "visibility") {
        const nextVis = normalizeVisibility(body.visibility);
        if (nextVis === "private" && !authCtx.canPrivate) {
          return jsonResponse(
            { status: "error", error: "该 API Key 无权设为私密" },
            403,
            corsHeaders,
          );
        }

        for (const id of fileIds) {
          const existing = await db
            .prepare("SELECT * FROM pan_files WHERE id = ?")
            .bind(id)
            .first<PanFileRow>();
          if (!existing) continue;
          if (existing.visibility === "private" && !authCtx.canPrivate) {
            return jsonResponse(
              { status: "error", error: "该 API Key 无权修改私密文件" },
              403,
              corsHeaders,
            );
          }
          if (existing.folder_path) {
            await ensureFolderHierarchy(db, nextVis, existing.folder_path, now);
          }
          await db
            .prepare("UPDATE pan_files SET visibility = ?, updated_at = ? WHERE id = ?")
            .bind(nextVis, now, id)
            .run();
          affectedFiles += 1;
        }

        for (const folder of cleanFolders) {
          const visList: Array<"public" | "private"> = folder.visibility
            ? [folder.visibility]
            : authCtx.canPrivate
              ? ["public", "private"]
              : ["public"];

          for (const vis of visList) {
            if (vis === nextVis) continue;
            const subFolders = await db
              .prepare(
                "SELECT path FROM pan_folders WHERE visibility = ? AND (path = ? OR path LIKE ?)",
              )
              .bind(vis, folder.path, `${folder.path}/%`)
              .all<{ path: string }>();
            const subFiles = await db
              .prepare(
                "SELECT id, folder_path FROM pan_files WHERE visibility = ? AND (folder_path = ? OR folder_path LIKE ?)",
              )
              .bind(vis, folder.path, `${folder.path}/%`)
              .all<{ id: string; folder_path: string }>();

            if ((subFolders.results?.length || 0) === 0 && (subFiles.results?.length || 0) === 0) {
              continue;
            }
            await ensureFolderHierarchy(db, nextVis, folder.path, now);
            for (const sf of subFolders.results || []) {
              await ensureFolderHierarchy(db, nextVis, sf.path, now);
            }
            await db
              .prepare("DELETE FROM pan_folders WHERE visibility = ? AND (path = ? OR path LIKE ?)")
              .bind(vis, folder.path, `${folder.path}/%`)
              .run();
            for (const sf of subFiles.results || []) {
              await db
                .prepare("UPDATE pan_files SET visibility = ?, updated_at = ? WHERE id = ?")
                .bind(nextVis, now, sf.id)
                .run();
              affectedFiles += 1;
            }
            affectedFolders += 1;
          }
        }
      } else {
        // op === "delete"
        for (const id of fileIds) {
          const existing = await db
            .prepare("SELECT * FROM pan_files WHERE id = ?")
            .bind(id)
            .first<PanFileRow>();
          if (!existing) continue;
          if (existing.visibility === "private" && !authCtx.canPrivate) {
            return jsonResponse(
              { status: "error", error: "该 API Key 无权删除私密文件" },
              403,
              corsHeaders,
            );
          }
          await deletePanFileRecord(db, context.env, existing, (p) => context.waitUntil(p));
          affectedFiles += 1;
        }

        for (const folder of cleanFolders) {
          const visList: Array<"public" | "private"> = folder.visibility
            ? [folder.visibility]
            : authCtx.canPrivate
              ? ["public", "private"]
              : ["public"];

          for (const vis of visList) {
            const containedFiles = await db
              .prepare(
                "SELECT * FROM pan_files WHERE visibility = ? AND (folder_path = ? OR folder_path LIKE ?)",
              )
              .bind(vis, folder.path, `${folder.path}/%`)
              .all<PanFileRow>();
            for (const fileRow of containedFiles.results || []) {
              await deletePanFileRecord(db, context.env, fileRow, (p) => context.waitUntil(p));
              affectedFiles += 1;
            }
            await db
              .prepare("DELETE FROM pan_folders WHERE visibility = ? AND (path = ? OR path LIKE ?)")
              .bind(vis, folder.path, `${folder.path}/%`)
              .run();
            affectedFolders += 1;
          }
        }
      }

      recordPanApiKeyUsage(context, authCtx);
      return jsonResponse({ status: "ok", affectedFiles, affectedFolders }, 200, corsHeaders);
    }

    if (action === "link") {
      const parsed = await readJsonBody<{
        name?: string;
        url?: string;
        size?: number;
        category?: string;
        visibility?: string;
        folder_path?: string;
        note?: string;
        password?: string;
      }>(context.request);
      if (!parsed.ok) {
        return jsonResponse({ status: "error", error: "请求体必须为 JSON" }, 400);
      }

      const body = parsed.data;
      const authCtx = await resolvePanAuth(context.env, context.request, body);
      const corsHeaders = buildPanCorsHeaders(context.request, authCtx);

      if (authCtx.providedCredentials && !authCtx.authenticated) {
        return jsonResponse(
          { status: "error", error: authCtx.authError || "鉴权失败" },
          authCtx.authStatus || 401,
          corsHeaders,
        );
      }
      if (authCtx.authenticated && authCtx.keyRecord && !authCtx.canWrite) {
        return jsonResponse({ status: "error", error: "该 API Key 无写入权限" }, 403, corsHeaders);
      }

      const linkUrl = (body.url || "").trim();
      if (!/^https?:\/\/\S+/i.test(linkUrl)) {
        return jsonResponse(
          { status: "error", error: "请输入有效的 http:// 或 https:// 外链地址" },
          400,
          corsHeaders,
        );
      }

      const visibility = normalizeVisibility(body.visibility);
      if (visibility === "private" && !(authCtx.authenticated && authCtx.canPrivate)) {
        return jsonResponse(
          { status: "error", error: "添加私密资源需要管理密码或带私密权限的 API Key" },
          authCtx.authenticated ? 403 : 401,
          corsHeaders,
        );
      }

      const folderParsed = sanitizeFolderPath(body.folder_path);
      if (!folderParsed.ok) {
        return jsonResponse({ status: "error", error: folderParsed.error }, 400, corsHeaders);
      }
      const folderPath = folderParsed.path;

      const name =
        (body.name || "").trim() || linkUrl.split("/").pop()?.split("?")[0] || "外链资源";
      const size = Math.max(0, Number(body.size) || 0);
      const mimeType = "application/octet-stream";
      const category = normalizeCategory(body.category, name, mimeType);
      const note = (body.note || "").trim().slice(0, 300);
      const id = generatePanId();
      const now = Date.now();

      if (folderPath) {
        await ensureFolderHierarchy(db, visibility, folderPath, now);
      }

      await db
        .prepare(`
          INSERT INTO pan_files
            (id, name, size, mime_type, category, visibility, storage_tier, folder_path, asset_url, asset_id, chunks_json, note, downloads, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'external_link', ?, ?, NULL, '[]', ?, 0, ?, ?)
        `)
        .bind(id, name, size, mimeType, category, visibility, folderPath, linkUrl, note, now, now)
        .run();

      recordPanApiKeyUsage(context, authCtx);
      const file = rowToPanItem({
        id,
        name,
        size,
        mime_type: mimeType,
        category,
        visibility,
        storage_tier: "external_link",
        folder_path: folderPath,
        asset_url: linkUrl,
        asset_id: null,
        chunks_json: "[]",
        note,
        downloads: 0,
        created_at: now,
        updated_at: now,
      });
      return jsonResponse({ status: "ok", file } satisfies PanUploadResponse, 201, corsHeaders);
    }

    if (action === "chunk") {
      const authCtx = await resolvePanAuth(context.env, context.request);
      const corsHeaders = buildPanCorsHeaders(context.request, authCtx);

      if (authCtx.providedCredentials && !authCtx.authenticated) {
        return jsonResponse(
          { status: "error", error: authCtx.authError || "鉴权失败" },
          authCtx.authStatus || 401,
          corsHeaders,
        );
      }
      if (authCtx.authenticated && authCtx.keyRecord && !authCtx.canWrite) {
        return jsonResponse({ status: "error", error: "该 API Key 无上传权限" }, 403, corsHeaders);
      }

      const visibility = normalizeVisibility(
        context.request.headers.get("X-Pan-Visibility") || url.searchParams.get("visibility"),
      );
      if (visibility === "private" && !(authCtx.authenticated && authCtx.canPrivate)) {
        return jsonResponse(
          { status: "error", error: "上传私密分片需要管理密码或带私密权限的 API Key" },
          authCtx.authenticated ? 403 : 401,
          corsHeaders,
        );
      }

      const token =
        context.request.headers.get("X-GitHub-Token") ||
        getEnvString(context.env, "GITHUB_MEDIA_TOKEN");
      if (!token) {
        return jsonResponse(
          { status: "error", error: "上传 >20MB 大文件需要服务端配置 GITHUB_MEDIA_TOKEN" },
          503,
          corsHeaders,
        );
      }

      const chunkIndex = Math.max(
        0,
        Number.parseInt(url.searchParams.get("index") || "0", 10) || 0,
      );
      const fileName =
        decodeHeaderValue(context.request.headers.get("X-File-Name")) ||
        url.searchParams.get("name") ||
        "chunk.bin";

      const uploaded = await uploadStreamToGitHub(
        token,
        `${fileName}.part${chunkIndex}`,
        "application/octet-stream",
        context.request.body,
      );

      recordPanApiKeyUsage(context, authCtx);
      const resp: PanChunkUploadResponse = {
        status: "ok",
        chunk: {
          index: chunkIndex,
          url: uploaded.url,
          asset_id: uploaded.assetId ?? undefined,
          size: uploaded.size,
        },
      };
      return jsonResponse(resp, 200, corsHeaders);
    }

    if (action === "commit_chunks") {
      const parsed = await readJsonBody<{
        name?: string;
        size?: number;
        mime_type?: string;
        category?: string;
        visibility?: string;
        folder_path?: string;
        note?: string;
        chunks?: PanChunkMeta[];
        password?: string;
      }>(context.request);
      if (!parsed.ok) {
        return jsonResponse({ status: "error", error: "请求体必须为 JSON" }, 400);
      }

      const body = parsed.data;
      const authCtx = await resolvePanAuth(context.env, context.request, body);
      const corsHeaders = buildPanCorsHeaders(context.request, authCtx);

      if (authCtx.providedCredentials && !authCtx.authenticated) {
        return jsonResponse(
          { status: "error", error: authCtx.authError || "鉴权失败" },
          authCtx.authStatus || 401,
          corsHeaders,
        );
      }
      if (authCtx.authenticated && authCtx.keyRecord && !authCtx.canWrite) {
        return jsonResponse({ status: "error", error: "该 API Key 无写入权限" }, 403, corsHeaders);
      }

      const visibility = normalizeVisibility(body.visibility);
      if (visibility === "private" && !(authCtx.authenticated && authCtx.canPrivate)) {
        return jsonResponse(
          { status: "error", error: "保存私密文件需要管理密码或带私密权限的 API Key" },
          authCtx.authenticated ? 403 : 401,
          corsHeaders,
        );
      }

      const folderParsed = sanitizeFolderPath(body.folder_path);
      if (!folderParsed.ok) {
        return jsonResponse({ status: "error", error: folderParsed.error }, 400, corsHeaders);
      }
      const folderPath = folderParsed.path;

      const chunks = Array.isArray(body.chunks) ? body.chunks : [];
      if (chunks.length === 0) {
        return jsonResponse({ status: "error", error: "缺少分片清单 chunks" }, 400, corsHeaders);
      }
      chunks.sort((a, b) => a.index - b.index);

      const name = (body.name || "").trim() || `file_${Date.now()}.bin`;
      const totalSize =
        Number(body.size) || chunks.reduce((sum, item) => sum + (Number(item.size) || 0), 0);
      const mimeType = (body.mime_type || "").trim() || "application/octet-stream";
      const category = normalizeCategory(body.category, name, mimeType);
      const note = (body.note || "").trim().slice(0, 300);
      const id = generatePanId();
      const now = Date.now();

      if (folderPath) {
        await ensureFolderHierarchy(db, visibility, folderPath, now);
      }

      await db
        .prepare(`
          INSERT INTO pan_files
            (id, name, size, mime_type, category, visibility, storage_tier, folder_path, asset_url, asset_id, chunks_json, note, downloads, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'gh_chunked', ?, '', NULL, ?, ?, 0, ?, ?)
        `)
        .bind(
          id,
          name,
          totalSize,
          mimeType,
          category,
          visibility,
          folderPath,
          JSON.stringify(chunks),
          note,
          now,
          now,
        )
        .run();

      recordPanApiKeyUsage(context, authCtx);
      const file = rowToPanItem({
        id,
        name,
        size: totalSize,
        mime_type: mimeType,
        category,
        visibility,
        storage_tier: "gh_chunked",
        folder_path: folderPath,
        asset_url: "",
        asset_id: null,
        chunks_json: JSON.stringify(chunks),
        note,
        downloads: 0,
        created_at: now,
        updated_at: now,
      });
      return jsonResponse({ status: "ok", file } satisfies PanUploadResponse, 201, corsHeaders);
    }

    // Default: action === "upload" (supports both multipart/form-data and raw binary stream)
    const contentTypeHeader = (context.request.headers.get("Content-Type") || "").toLowerCase();
    const isMultipart = contentTypeHeader.includes("multipart/form-data");

    let formData: FormData | null = null;
    let formFile: File | null = null;
    let bodyAuthFields: Record<string, unknown> | null = null;

    if (isMultipart) {
      formData = await context.request.formData();
      const candidate = formData.get("file") as unknown;
      if (
        typeof candidate !== "object" ||
        candidate === null ||
        typeof (candidate as File).arrayBuffer !== "function"
      ) {
        return jsonResponse(
          { status: "error", error: "multipart/form-data 请求必须包含 file 字段" },
          400,
        );
      }
      formFile = candidate as File;
      const pwdVal = formData.get("password") ?? formData.get("pwd");
      if (typeof pwdVal === "string" && pwdVal.trim()) {
        bodyAuthFields = { password: pwdVal.trim() };
      }
    }

    const authCtx = await resolvePanAuth(context.env, context.request, bodyAuthFields);
    const corsHeaders = buildPanCorsHeaders(context.request, authCtx);

    if (authCtx.providedCredentials && !authCtx.authenticated) {
      return jsonResponse(
        { status: "error", error: authCtx.authError || "鉴权失败" },
        authCtx.authStatus || 401,
        corsHeaders,
      );
    }
    if (authCtx.authenticated && authCtx.keyRecord && !authCtx.canWrite) {
      return jsonResponse({ status: "error", error: "该 API Key 无上传权限" }, 403, corsHeaders);
    }

    const readFormText = (key: string): string => {
      if (!formData) return "";
      const v = formData.get(key);
      return typeof v === "string" ? v.trim() : "";
    };

    const visibility = normalizeVisibility(
      readFormText("visibility") ||
        context.request.headers.get("X-Pan-Visibility") ||
        url.searchParams.get("visibility"),
    );

    if (visibility === "private" && !(authCtx.authenticated && authCtx.canPrivate)) {
      return jsonResponse(
        { status: "error", error: "上传私密文件需要管理密码或带私密权限的 API Key" },
        authCtx.authenticated ? 403 : 401,
        corsHeaders,
      );
    }

    const folderParsed = sanitizeFolderPath(
      readFormText("folder_path") ||
        readFormText("folder") ||
        decodeHeaderValue(context.request.headers.get("X-Pan-Folder")) ||
        url.searchParams.get("folder") ||
        url.searchParams.get("folder_path"),
    );
    if (!folderParsed.ok) {
      return jsonResponse({ status: "error", error: folderParsed.error }, 400, corsHeaders);
    }
    const folderPath = folderParsed.path;

    const overwriteFlag =
      readFormText("overwrite") === "1" ||
      readFormText("overwrite") === "true" ||
      context.request.headers.get("X-Pan-Overwrite") === "1" ||
      url.searchParams.get("overwrite") === "1";

    if (overwriteFlag && !(authCtx.authenticated && authCtx.canDelete)) {
      return jsonResponse(
        { status: "error", error: "同名覆盖需要管理员密码或具备删除权限的 API Key" },
        authCtx.authenticated ? 403 : 401,
        corsHeaders,
      );
    }

    const fileName =
      readFormText("name") ||
      (formFile ? formFile.name : "") ||
      decodeHeaderValue(context.request.headers.get("X-File-Name")) ||
      url.searchParams.get("name") ||
      `file_${Date.now()}.bin`;

    const mimeType =
      readFormText("mime_type") ||
      (formFile?.type ? formFile.type : "") ||
      decodeHeaderValue(context.request.headers.get("X-Pan-Mime")) ||
      (!isMultipart ? context.request.headers.get("Content-Type") || "" : "") ||
      "application/octet-stream";

    const category = normalizeCategory(
      readFormText("category") || decodeHeaderValue(context.request.headers.get("X-Pan-Category")),
      fileName,
      mimeType,
    );

    const note = (
      readFormText("note") || decodeHeaderValue(context.request.headers.get("X-Pan-Note"))
    ).slice(0, 300);

    const rawRequestedTier = (
      readFormText("storage_tier") ||
      decodeHeaderValue(context.request.headers.get("X-Pan-Storage-Tier")) ||
      url.searchParams.get("storage_tier") ||
      ""
    ).toLowerCase();

    if (rawRequestedTier && !["auto", "cf_d1", "gh_single"].includes(rawRequestedTier)) {
      return jsonResponse(
        {
          status: "error",
          error: "storage_tier 仅支持 auto、cf_d1 或 gh_single（分片请走 chunk 接口）",
        },
        400,
        corsHeaders,
      );
    }

    const requestedTier = (rawRequestedTier || "auto") as "auto" | "cf_d1" | "gh_single";
    if (requestedTier !== "auto" && !(authCtx.authenticated && authCtx.isAdmin)) {
      return jsonResponse(
        { status: "error", error: "仅管理员可指定上传储存方式" },
        authCtx.authenticated ? 403 : 401,
        corsHeaders,
      );
    }

    const declaredSize = formFile
      ? formFile.size
      : Number.parseInt(
          context.request.headers.get("X-Pan-Size") ||
            context.request.headers.get("Content-Length") ||
            "0",
          10,
        ) || 0;

    if (requestedTier === "cf_d1" && declaredSize > CF_D1_MAX_BYTES) {
      return jsonResponse(
        {
          status: "error",
          error: "CF D1 边缘库单文件上限 20MB，请选择 GitHub 直传或分片存储",
        },
        413,
        corsHeaders,
      );
    }

    if (requestedTier === "gh_single" && declaredSize > GH_SINGLE_MAX_BYTES) {
      return jsonResponse(
        {
          status: "error",
          error: "GitHub 直传单文件上限 90MB，请使用分片上传",
        },
        413,
        corsHeaders,
      );
    }

    if (overwriteFlag) {
      const existing = await db
        .prepare("SELECT * FROM pan_files WHERE visibility = ? AND folder_path = ? AND name = ?")
        .bind(visibility, folderPath, fileName)
        .first<PanFileRow>();
      if (existing) {
        await deletePanFileRecord(db, context.env, existing, (p) => context.waitUntil(p));
      }
    }

    const id = generatePanId();
    const now = Date.now();
    if (folderPath) {
      await ensureFolderHierarchy(db, visibility, folderPath, now);
    }

    const useD1 =
      requestedTier === "cf_d1" || (requestedTier === "auto" && declaredSize <= CF_D1_MAX_BYTES);

    // Cloudflare D1 chunked blob storage (<= 20 MB)
    if (useD1) {
      const buf = formFile ? await formFile.arrayBuffer() : await context.request.arrayBuffer();
      const actualSize = buf.byteLength;
      if (actualSize > CF_D1_MAX_BYTES) {
        return jsonResponse(
          { status: "error", error: "文件超过 20MB，请携带 X-Pan-Size 头走 GitHub 直传通道" },
          413,
          corsHeaders,
        );
      }

      await saveD1Blobs(db, id, new Uint8Array(buf));

      await db
        .prepare(`
          INSERT INTO pan_files
            (id, name, size, mime_type, category, visibility, storage_tier, folder_path, asset_url, asset_id, chunks_json, note, downloads, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'cf_d1', ?, '', NULL, '[]', ?, 0, ?, ?)
        `)
        .bind(id, fileName, actualSize, mimeType, category, visibility, folderPath, note, now, now)
        .run();

      recordPanApiKeyUsage(context, authCtx);
      const file: PanFileItem = rowToPanItem({
        id,
        name: fileName,
        size: actualSize,
        mime_type: mimeType,
        category,
        visibility,
        storage_tier: "cf_d1",
        folder_path: folderPath,
        asset_url: "",
        asset_id: null,
        chunks_json: "[]",
        note,
        downloads: 0,
        created_at: now,
        updated_at: now,
      });
      return jsonResponse({ status: "ok", file } satisfies PanUploadResponse, 201, corsHeaders);
    }

    // Stream directly to GitHub Releases v_pan
    const token =
      context.request.headers.get("X-GitHub-Token") ||
      getEnvString(context.env, "GITHUB_MEDIA_TOKEN");
    if (!token) {
      return jsonResponse(
        { status: "error", error: "上传至 GitHub Releases 需要服务端配置 GITHUB_MEDIA_TOKEN" },
        503,
        corsHeaders,
      );
    }

    const uploadBody = formFile ? formFile.stream() : context.request.body;
    const uploaded = await uploadStreamToGitHub(token, fileName, mimeType, uploadBody);
    const finalSize = uploaded.size || declaredSize;

    await db
      .prepare(`
        INSERT INTO pan_files
          (id, name, size, mime_type, category, visibility, storage_tier, folder_path, asset_url, asset_id, chunks_json, note, downloads, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'gh_single', ?, ?, ?, '[]', ?, 0, ?, ?)
      `)
      .bind(
        id,
        fileName,
        finalSize,
        mimeType,
        category,
        visibility,
        folderPath,
        uploaded.url,
        uploaded.assetId,
        note,
        now,
        now,
      )
      .run();

    recordPanApiKeyUsage(context, authCtx);
    const file: PanFileItem = rowToPanItem({
      id,
      name: fileName,
      size: finalSize,
      mime_type: mimeType,
      category,
      visibility,
      storage_tier: "gh_single",
      folder_path: folderPath,
      asset_url: uploaded.url,
      asset_id: uploaded.assetId,
      chunks_json: "[]",
      note,
      downloads: 0,
      created_at: now,
      updated_at: now,
    });
    return jsonResponse({ status: "ok", file } satisfies PanUploadResponse, 201, corsHeaders);
  } catch (err) {
    return jsonResponse({ status: "error", error: getErrorMessage(err) }, 500);
  }
};

export const onRequestPatch: PagesFunction<Env> = async (context) => {
  const db = context.env.DB;
  if (!db) {
    return jsonResponse({ status: "error", error: "Cloudflare D1 数据库未绑定" }, 503);
  }
  await ensurePanTables(db);

  const parsed = await readJsonBody<{
    action?: string;
    old_path?: string;
    new_path?: string;
    id?: string;
    name?: string;
    category?: string;
    visibility?: string;
    folder_path?: string;
    note?: string;
    password?: string;
  }>(context.request);
  if (!parsed.ok) {
    return jsonResponse({ status: "error", error: "请求体必须为 JSON" }, 400);
  }

  const body = parsed.data;
  const authCtx = await resolvePanAuth(context.env, context.request, body);
  const corsHeaders = buildPanCorsHeaders(context.request, authCtx);

  if (!authCtx.authenticated) {
    if (!authCtx.providedCredentials && !getEnvString(context.env, "ADMIN_PASSWORD")) {
      return jsonResponse(
        { status: "error", error: "服务端未配置 ADMIN_PASSWORD" },
        503,
        corsHeaders,
      );
    }
    return jsonResponse(
      { status: "error", error: authCtx.authError || "编辑文件需要管理密码或 API Key" },
      authCtx.authStatus || 401,
      corsHeaders,
    );
  }
  if (authCtx.keyRecord && !authCtx.canWrite) {
    return jsonResponse({ status: "error", error: "该 API Key 无编辑权限" }, 403, corsHeaders);
  }

  const patchUrl = new URL(context.request.url);
  const patchAction = (patchUrl.searchParams.get("action") || body.action || "").toLowerCase();
  if (patchAction === "rename_folder") {
    const oldParsed = sanitizeFolderPath(body.old_path);
    const newParsed = sanitizeFolderPath(body.new_path);
    if (!oldParsed.ok || !oldParsed.path) {
      return jsonResponse(
        { status: "error", error: oldParsed.ok ? "原目录路径不能为空" : oldParsed.error },
        400,
        corsHeaders,
      );
    }
    if (!newParsed.ok || !newParsed.path) {
      return jsonResponse(
        { status: "error", error: newParsed.ok ? "新目录路径不能为空" : newParsed.error },
        400,
        corsHeaders,
      );
    }
    const oldPath = oldParsed.path;
    const newPath = newParsed.path;
    if (oldPath === newPath) {
      return jsonResponse({ status: "error", error: "新目录路径与原目录相同" }, 400, corsHeaders);
    }
    if (newPath.startsWith(`${oldPath}/`)) {
      return jsonResponse(
        { status: "error", error: "不能将目录移动到自身子目录下" },
        400,
        corsHeaders,
      );
    }

    const visFilter = body.visibility ? normalizeVisibility(body.visibility) : null;
    if (visFilter === "private" && !authCtx.canPrivate) {
      return jsonResponse(
        { status: "error", error: "该 API Key 无权修改私密目录" },
        403,
        corsHeaders,
      );
    }

    const visList: Array<"public" | "private"> = visFilter
      ? [visFilter]
      : authCtx.canPrivate
        ? ["public", "private"]
        : ["public"];

    const now = Date.now();
    for (const vis of visList) {
      const subFolders = await db
        .prepare("SELECT path FROM pan_folders WHERE visibility = ? AND (path = ? OR path LIKE ?)")
        .bind(vis, oldPath, `${oldPath}/%`)
        .all<{ path: string }>();

      const subFiles = await db
        .prepare(
          "SELECT id, folder_path FROM pan_files WHERE visibility = ? AND (folder_path = ? OR folder_path LIKE ?)",
        )
        .bind(vis, oldPath, `${oldPath}/%`)
        .all<{ id: string; folder_path: string }>();

      if ((subFolders.results?.length || 0) === 0 && (subFiles.results?.length || 0) === 0) {
        continue;
      }

      await ensureFolderHierarchy(db, vis, newPath, now);

      for (const f of subFolders.results || []) {
        const suffix = f.path.slice(oldPath.length);
        const mappedPath = `${newPath}${suffix}`;
        await ensureFolderHierarchy(db, vis, mappedPath, now);
      }

      await db
        .prepare("DELETE FROM pan_folders WHERE visibility = ? AND (path = ? OR path LIKE ?)")
        .bind(vis, oldPath, `${oldPath}/%`)
        .run();

      for (const file of subFiles.results || []) {
        const suffix = (file.folder_path || "").slice(oldPath.length);
        const mappedFolder = `${newPath}${suffix}`;
        await db
          .prepare("UPDATE pan_files SET folder_path = ?, updated_at = ? WHERE id = ?")
          .bind(mappedFolder, now, file.id)
          .run();
      }
    }

    recordPanApiKeyUsage(context, authCtx);
    return jsonResponse(
      {
        status: "ok",
        folder: {
          path: newPath,
          visibility: visFilter || "public",
          created_at: now,
        },
      },
      200,
      corsHeaders,
    );
  }

  const id = (body.id || "").trim();
  if (!id) {
    return jsonResponse({ status: "error", error: "缺少文件 id" }, 400, corsHeaders);
  }

  const existing = await db
    .prepare("SELECT * FROM pan_files WHERE id = ?")
    .bind(id)
    .first<PanFileRow>();
  if (!existing) {
    return jsonResponse({ status: "error", error: "文件不存在" }, 404, corsHeaders);
  }

  const nextName = (body.name || "").trim() || existing.name;
  const nextCategory = body.category
    ? normalizeCategory(body.category, nextName, existing.mime_type)
    : normalizeCategory(existing.category, nextName, existing.mime_type);
  const nextVisibility = body.visibility
    ? normalizeVisibility(body.visibility)
    : normalizeVisibility(existing.visibility);

  if ((existing.visibility === "private" || nextVisibility === "private") && !authCtx.canPrivate) {
    return jsonResponse(
      { status: "error", error: "该 API Key 无权修改或设为私密文件" },
      403,
      corsHeaders,
    );
  }

  let nextFolder = existing.folder_path || "";
  if (typeof body.folder_path === "string") {
    const folderParsed = sanitizeFolderPath(body.folder_path);
    if (!folderParsed.ok) {
      return jsonResponse({ status: "error", error: folderParsed.error }, 400, corsHeaders);
    }
    nextFolder = folderParsed.path;
  }

  const nextNote = typeof body.note === "string" ? body.note.trim().slice(0, 300) : existing.note;
  const now = Date.now();

  if (nextFolder) {
    await ensureFolderHierarchy(db, nextVisibility, nextFolder, now);
  }

  await db
    .prepare(
      "UPDATE pan_files SET name = ?, category = ?, visibility = ?, folder_path = ?, note = ?, updated_at = ? WHERE id = ?",
    )
    .bind(nextName, nextCategory, nextVisibility, nextFolder, nextNote, now, id)
    .run();

  recordPanApiKeyUsage(context, authCtx);
  const updated = rowToPanItem({
    ...existing,
    name: nextName,
    category: nextCategory,
    visibility: nextVisibility,
    folder_path: nextFolder,
    note: nextNote,
    updated_at: now,
  });

  return jsonResponse(
    { status: "ok", file: updated } satisfies PanUploadResponse,
    200,
    corsHeaders,
  );
};

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const db = context.env.DB;
  if (!db) {
    return jsonResponse({ status: "error", error: "Cloudflare D1 数据库未绑定" }, 503);
  }
  await ensurePanTables(db);

  const authCtx = await resolvePanAuth(context.env, context.request);
  const corsHeaders = buildPanCorsHeaders(context.request, authCtx);

  if (!authCtx.authenticated) {
    if (!authCtx.providedCredentials && !getEnvString(context.env, "ADMIN_PASSWORD")) {
      return jsonResponse(
        { status: "error", error: "服务端未配置 ADMIN_PASSWORD" },
        503,
        corsHeaders,
      );
    }
    return jsonResponse(
      { status: "error", error: authCtx.authError || "删除文件需要管理密码或 API Key" },
      authCtx.authStatus || 401,
      corsHeaders,
    );
  }
  if (authCtx.keyRecord && !authCtx.canDelete) {
    return jsonResponse({ status: "error", error: "该 API Key 无删除权限" }, 403, corsHeaders);
  }

  const url = new URL(context.request.url);
  const folderParam = url.searchParams.get("folder");
  if (folderParam !== null) {
    const folderParsed = sanitizeFolderPath(folderParam);
    if (!folderParsed.ok || !folderParsed.path) {
      return jsonResponse(
        { status: "error", error: folderParsed.ok ? "缺少目录路径" : folderParsed.error },
        400,
        corsHeaders,
      );
    }
    const targetPath = folderParsed.path;
    const visParam = url.searchParams.get("visibility");
    const visFilter = visParam ? normalizeVisibility(visParam) : null;
    if (visFilter === "private" && !authCtx.canPrivate) {
      return jsonResponse(
        { status: "error", error: "该 API Key 无权删除私密目录" },
        403,
        corsHeaders,
      );
    }

    const visList: Array<"public" | "private"> = visFilter
      ? [visFilter]
      : authCtx.canPrivate
        ? ["public", "private"]
        : ["public"];

    let deletedFiles = 0;
    for (const vis of visList) {
      const containedFiles = await db
        .prepare(
          "SELECT * FROM pan_files WHERE visibility = ? AND (folder_path = ? OR folder_path LIKE ?)",
        )
        .bind(vis, targetPath, `${targetPath}/%`)
        .all<PanFileRow>();

      for (const fileRow of containedFiles.results || []) {
        await deletePanFileRecord(db, context.env, fileRow, (p) => context.waitUntil(p));
        deletedFiles += 1;
      }

      await db
        .prepare("DELETE FROM pan_folders WHERE visibility = ? AND (path = ? OR path LIKE ?)")
        .bind(vis, targetPath, `${targetPath}/%`)
        .run();
    }

    recordPanApiKeyUsage(context, authCtx);
    return jsonResponse({ status: "ok", folder: targetPath, deletedFiles }, 200, corsHeaders);
  }

  const id = (url.searchParams.get("id") || "").trim();
  if (!id) {
    return jsonResponse({ status: "error", error: "缺少文件 id" }, 400, corsHeaders);
  }

  const existing = await db
    .prepare("SELECT * FROM pan_files WHERE id = ?")
    .bind(id)
    .first<PanFileRow>();
  if (!existing) {
    return jsonResponse({ status: "error", error: "文件不存在或已删除" }, 404, corsHeaders);
  }

  if (existing.visibility === "private" && !authCtx.canPrivate) {
    return jsonResponse(
      { status: "error", error: "该 API Key 无权删除私密文件" },
      403,
      corsHeaders,
    );
  }

  await deletePanFileRecord(db, context.env, existing, (p) => context.waitUntil(p));
  recordPanApiKeyUsage(context, authCtx);

  return jsonResponse({ status: "ok", id }, 200, corsHeaders);
};
