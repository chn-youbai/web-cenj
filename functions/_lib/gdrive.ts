/**
 * Google Drive API v3 客户端（Cloudflare Pages Functions 边缘运行时）
 * - 使用 OAuth 2.0 Refresh Token 自动换取短期 Access Token（Isolate 级缓存 50 分钟）
 * - 自动解析/创建 web-cenj-studio 目录树（models/checkpoints, models/loras, models/vae, outputs, workflows）
 * - 支持成品图与元数据 multipart 上传、零拷贝流式读取与删除
 */
import type { SdGDriveFileItem, SdGDriveFolders } from "../../shared/types";
import { type Env, getEnvString } from "./env";

export const DEFAULT_GDRIVE_ROOT_FOLDER_ID = "18oXBRnjmOtS7Tf3LISlf0vsFBIVFHwkk";

const OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3";
const FOLDER_MIME = "application/vnd.google-apps.folder";

export type GDriveCredentials =
  | {
      mode: "bridge";
      bridgeUrl: string;
      bridgeSecret: string;
      rootFolderId: string;
    }
  | {
      mode: "oauth";
      clientId: string;
      clientSecret: string;
      refreshToken: string;
      rootFolderId: string;
    };

export function getGDriveCredentials(
  env: Env,
  configRootId = "",
  d1Secrets: Record<string, string> = {},
): GDriveCredentials | null {
  const envRootId = getEnvString(env, "GDRIVE_ROOT_FOLDER_ID");
  const rootFolderId = configRootId.trim() || envRootId || DEFAULT_GDRIVE_ROOT_FOLDER_ID;

  // 1. 优先支持 Apps Script 15 行令牌桥（免 GCP OAuth、永不过期、手机友好）
  const bridgeUrl = (d1Secrets.gdrive_bridge_url || getEnvString(env, "GDRIVE_BRIDGE_URL")).trim();
  const bridgeSecret = (
    d1Secrets.gdrive_bridge_secret || getEnvString(env, "GDRIVE_BRIDGE_SECRET")
  ).trim();
  if (bridgeUrl && bridgeSecret && /^https:\/\/script\.google\.com\/macros\//i.test(bridgeUrl)) {
    return { mode: "bridge", bridgeUrl, bridgeSecret, rootFolderId };
  }

  // 2. 回退标准 OAuth 2.0 Refresh Token 模式
  const clientId = (d1Secrets.gdrive_client_id || getEnvString(env, "GDRIVE_CLIENT_ID")).trim();
  const clientSecret = (
    d1Secrets.gdrive_client_secret || getEnvString(env, "GDRIVE_CLIENT_SECRET")
  ).trim();
  const refreshToken = (
    d1Secrets.gdrive_refresh_token || getEnvString(env, "GDRIVE_REFRESH_TOKEN")
  ).trim();
  if (clientId && clientSecret && refreshToken) {
    return { mode: "oauth", clientId, clientSecret, refreshToken, rootFolderId };
  }

  return null;
}

interface CachedToken {
  cacheKey: string;
  accessToken: string;
  expiresAt: number;
}

let cachedToken: CachedToken | null = null;
const folderCache = new Map<string, SdGDriveFolders>();

export function clearGDriveCaches(): void {
  cachedToken = null;
  folderCache.clear();
}

export async function getGDriveAccessToken(
  creds: GDriveCredentials,
): Promise<{ accessToken: string; expiresInSec: number }> {
  const now = Date.now();
  const cacheKey =
    creds.mode === "bridge"
      ? `bridge:${creds.bridgeUrl}:${creds.bridgeSecret.slice(-6)}`
      : `oauth:${creds.clientId}:${creds.refreshToken.slice(-8)}`;

  if (cachedToken && cachedToken.cacheKey === cacheKey && cachedToken.expiresAt - now > 120_000) {
    return {
      accessToken: cachedToken.accessToken,
      expiresInSec: Math.max(60, Math.floor((cachedToken.expiresAt - now) / 1000)),
    };
  }

  if (creds.mode === "bridge") {
    const parseBridgeResponse = async (resp: Response) => {
      const text = await resp.text();
      let data: Record<string, unknown> = {};
      try {
        data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        // non-json response (e.g., Google Access Denied or doPost-not-found HTML)
      }
      return { status: resp.status, ok: resp.ok, data, text };
    };

    const u = new URL(creds.bridgeUrl);
    let res = await parseBridgeResponse(
      await fetch(u.toString(), {
        method: "POST",
        body: new URLSearchParams({ secret: creds.bridgeSecret }).toString(),
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        redirect: "follow",
      }),
    );

    // 兼容旧版仅部署了 doGet(e) 的 Apps Script（POST 返回 405 或非 JSON 错误页时自动回退 GET）
    const isExplicitAuthFail = res.data.ok === false && res.data.error === "unauthorized";
    const postSucceeded =
      res.ok && res.data.ok === true && typeof res.data.access_token === "string";
    if (!postSucceeded && !isExplicitAuthFail && res.status !== 401 && res.status !== 403) {
      const getUrl = new URL(creds.bridgeUrl);
      getUrl.searchParams.set("secret", creds.bridgeSecret);
      const fallbackRes = await parseBridgeResponse(
        await fetch(getUrl.toString(), {
          method: "GET",
          headers: { Accept: "application/json" },
          redirect: "follow",
        }),
      );
      if (
        (fallbackRes.ok &&
          fallbackRes.data.ok === true &&
          typeof fallbackRes.data.access_token === "string") ||
        fallbackRes.data.error
      ) {
        res = fallbackRes;
      }
    }

    if (!res.ok || res.data.ok !== true || typeof res.data.access_token !== "string") {
      const errDetail =
        (typeof res.data.error === "string" && res.data.error) ||
        (res.status === 401 || res.status === 403
          ? `Apps Script 返回 HTTP ${res.status}（请在 script.google.com 确认「谁可以访问」为「任何人 / Anyone」）`
          : `Apps Script 返回 HTTP ${res.status}（请确认部署权限为「任何人 / Anyone」且密钥一致）`);
      throw new Error(`Google Drive 令牌桥获取失败: ${errDetail}`);
    }
    const expiresIn = Math.max(300, Number(res.data.expires_in) || 3300);
    cachedToken = {
      cacheKey,
      accessToken: res.data.access_token,
      expiresAt: now + expiresIn * 1000,
    };
    return { accessToken: res.data.access_token, expiresInSec: expiresIn };
  }

  const form = new URLSearchParams({
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    refresh_token: creds.refreshToken,
    grant_type: "refresh_token",
  });

  const resp = await fetch(OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });

  const text = await resp.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    // ignore
  }

  if (!resp.ok || typeof data.access_token !== "string") {
    const errDetail =
      (typeof data.error_description === "string" && data.error_description) ||
      (typeof data.error === "string" && data.error) ||
      `HTTP ${resp.status}`;
    throw new Error(`Google Drive OAuth 换取令牌失败: ${errDetail}`);
  }

  const expiresIn = Math.max(300, Number(data.expires_in) || 3600);
  cachedToken = {
    cacheKey,
    accessToken: data.access_token,
    expiresAt: now + expiresIn * 1000,
  };
  return { accessToken: data.access_token, expiresInSec: expiresIn };
}

async function driveJsonFetch<T>(
  accessToken: string,
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const resp = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
      ...(init.headers || {}),
    },
  });

  const text = await resp.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    // ignore
  }

  if (!resp.ok) {
    const errObj =
      data && typeof data === "object" && "error" in data
        ? (data as { error?: { message?: string } }).error
        : undefined;
    throw new Error(errObj?.message || `Google Drive API HTTP ${resp.status}`);
  }
  return data as T;
}

async function findOrCreateFolder(
  accessToken: string,
  name: string,
  parentId?: string,
): Promise<string> {
  const safeName = name.replace(/'/g, "\\'");
  const parentClause = parentId ? ` and '${parentId}' in parents` : "";
  const q = `mimeType = '${FOLDER_MIME}' and name = '${safeName}' and trashed = false${parentClause}`;
  const listUrl = `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1`;

  const found = await driveJsonFetch<{ files?: Array<{ id: string; name: string }> }>(
    accessToken,
    listUrl,
  );
  const existing = found.files?.[0];
  if (existing?.id) {
    return existing.id;
  }

  const created = await driveJsonFetch<{ id: string }>(
    accessToken,
    `${DRIVE_API_BASE}/files?fields=id`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        mimeType: FOLDER_MIME,
        ...(parentId ? { parents: [parentId] } : {}),
      }),
    },
  );
  if (!created.id) {
    throw new Error(`创建 Google Drive 目录 ${name} 失败`);
  }
  return created.id;
}

export async function ensureGDriveStudioFolders(
  accessToken: string,
  rootFolderId?: string,
): Promise<SdGDriveFolders> {
  const cacheKey = rootFolderId?.trim() || "auto:web-cenj-studio";
  const cached = folderCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const root = rootFolderId?.trim() || (await findOrCreateFolder(accessToken, "web-cenj-studio"));
  const [models, outputs, workflows] = await Promise.all([
    findOrCreateFolder(accessToken, "models", root),
    findOrCreateFolder(accessToken, "outputs", root),
    findOrCreateFolder(accessToken, "workflows", root),
  ]);
  const [checkpoints, loras, vae, controlnet] = await Promise.all([
    findOrCreateFolder(accessToken, "checkpoints", models),
    findOrCreateFolder(accessToken, "loras", models),
    findOrCreateFolder(accessToken, "vae", models),
    findOrCreateFolder(accessToken, "controlnet", models),
  ]);

  const folders: SdGDriveFolders = {
    root,
    models,
    checkpoints,
    loras,
    vae,
    controlnet,
    outputs,
    workflows,
  };
  folderCache.set(cacheKey, folders);
  return folders;
}

export async function listGDriveFolderFiles(
  accessToken: string,
  folderId: string,
  limit = 100,
): Promise<SdGDriveFileItem[]> {
  const q = `'${folderId}' in parents and trashed = false and mimeType != '${FOLDER_MIME}'`;
  const url =
    `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}` +
    `&fields=files(id,name,size,modifiedTime)&orderBy=modifiedTime desc&pageSize=${Math.min(100, limit)}`;

  const data = await driveJsonFetch<{
    files?: Array<{ id?: string; name?: string; size?: string; modifiedTime?: string }>;
  }>(accessToken, url);

  return (data.files || [])
    .filter((f): f is { id: string; name: string; size?: string; modifiedTime?: string } =>
      Boolean(f.id && f.name),
    )
    .map((f) => ({
      id: f.id,
      name: f.name,
      size: Number(f.size) || 0,
      modifiedTime: f.modifiedTime || "",
    }));
}

export async function uploadGDriveMultipart(options: {
  accessToken: string;
  parentId: string;
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}): Promise<{ id: string; name: string; size: number }> {
  const boundary = `web_cenj_${crypto.randomUUID().replace(/-/g, "")}`;
  const encoder = new TextEncoder();

  const metaJson = JSON.stringify({
    name: options.name,
    parents: [options.parentId],
  });

  const part1 = encoder.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metaJson}\r\n`,
  );
  const part2Head = encoder.encode(`--${boundary}\r\nContent-Type: ${options.mimeType}\r\n\r\n`);
  const tail = encoder.encode(`\r\n--${boundary}--`);

  const body = new Uint8Array(
    part1.byteLength + part2Head.byteLength + options.bytes.byteLength + tail.byteLength,
  );
  let offset = 0;
  body.set(part1, offset);
  offset += part1.byteLength;
  body.set(part2Head, offset);
  offset += part2Head.byteLength;
  body.set(options.bytes, offset);
  offset += options.bytes.byteLength;
  body.set(tail, offset);

  const created = await driveJsonFetch<{ id: string; name?: string; size?: string }>(
    options.accessToken,
    `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,size`,
    {
      method: "POST",
      headers: {
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body,
    },
  );

  return {
    id: created.id,
    name: created.name || options.name,
    size: Number(created.size) || options.bytes.byteLength,
  };
}

export async function fetchGDriveFileStream(
  accessToken: string,
  fileId: string,
  offset = 0,
): Promise<Response> {
  const resp = await fetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media&acknowledgeAbuse=true`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(offset > 0 ? { Range: `bytes=${offset}-` } : {}),
      },
    },
  );
  if (!resp.ok) {
    throw new Error(`从 Google Drive 读取文件失败 (HTTP ${resp.status})`);
  }
  return resp;
}

export async function deleteGDriveFile(accessToken: string, fileId: string): Promise<void> {
  if (!fileId) return;
  const resp = await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!resp.ok && resp.status !== 404) {
    throw new Error(`删除 Google Drive 文件失败 (HTTP ${resp.status})`);
  }
}

// Keep native state separate from public gallery files. Never accept a Drive id from the worker.
export async function nativeDriveFile(
  accessToken: string,
  root: string,
  name: string,
  bytes?: Uint8Array,
  mimeType = "application/json",
) {
  const parentId = await findOrCreateFolder(accessToken, "native", root);
  const q = `'${parentId}' in parents and name = '${name}' and trashed = false and mimeType != '${FOLDER_MIME}'`;
  const found = await driveJsonFetch<{ files?: Array<{ id: string; size?: string }> }>(
    accessToken,
    `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&fields=files(id,size)&orderBy=modifiedTime%20desc&pageSize=1`,
  );
  const current = found.files?.[0];
  if (!bytes) {
    if (!current) return null;
    if (Number(current.size) > 4 * 1024 * 1024) throw new Error("原生设置文件过大");
    return (await fetchGDriveFileStream(accessToken, current.id)).json();
  }
  if (!current) await uploadGDriveMultipart({ accessToken, parentId, name, bytes, mimeType });
  else if (mimeType === "application/json") {
    await driveJsonFetch(
      accessToken,
      `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(current.id)}?uploadType=media`,
      { method: "PATCH", headers: { "Content-Type": mimeType }, body: new Uint8Array(bytes) },
    );
  }
  return null;
}
