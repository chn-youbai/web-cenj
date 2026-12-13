import type { PanCategory, PanFileItem, PanStorageTier, PanVisibility } from "@shared/types";

export const PAN_CF_D1_LIMIT = 20 * 1024 * 1024; // <= 20 MB -> Cloudflare D1 边缘直存
export const PAN_GH_SINGLE_LIMIT = 90 * 1024 * 1024; // 20 - 90 MB -> GitHub Releases 单步直传

export type PanPreviewKind = "image" | "text" | "pdf" | "audio" | "video" | "none";
export type PanSortBy = "newest" | "downloads" | "size" | "name";
export type PanCategoryFilter = "all" | PanCategory;
export type PanVisibilityFilter = "all" | PanVisibility;

export const PAN_CATEGORY_LABELS: Record<PanCategory, string> = {
  software: "软件",
  document: "文档",
  image: "图片",
  archive: "压缩包",
  media: "影音",
  other: "其他",
};

export const PAN_TIER_LABELS: Record<PanStorageTier, string> = {
  cf_d1: "CF 极速",
  gh_single: "GitHub 直传",
  gh_chunked: "GitHub 分片",
  external_link: "外链",
};

export type PanUploadTierPreference = "auto" | "cf_d1" | "gh_single";

export function selectUploadTier(
  sizeBytes: number,
  preferredTier: PanUploadTierPreference = "auto",
): "cf_d1" | "gh_single" {
  if (preferredTier !== "auto") {
    return preferredTier;
  }
  return sizeBytes <= PAN_CF_D1_LIMIT ? "cf_d1" : "gh_single";
}

export function validateUploadTierSize(
  sizeBytes: number,
  tier: "cf_d1" | "gh_single",
): string | null {
  if (tier === "cf_d1" && sizeBytes > PAN_CF_D1_LIMIT) {
    return "CF 边缘极速 (D1) 仅支持 ≤ 20 MB 文件，请改用自动分级或 GitHub 直传";
  }
  if (tier === "gh_single" && sizeBytes > PAN_GH_SINGLE_LIMIT) {
    return "本地直传上限 90 MB，大文件请改用右上角「添加外链」（填入 GitHub 链接可自动镜像加速，无大小限制）";
  }
  return null;
}

export function inferPanCategory(fileName: string, mimeType = ""): PanCategory {
  const lower = fileName.toLowerCase();
  const mime = mimeType.toLowerCase();
  const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : "";

  if (
    ["apk", "exe", "msi", "dmg", "pkg", "deb", "rpm", "appimage", "ipa"].includes(ext) ||
    mime.includes("android.package-archive") ||
    mime.includes("x-msdownload")
  ) {
    return "software";
  }
  if (
    mime.startsWith("image/") ||
    ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif", "heic"].includes(ext)
  ) {
    return "image";
  }
  if (
    mime.startsWith("video/") ||
    mime.startsWith("audio/") ||
    ["mp4", "mkv", "webm", "mov", "avi", "mp3", "wav", "flac", "ogg", "m4a"].includes(ext)
  ) {
    return "media";
  }
  if (["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "tgz", "iso"].includes(ext)) {
    return "archive";
  }
  if (
    mime.startsWith("text/") ||
    mime === "application/pdf" ||
    mime.includes("json") ||
    mime.includes("xml") ||
    [
      "pdf",
      "doc",
      "docx",
      "xls",
      "xlsx",
      "ppt",
      "pptx",
      "txt",
      "md",
      "csv",
      "json",
      "yaml",
      "yml",
      "toml",
      "ini",
      "log",
      "ts",
      "js",
      "py",
      "html",
      "css",
      "sh",
    ].includes(ext)
  ) {
    return "document";
  }
  return "other";
}

export function getPreviewKind(
  fileName: string,
  mimeType: string,
  sizeBytes: number,
  storageTier: PanStorageTier,
): PanPreviewKind {
  if (storageTier === "external_link") return "none";

  const lower = fileName.toLowerCase();
  const mime = mimeType.toLowerCase();
  const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : "";

  if (
    mime.startsWith("image/") ||
    ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"].includes(ext)
  ) {
    return sizeBytes <= 25 * 1024 * 1024 ? "image" : "none";
  }
  if (mime === "application/pdf" || ext === "pdf") {
    return sizeBytes <= 25 * 1024 * 1024 ? "pdf" : "none";
  }
  if (mime.startsWith("audio/") || ["mp3", "wav", "ogg", "m4a", "flac"].includes(ext)) {
    return "audio";
  }
  if (mime.startsWith("video/") || ["mp4", "webm", "mov"].includes(ext)) {
    return "video";
  }
  if (
    mime.startsWith("text/") ||
    mime.includes("json") ||
    mime.includes("xml") ||
    [
      "txt",
      "md",
      "csv",
      "json",
      "yaml",
      "yml",
      "toml",
      "ini",
      "log",
      "ts",
      "js",
      "py",
      "html",
      "css",
      "sh",
      "sql",
      "conf",
    ].includes(ext)
  ) {
    return sizeBytes <= 2 * 1024 * 1024 ? "text" : "none";
  }
  return "none";
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "--";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function formatRelativeTime(ts: number, now = Date.now()): string {
  if (!ts) return "";
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay} 天前`;
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function filterAndSortPanFiles(
  files: PanFileItem[],
  opts: {
    query: string;
    category: PanCategoryFilter;
    visibility: PanVisibilityFilter;
    sortBy: PanSortBy;
    folderPath?: string;
  },
): PanFileItem[] {
  const q = opts.query.trim().toLowerCase();
  const targetFolder = typeof opts.folderPath === "string" ? opts.folderPath : undefined;
  const filtered = files.filter((item) => {
    if (opts.category !== "all" && item.category !== opts.category) return false;
    if (opts.visibility !== "all" && item.visibility !== opts.visibility) return false;
    if (q) {
      const hay =
        `${item.name} ${item.folder_path || ""} ${item.note} ${PAN_CATEGORY_LABELS[item.category]}`.toLowerCase();
      if (!hay.includes(q)) return false;
    } else if (targetFolder !== undefined) {
      if ((item.folder_path || "") !== targetFolder) return false;
    }
    return true;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    if (opts.sortBy === "downloads")
      return b.downloads - a.downloads || b.created_at - a.created_at;
    if (opts.sortBy === "size") return b.size - a.size || b.created_at - a.created_at;
    if (opts.sortBy === "name") return a.name.localeCompare(b.name, "zh-CN");
    return b.created_at - a.created_at;
  });
  return sorted;
}

export interface PanSubfolderSummary {
  name: string;
  path: string;
  visibility: PanVisibility;
  fileCount: number;
  subfolderCount: number;
  createdAt: number;
}

export function normalizeFolderPathClient(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.trim())
    .filter((s) => Boolean(s) && s !== "." && s !== "..")
    .join("/");
}

export function getFolderBreadcrumbs(
  currentFolder: string,
): Array<{ label: string; path: string }> {
  const clean = normalizeFolderPathClient(currentFolder);
  const crumbs: Array<{ label: string; path: string }> = [{ label: "根目录", path: "" }];
  if (!clean) return crumbs;
  const parts = clean.split("/");
  let acc = "";
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

export function getDirectSubfolders(
  folders: Array<{ path: string; visibility: PanVisibility; created_at: number }>,
  files: PanFileItem[],
  currentFolder: string,
  visibilityFilter: PanVisibilityFilter = "all",
): PanSubfolderSummary[] {
  const parent = normalizeFolderPathClient(currentFolder);
  const prefix = parent ? `${parent}/` : "";

  const directMap = new Map<string, PanSubfolderSummary>();
  const descendantSubfolderSet = new Map<string, Set<string>>();

  const registerPath = (rawPath: string, vis: PanVisibility, createdAt: number) => {
    if (visibilityFilter !== "all" && vis !== visibilityFilter) return;
    const clean = normalizeFolderPathClient(rawPath);
    if (!clean) return;
    if (prefix && !clean.startsWith(prefix)) return;
    const rest = prefix ? clean.slice(prefix.length) : clean;
    if (!rest) return;

    const segments = rest.split("/");
    const childName = segments[0]!;
    const childPath = prefix ? `${prefix}${childName}` : childName;

    const existing = directMap.get(childPath);
    if (!existing) {
      directMap.set(childPath, {
        name: childName,
        path: childPath,
        visibility: vis,
        fileCount: 0,
        subfolderCount: 0,
        createdAt,
      });
    } else if (vis === "public" && existing.visibility === "private") {
      // If both public and private folders exist under the same path, mark public when viewing all
      existing.visibility = "public";
    }

    if (segments.length > 1) {
      let set = descendantSubfolderSet.get(childPath);
      if (!set) {
        set = new Set<string>();
        descendantSubfolderSet.set(childPath, set);
      }
      set.add(clean);
    }
  };

  for (const folder of folders) {
    registerPath(folder.path, folder.visibility, folder.created_at);
  }
  for (const file of files) {
    if (file.folder_path) {
      registerPath(file.folder_path, file.visibility, file.created_at);
    }
  }

  for (const file of files) {
    if (visibilityFilter !== "all" && file.visibility !== visibilityFilter) continue;
    const fp = normalizeFolderPathClient(file.folder_path || "");
    if (!fp) continue;
    if (prefix && !fp.startsWith(prefix)) continue;
    const rest = prefix ? fp.slice(prefix.length) : fp;
    if (!rest) continue;
    const childName = rest.split("/")[0]!;
    const childPath = prefix ? `${prefix}${childName}` : childName;
    const entry = directMap.get(childPath);
    if (entry) {
      entry.fileCount += 1;
    }
  }

  for (const [childPath, set] of descendantSubfolderSet.entries()) {
    const entry = directMap.get(childPath);
    if (entry) {
      entry.subfolderCount = set.size;
    }
  }

  return Array.from(directMap.values()).sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
}

export function buildGitHubMirrorUrl(assetUrl: string): string {
  const clean = assetUrl.trim();
  if (
    clean.startsWith("https://github.com/") ||
    clean.startsWith("https://raw.githubusercontent.com/")
  ) {
    return `https://ghfast.top/${clean}`;
  }
  return "";
}

export function formatClipRemaining(expiresAt: number, now = Date.now()): string {
  if (expiresAt === 0) return "永久有效";
  const diffMs = expiresAt - now;
  if (!Number.isFinite(diffMs) || diffMs <= 0) return "已过期";
  const mins = Math.ceil(diffMs / 60_000);
  if (mins <= 1) return "即将过期";
  if (mins < 60) return `剩余 ${mins} 分钟`;
  const hours = Math.ceil(mins / 60);
  if (hours < 48) return `剩余 ${hours} 小时`;
  const days = Math.ceil(hours / 24);
  return `剩余 ${days} 天`;
}
