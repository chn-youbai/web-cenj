import {
  PAN_CF_D1_LIMIT,
  PAN_GH_SINGLE_LIMIT,
  buildGitHubMirrorUrl,
  filterAndSortPanFiles,
  formatClipRemaining,
  formatFileSize,
  getDirectSubfolders,
  getFolderBreadcrumbs,
  getPreviewKind,
  inferPanCategory,
  normalizeFolderPathClient,
  selectUploadTier,
  validateUploadTierSize,
} from "@/pages/pan/utils";
import type { PanFileItem } from "@shared/types";
import { describe, expect, it } from "vitest";

describe("pan utils", () => {
  it("routes <=20MB to cf_d1 and >20MB to gh_single", () => {
    expect(selectUploadTier(1024)).toBe("cf_d1");
    expect(selectUploadTier(PAN_CF_D1_LIMIT)).toBe("cf_d1");
    expect(selectUploadTier(PAN_CF_D1_LIMIT + 1)).toBe("gh_single");
    expect(selectUploadTier(PAN_GH_SINGLE_LIMIT)).toBe("gh_single");
    expect(selectUploadTier(PAN_GH_SINGLE_LIMIT + 1)).toBe("gh_single");
  });

  it("honors explicit preferredTier overrides and validates tier size limits", () => {
    expect(selectUploadTier(1024, "gh_single")).toBe("gh_single");
    expect(selectUploadTier(PAN_CF_D1_LIMIT + 1, "cf_d1")).toBe("cf_d1");

    expect(validateUploadTierSize(1024, "cf_d1")).toBeNull();
    expect(validateUploadTierSize(PAN_CF_D1_LIMIT + 1, "cf_d1")).toContain("20 MB");
    expect(validateUploadTierSize(PAN_GH_SINGLE_LIMIT, "gh_single")).toBeNull();
    expect(validateUploadTierSize(PAN_GH_SINGLE_LIMIT + 1, "gh_single")).toContain("添加外链");
  });

  it("infers file categories accurately from extension and MIME", () => {
    expect(inferPanCategory("Clash.Verge_x64_setup.exe")).toBe("software");
    expect(inferPanCategory("notes.md", "text/markdown")).toBe("document");
    expect(inferPanCategory("photo.webp", "image/webp")).toBe("image");
    expect(inferPanCategory("backup.tar.gz")).toBe("archive");
    expect(inferPanCategory("clip.mp4", "video/mp4")).toBe("media");
    expect(inferPanCategory("mystery.bin")).toBe("other");
  });

  it("detects inline preview kinds and disables preview for external links", () => {
    expect(getPreviewKind("a.png", "image/png", 50000, "cf_d1")).toBe("image");
    expect(getPreviewKind("readme.md", "text/plain", 4096, "cf_d1")).toBe("text");
    expect(getPreviewKind("doc.pdf", "application/pdf", 1024 * 1024, "cf_d1")).toBe("pdf");
    expect(getPreviewKind("a.png", "image/png", 50000, "external_link")).toBe("none");
    expect(getPreviewKind("huge.log", "text/plain", 5 * 1024 * 1024, "cf_d1")).toBe("none");
  });

  it("formats file sizes and filters/sorts file items", () => {
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(15 * 1024 * 1024)).toBe("15.0 MB");

    const items: PanFileItem[] = [
      {
        id: "1",
        name: "alpha.pdf",
        size: 1000,
        mime_type: "application/pdf",
        category: "document",
        visibility: "public",
        storage_tier: "cf_d1",
        asset_url: "",
        note: "说明文档",
        downloads: 2,
        created_at: 100,
        updated_at: 100,
      },
      {
        id: "2",
        name: "beta.apk",
        size: 5000,
        mime_type: "application/vnd.android.package-archive",
        category: "software",
        visibility: "private",
        storage_tier: "gh_single",
        asset_url: "https://example.com/beta.apk",
        note: "内测版",
        downloads: 10,
        created_at: 200,
        updated_at: 200,
      },
    ];

    expect(
      filterAndSortPanFiles(items, {
        query: "文档",
        category: "all",
        visibility: "all",
        sortBy: "newest",
      }).map((i) => i.id),
    ).toEqual(["1"]);

    expect(
      filterAndSortPanFiles(items, {
        query: "",
        category: "all",
        visibility: "private",
        sortBy: "downloads",
      }).map((i) => i.id),
    ).toEqual(["2"]);
  });

  it("builds domestic GitHub mirror acceleration URLs only for GitHub origins", () => {
    expect(buildGitHubMirrorUrl("https://github.com/a/b/releases/download/v1/app.zip")).toBe(
      "https://ghfast.top/https://github.com/a/b/releases/download/v1/app.zip",
    );
    expect(buildGitHubMirrorUrl("https://raw.githubusercontent.com/a/b/main/x.txt")).toBe(
      "https://ghfast.top/https://raw.githubusercontent.com/a/b/main/x.txt",
    );
    expect(buildGitHubMirrorUrl("https://example.com/file.zip")).toBe("");
  });

  it("formats temporary clipboard remaining lifetimes", () => {
    const now = 1_000_000;
    expect(formatClipRemaining(now - 1000, now)).toBe("已过期");
    expect(formatClipRemaining(now + 40_000, now)).toBe("即将过期");
    expect(formatClipRemaining(now + 15 * 60_000, now)).toBe("剩余 15 分钟");
    expect(formatClipRemaining(now + 12 * 3600_000, now)).toBe("剩余 12 小时");
    expect(formatClipRemaining(now + 5 * 24 * 3600_000, now)).toBe("剩余 5 天");
  });

  it("builds folder breadcrumbs and computes direct subfolders with recursive file counts", () => {
    expect(normalizeFolderPathClient(" /docs//2026/ ")).toBe("docs/2026");
    expect(getFolderBreadcrumbs("docs/2026")).toEqual([
      { label: "根目录", path: "" },
      { label: "docs", path: "docs" },
      { label: "2026", path: "docs/2026" },
    ]);

    const files: PanFileItem[] = [
      {
        id: "f1",
        name: "a.pdf",
        size: 100,
        mime_type: "application/pdf",
        category: "document",
        visibility: "public",
        storage_tier: "cf_d1",
        folder_path: "docs/2026",
        asset_url: "",
        note: "",
        downloads: 0,
        created_at: 10,
        updated_at: 10,
      },
      {
        id: "f2",
        name: "b.txt",
        size: 50,
        mime_type: "text/plain",
        category: "document",
        visibility: "private",
        storage_tier: "cf_d1",
        folder_path: "vault",
        asset_url: "",
        note: "",
        downloads: 0,
        created_at: 20,
        updated_at: 20,
      },
    ];

    const rootSubs = getDirectSubfolders(
      [
        { path: "docs", visibility: "public", created_at: 1 },
        { path: "docs/2026", visibility: "public", created_at: 2 },
        { path: "empty", visibility: "public", created_at: 3 },
      ],
      files,
      "",
      "all",
    );
    expect(rootSubs.map((s) => `${s.name}:${s.fileCount}:${s.subfolderCount}`)).toEqual([
      "docs:1:1",
      "empty:0:0",
      "vault:1:0",
    ]);

    const publicOnly = getDirectSubfolders(
      [{ path: "docs", visibility: "public", created_at: 1 }],
      files,
      "",
      "public",
    );
    expect(publicOnly.map((s) => s.name)).toEqual(["docs"]);
  });

  it("builds valid uncompressed ZIP archives with UTF-8 filenames and CRC-32", async () => {
    const { buildZipBytes, crc32 } = await import("@/pages/pan/zip");
    const hello = new TextEncoder().encode("hello");
    expect(crc32(hello)).toBe(0x3610a686);

    const zipBytes = buildZipBytes([
      { path: "docs/说明.txt", data: hello },
      { path: "docs/说明.txt", data: new TextEncoder().encode("world") },
    ]);
    const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    // Local file header signature PK\x03\x04
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    // End of central directory signature PK\x05\x06 at tail - 22
    expect(view.getUint32(zipBytes.byteLength - 22, true)).toBe(0x06054b50);
    // Total entries = 2
    expect(view.getUint16(zipBytes.byteLength - 12, true)).toBe(2);
    // Deduplicated second filename present
    const decoded = new TextDecoder().decode(zipBytes);
    expect(decoded).toContain("docs/说明.txt");
    expect(decoded).toContain("docs/说明 (2).txt");
  });
});
