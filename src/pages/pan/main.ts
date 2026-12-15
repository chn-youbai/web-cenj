import { storageOrigin } from "@shared/backend";
import "@/core/fonts";
import { copyToClipboard, escapeHtml, optById } from "@/core/dom";
import { initAppShell } from "@/core/shell";
import { showToast } from "@/core/toast";
import type {
  PanApiKeyCreateResponse,
  PanApiKeyItem,
  PanApiKeysListResponse,
  PanBatchResponse,
  PanCategory,
  PanClipConsumeResponse,
  PanClipCreateResponse,
  PanClipItem,
  PanClipsListResponse,
  PanFileItem,
  PanFolderItem,
  PanFolderResponse,
  PanListResponse,
  PanListStats,
  PanUploadResponse,
  PanVisibility,
} from "@shared/types";
import {
  PAN_CATEGORY_LABELS,
  PAN_TIER_LABELS,
  type PanCategoryFilter,
  type PanSortBy,
  type PanUploadTierPreference,
  type PanVisibilityFilter,
  buildGitHubMirrorUrl,
  filterAndSortPanFiles,
  formatClipRemaining,
  formatFileSize,
  formatRelativeTime,
  getDirectSubfolders,
  getFolderBreadcrumbs,
  getPreviewKind,
  inferPanCategory,
  normalizeFolderPathClient,
  selectUploadTier,
  validateUploadTierSize,
} from "./utils";
import { PAN_BATCH_ZIP_MAX_BYTES, buildZipBlob } from "./zip";

initAppShell({ activePage: "pan" });

const ADMIN_PWD_SESSION_KEY = "cenj_pan_admin_pwd_v1";
const PAN_LIST_CACHE_KEY = "cenj_pan_list_cache_v1";

interface QueueTask {
  id: string;
  name: string;
  size: number;
  tierLabel: string;
  progress: number;
  status: "pending" | "uploading" | "done" | "error";
  detail: string;
}

const state = {
  files: [] as PanFileItem[],
  folders: [] as PanFolderItem[],
  loading: true,
  loadError: "",
  currentFolder: normalizeFolderPathClient(
    new URLSearchParams(window.location.search).get("folder") || "",
  ),
  stats: {
    total: 0,
    publicCount: 0,
    privateCount: 0,
    totalBytes: 0,
    cfUsedBytes: 0,
  } as PanListStats,
  isAdmin: false,
  adminPassword: "",
  query: "",
  category: "all" as PanCategoryFilter,
  visibility: "all" as PanVisibilityFilter,
  sortBy: "newest" as PanSortBy,
  queue: [] as QueueTask[],
  apiKeys: [] as PanApiKeyItem[],
  apiTab: "docs" as "docs" | "keys",
  clips: [] as PanClipItem[],
  clipPastedFile: null as File | null,
  clipPastedUrl: "",
  batchMode: false,
  selectedFileIds: new Set<string>(),
  selectedFolders: new Map<string, PanVisibility>(),
  pendingAdminAction: null as (() => void) | null,
};

try {
  state.adminPassword = window.sessionStorage.getItem(ADMIN_PWD_SESSION_KEY) || "";
} catch {
  // ignore
}

function getAuthHeaders(): Record<string, string> {
  return state.adminPassword ? { "X-Admin-Password": state.adminPassword } : {};
}

function buildFileUrl(file: PanFileItem, inline = false): string {
  const params = new URLSearchParams({ id: file.id });
  if (inline) params.set("inline", "1");
  if (file.visibility === "private" && state.adminPassword) {
    params.set("pwd", state.adminPassword);
  }
  return `/api/pan-file?${params.toString()}`;
}

function buildFriendlyDirectUrl(file: PanFileItem, download = false): string {
  const base =
    file.direct_url ||
    `/api/pan-raw/${encodeURIComponent(file.id)}/${encodeURIComponent(file.name)}`;
  return download ? `${base}?download=1` : base;
}

function getFileExtBadge(fileName: string): string {
  const clean = fileName.trim();
  const dot = clean.lastIndexOf(".");
  if (dot > 0 && dot < clean.length - 1) {
    return clean.slice(dot + 1, dot + 5).toUpperCase();
  }
  return "FILE";
}

function openModal(id: string): void {
  const el = optById(id);
  if (el) el.hidden = false;
}

function closeModal(id: string): void {
  const el = optById(id);
  if (el) el.hidden = true;
  if (id === "previewModal") {
    const body = optById("previewModalBody");
    if (body) body.innerHTML = "";
  }
}

function syncAdminUI(): void {
  const toggleBtn = optById("btnToggleAdmin");
  const toggleText = optById("btnToggleAdminText");
  const visSwitch = optById("panVisSwitch");
  const uploadAdminOpts = optById("uploadAdminOptions");
  const uploadVisWrap = optById("uploadVisToggleWrap");
  const linkVisField = optById("linkVisField");
  const apiLocked = optById("apiKeysLockedState");
  const apiUnlocked = optById("apiKeysUnlockedWrap");
  const clipPrivateWrap = optById("clipPrivateWrap");
  const batchAdminActions = optById("panBatchAdminActions");

  if (toggleBtn) toggleBtn.classList.toggle("is-unlocked", state.isAdmin);
  if (toggleText) toggleText.textContent = state.isAdmin ? "已解锁 · 锁定" : "私密解锁";
  if (visSwitch) visSwitch.hidden = !state.isAdmin;
  if (uploadAdminOpts) uploadAdminOpts.hidden = !state.isAdmin;
  if (uploadVisWrap) uploadVisWrap.hidden = !state.isAdmin;
  if (linkVisField) linkVisField.hidden = !state.isAdmin;
  if (clipPrivateWrap) clipPrivateWrap.hidden = !state.isAdmin;
  if (batchAdminActions) batchAdminActions.hidden = !state.isAdmin;
  if (apiLocked) apiLocked.hidden = state.isAdmin;
  if (apiUnlocked) apiUnlocked.hidden = !state.isAdmin;

  if (!state.isAdmin) {
    state.visibility = "all";
    state.apiKeys = [];
    const uploadPrivateCheck = optById<HTMLInputElement>("uploadPrivateCheck");
    if (uploadPrivateCheck) uploadPrivateCheck.checked = false;
    const uploadStorageSelect = optById<HTMLSelectElement>("uploadStorageSelect");
    if (uploadStorageSelect) uploadStorageSelect.value = "auto";
    const clipPrivateCheck = optById<HTMLInputElement>("clipPrivateCheck");
    if (clipPrivateCheck) clipPrivateCheck.checked = false;
  }
}

function renderStatsLine(): void {
  const el = optById("panStatsLine");
  if (!el) return;
  const { total, privateCount, totalBytes, cfUsedBytes } = state.stats;
  const parts = [`共 ${total} 个文件`];
  if (state.isAdmin && privateCount > 0) {
    parts.push(`含 ${privateCount} 个私密`);
  }
  parts.push(`总计 ${formatFileSize(totalBytes)}`);
  parts.push(`CF 极速库已用 ${formatFileSize(cfUsedBytes)} / 5 GB`);
  el.textContent = parts.join(" · ");
}

function renderQueue(): void {
  const wrap = optById("panQueue");
  const list = optById("panQueueList");
  const title = optById("panQueueTitle");
  if (!wrap || !list) return;

  if (state.queue.length === 0) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  const uploadingCount = state.queue.filter(
    (t) => t.status === "uploading" || t.status === "pending",
  ).length;
  if (title) {
    title.textContent =
      uploadingCount > 0
        ? `正在上传 (${uploadingCount} 项进行中)`
        : `上传队列 (${state.queue.length})`;
  }

  list.innerHTML = state.queue
    .map(
      (task) => `
      <div class="pan-q-item">
        <div class="pan-q-top">
          <span class="pan-q-name">${escapeHtml(task.name)} · ${escapeHtml(task.tierLabel)}</span>
          <span class="pan-q-status ${task.status === "done" ? "is-done" : task.status === "error" ? "is-error" : ""}">
            ${escapeHtml(task.detail)}
          </span>
        </div>
        <div class="pan-q-track">
          <div class="pan-q-fill ${task.status === "done" ? "is-done" : task.status === "error" ? "is-error" : ""}" style="width:${task.progress}%"></div>
        </div>
      </div>
    `,
    )
    .join("");
}

function syncFolderDatalist(): void {
  const datalist = optById("panFolderDatalist");
  if (!datalist) return;
  const set = new Set<string>();
  for (const f of state.folders) {
    if (f.path) set.add(f.path);
  }
  for (const file of state.files) {
    if (file.folder_path) set.add(file.folder_path);
  }
  const sorted = Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"));
  datalist.innerHTML = sorted.map((p) => `<option value="${escapeHtml(p)}"></option>`).join("");
}

function renderBreadcrumbs(): void {
  const container = optById("panBreadcrumbs");
  const upBtn = optById("btnFolderUp");
  const dropText = optById("panDropBarText");
  const crumbs = getFolderBreadcrumbs(state.currentFolder);

  if (container) {
    container.innerHTML = crumbs
      .map((crumb, idx) => {
        const isLast = idx === crumbs.length - 1;
        const sep = idx > 0 ? '<span class="pan-crumb-sep">/</span>' : "";
        return `${sep}<button type="button" class="pan-crumb-btn ${isLast ? "active" : ""}" data-crumb-path="${escapeHtml(crumb.path)}" ${isLast ? 'aria-current="page"' : ""}>${escapeHtml(crumb.label)}</button>`;
      })
      .join("");
  }

  if (upBtn) {
    upBtn.hidden = !state.currentFolder;
  }

  if (dropText) {
    const prefix = state.currentFolder ? `当前目录 /${state.currentFolder} · ` : "";
    dropText.textContent = `${prefix}拖拽任意文件到此处或点击上传 · ≤20MB 走 CF 边缘极速，20–90MB 走 GitHub 直传（带国内镜像加速），>90MB 请点「添加外链」`;
  }
}

function getSelectedCount(): number {
  return state.selectedFileIds.size + state.selectedFolders.size;
}

function getCurrentViewBatchTargets(): {
  subfolders: ReturnType<typeof getDirectSubfolders>;
  visible: PanFileItem[];
} {
  const isGlobalSearch = state.query.trim().length > 0;
  const subfolders =
    isGlobalSearch || state.category !== "all"
      ? []
      : getDirectSubfolders(state.folders, state.files, state.currentFolder, state.visibility);
  const visible = filterAndSortPanFiles(state.files, {
    query: state.query,
    category: state.category,
    visibility: state.visibility,
    sortBy: state.sortBy,
    folderPath: isGlobalSearch ? undefined : state.currentFolder,
  });
  return { subfolders, visible };
}

function syncBatchUI(): void {
  const modeBtn = optById("btnBatchMode");
  const selectAllBtn = optById("btnBatchSelectAll");
  const bar = optById("panBatchBar");
  const countText = optById("panBatchCountText");
  const adminGroup = optById("panBatchAdminActions");

  const selectedCount = getSelectedCount();
  if (modeBtn) {
    modeBtn.classList.toggle("is-active", state.batchMode);
    modeBtn.textContent = state.batchMode ? "退出批量" : "批量管理";
  }
  if (selectAllBtn) {
    selectAllBtn.hidden = !state.batchMode;
    const { subfolders, visible } = getCurrentViewBatchTargets();
    const totalVisible = subfolders.length + visible.length;
    const allSelected =
      totalVisible > 0 &&
      subfolders.every((f) => state.selectedFolders.has(f.path)) &&
      visible.every((f) => state.selectedFileIds.has(f.id));
    selectAllBtn.textContent = allSelected ? "取消全选" : "全选当前页";
  }
  if (bar) {
    bar.hidden = !state.batchMode || selectedCount === 0;
  }
  if (countText) {
    const parts: string[] = [];
    if (state.selectedFolders.size > 0) parts.push(`${state.selectedFolders.size} 个文件夹`);
    if (state.selectedFileIds.size > 0) parts.push(`${state.selectedFileIds.size} 个文件`);
    countText.textContent = parts.length > 0 ? `已选 ${parts.join(" · ")}` : "已选 0 项";
  }
  if (adminGroup) {
    adminGroup.hidden = !state.isAdmin;
  }
}

function clearBatchSelection(): void {
  state.selectedFileIds.clear();
  state.selectedFolders.clear();
  syncBatchUI();
}

function collectSelectedFilesForRead(): Array<{ file: PanFileItem; zipPath: string }> {
  const result = new Map<string, { file: PanFileItem; zipPath: string }>();
  const basePrefix = state.currentFolder ? `${state.currentFolder}/` : "";

  for (const id of state.selectedFileIds) {
    const file = state.files.find((f) => f.id === id);
    if (!file) continue;
    result.set(file.id, { file, zipPath: file.name });
  }

  for (const [folderPath] of state.selectedFolders.entries()) {
    const folderPrefix = `${folderPath}/`;
    const relFolderRoot =
      basePrefix && folderPath.startsWith(basePrefix)
        ? folderPath.slice(basePrefix.length)
        : folderPath.split("/").pop() || folderPath;

    for (const file of state.files) {
      if (state.visibility !== "all" && file.visibility !== state.visibility) continue;
      const fp = normalizeFolderPathClient(file.folder_path || "");
      if (fp === folderPath || fp.startsWith(folderPrefix)) {
        const subRel = fp === folderPath ? "" : fp.slice(folderPrefix.length);
        const zipPath = subRel
          ? `${relFolderRoot}/${subRel}/${file.name}`
          : `${relFolderRoot}/${file.name}`;
        result.set(file.id, { file, zipPath });
      }
    }
  }

  return Array.from(result.values());
}

async function runBatchZipDownload(): Promise<void> {
  const targets = collectSelectedFilesForRead();
  if (targets.length === 0) {
    showToast("所选项目中没有可下载的文件");
    return;
  }

  let totalBytes = 0;
  for (const item of targets) {
    totalBytes += Math.max(0, Number(item.file.size) || 0);
  }
  if (totalBytes > PAN_BATCH_ZIP_MAX_BYTES) {
    showToast(
      `所选文件总计 ${formatFileSize(totalBytes)}，超过 50 MB 打包上限，请分批勾选或单文件下载`,
    );
    return;
  }

  const zipBtn = optById<HTMLButtonElement>("btnBatchZip");
  if (zipBtn) {
    zipBtn.disabled = true;
    zipBtn.textContent = `打包中 0/${targets.length}...`;
  }

  try {
    const entries: Array<{ path: string; data: Uint8Array }> = [];
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i]!;
      if (zipBtn) {
        zipBtn.textContent = `拉取 ${i + 1}/${targets.length}...`;
      }
      const resp = await fetch(buildFileUrl(target.file, false), {
        headers: getAuthHeaders(),
      });
      if (!resp.ok) {
        throw new Error(`「${target.file.name}」拉取失败 (${resp.status})`);
      }
      const buf = await resp.arrayBuffer();
      entries.push({ path: target.zipPath, data: new Uint8Array(buf) });
    }

    if (zipBtn) zipBtn.textContent = "生成 ZIP...";
    const blob = buildZipBlob(entries);
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 10);
    const folderLabel = state.currentFolder ? state.currentFolder.split("/").pop() : "pan";
    a.href = objUrl;
    a.download = `${folderLabel || "pan"}-batch-${stamp}.zip`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(objUrl), 10_000);
    showToast(`已打包下载 ${entries.length} 个文件`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : "打包下载失败");
  } finally {
    if (zipBtn) {
      zipBtn.disabled = false;
      zipBtn.textContent = "打包下载 ZIP";
    }
  }
}

async function runBatchCopyLinks(): Promise<void> {
  const targets = collectSelectedFilesForRead();
  if (targets.length === 0) {
    showToast("所选项目中没有可复制链接的文件");
    return;
  }
  const lines = targets.map(
    ({ file }) => `${window.location.origin}${buildFriendlyDirectUrl(file, false)}`,
  );
  const ok = await copyToClipboard(lines.join("\n"));
  showToast(ok ? `已复制 ${lines.length} 条文件直链` : "复制失败");
}

async function runBatchMutation(payload: {
  op: "move" | "visibility" | "delete";
  target_folder?: string;
  visibility?: PanVisibility;
}): Promise<boolean> {
  const fileIds = Array.from(state.selectedFileIds);
  const folders = Array.from(state.selectedFolders.entries()).map(([path, visibility]) => ({
    path,
    visibility,
  }));
  if (fileIds.length === 0 && folders.length === 0) {
    showToast("请先勾选文件或文件夹");
    return false;
  }

  try {
    const resp = await fetch("/api/pan?action=batch", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...getAuthHeaders(),
      },
      body: JSON.stringify({
        ...payload,
        file_ids: fileIds,
        folders,
      }),
    });
    const data = (await resp.json()) as PanBatchResponse;
    if (!resp.ok || data.status !== "ok") {
      showToast(data.error || "批量操作失败");
      return false;
    }
    clearBatchSelection();
    await fetchPanList(true);
    return true;
  } catch {
    showToast("网络错误，批量操作失败");
    return false;
  }
}

function setCurrentFolder(nextFolder: string): void {
  state.currentFolder = normalizeFolderPathClient(nextFolder);
  if (state.batchMode) {
    clearBatchSelection();
  }
  const url = new URL(window.location.href);
  if (state.currentFolder) {
    url.searchParams.set("folder", state.currentFolder);
  } else {
    url.searchParams.delete("folder");
  }
  window.history.replaceState(null, "", url.toString());
  renderBreadcrumbs();
  renderFileList();
}

function renderFileList(): void {
  const listEl = optById("panFileList");
  const emptyEl = optById("panEmptyState");
  const emptyTitle = optById("panEmptyTitle");
  const emptySub = optById("panEmptySub");
  if (!listEl || !emptyEl) return;

  renderBreadcrumbs();

  const isGlobalSearch = state.query.trim().length > 0;
  const { subfolders, visible } = getCurrentViewBatchTargets();
  syncBatchUI();

  if (subfolders.length === 0 && visible.length === 0) {
    listEl.innerHTML = "";
    emptyEl.hidden = false;
    if (state.loading && state.files.length === 0 && state.folders.length === 0) {
      if (emptyTitle) emptyTitle.textContent = "正在加载文件库…";
      if (emptySub) emptySub.textContent = "正在从 Cloudflare 边缘节点同步目录与文件列表";
      return;
    }
    if (state.loadError && state.files.length === 0 && state.folders.length === 0) {
      if (emptyTitle) emptyTitle.textContent = "文件库加载失败";
      if (emptySub) {
        emptySub.innerHTML = `${escapeHtml(state.loadError)} <button type="button" class="pan-text-btn" id="btnRetryPanLoad">点击重试</button>`;
        optById("btnRetryPanLoad")?.addEventListener("click", () => {
          void fetchPanList();
        });
      }
      return;
    }
    if (emptyTitle) {
      emptyTitle.textContent =
        state.query || state.category !== "all"
          ? "没有匹配的文件"
          : state.currentFolder
            ? `目录 /${state.currentFolder} 为空`
            : "文件库为空";
    }
    if (emptySub) {
      emptySub.textContent =
        state.query || state.category !== "all"
          ? "尝试清空搜索词或切换分类查看全部资源"
          : state.currentFolder
            ? "拖拽文件到此处将自动上传到当前目录，或点击「新建文件夹」创建子目录"
            : "拖拽文件到页面任意位置，或点击右上角「上传文件」开始使用";
    }
    return;
  }

  emptyEl.hidden = true;

  const folderHtml = subfolders
    .map((folder) => {
      const isPrivate = folder.visibility === "private";
      const isSelected = state.batchMode && state.selectedFolders.has(folder.path);
      const countParts: string[] = [];
      if (folder.subfolderCount > 0) countParts.push(`${folder.subfolderCount} 个子目录`);
      countParts.push(`${folder.fileCount} 个文件`);
      return `
        <article class="pan-row is-folder-row ${isSelected ? "is-selected" : ""}" data-folder-path="${escapeHtml(folder.path)}" data-folder-vis="${escapeHtml(folder.visibility)}">
          <div class="pan-row-main" data-act="${state.batchMode ? "toggle-select-folder" : "open-folder"}" data-folder="${escapeHtml(folder.path)}" data-vis="${escapeHtml(folder.visibility)}">
            ${
              state.batchMode
                ? `<label class="pan-batch-check-wrap"><input type="checkbox" class="pan-batch-check" data-select-kind="folder" data-folder="${escapeHtml(folder.path)}" data-vis="${escapeHtml(folder.visibility)}" ${isSelected ? "checked" : ""} aria-label="选择文件夹 ${escapeHtml(folder.name)}"></label>`
                : ""
            }
            <div class="pan-file-badge cat-folder" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
              </svg>
            </div>
            <div class="pan-row-info">
              <div class="pan-row-title-line">
                <span class="pan-row-name">${escapeHtml(folder.name)}</span>
                ${isPrivate ? '<span class="pan-tag is-private">私密</span>' : ""}
                <span class="pan-tag">文件夹</span>
              </div>
              <div class="pan-row-meta">
                <span>${escapeHtml(countParts.join(" · "))}</span>
                ${folder.createdAt ? `<span>${escapeHtml(formatRelativeTime(folder.createdAt))}</span>` : ""}
              </div>
            </div>
          </div>

          <div class="pan-row-actions">
            <button type="button" class="pan-act-btn primary" data-act="open-folder" data-folder="${escapeHtml(folder.path)}">打开</button>
            ${
              state.isAdmin
                ? `
              <button type="button" class="pan-act-btn" data-act="rename-folder" data-folder="${escapeHtml(folder.path)}" data-vis="${escapeHtml(folder.visibility)}">重命名</button>
              <button type="button" class="pan-act-btn danger" data-act="delete-folder" data-folder="${escapeHtml(folder.path)}" data-vis="${escapeHtml(folder.visibility)}">删除</button>
            `
                : ""
            }
          </div>
        </article>
      `;
    })
    .join("");

  const filesHtml = visible
    .map((file) => {
      const previewKind = getPreviewKind(file.name, file.mime_type, file.size, file.storage_tier);
      const downloadUrl = buildFileUrl(file, false);
      const extBadge = getFileExtBadge(file.name);
      const tierTag = PAN_TIER_LABELS[file.storage_tier] || "云端";
      const isPrivate = file.visibility === "private";
      const isSelected = state.batchMode && state.selectedFileIds.has(file.id);
      const sizeText = formatFileSize(file.size);
      const timeText = formatRelativeTime(file.created_at);
      const folderBadge =
        file.folder_path && (isGlobalSearch || file.folder_path !== state.currentFolder)
          ? `<button type="button" class="pan-tag is-folder is-folder-link" data-act="open-folder" data-folder="${escapeHtml(file.folder_path)}" title="进入目录 /${escapeHtml(file.folder_path)}">/${escapeHtml(file.folder_path)}</button>`
          : "";
      const canDirect =
        Boolean(file.asset_url) &&
        (file.storage_tier === "gh_single" || file.storage_tier === "external_link");
      const mirrorUrl = canDirect ? buildGitHubMirrorUrl(file.asset_url) : "";

      return `
        <article class="pan-row ${isSelected ? "is-selected" : ""}" data-file-id="${escapeHtml(file.id)}">
          <div class="pan-row-main" ${state.batchMode ? `data-act="toggle-select-file" data-id="${escapeHtml(file.id)}"` : ""}>
            ${
              state.batchMode
                ? `<label class="pan-batch-check-wrap"><input type="checkbox" class="pan-batch-check" data-select-kind="file" data-id="${escapeHtml(file.id)}" ${isSelected ? "checked" : ""} aria-label="选择文件 ${escapeHtml(file.name)}"></label>`
                : ""
            }
            <div class="pan-file-badge cat-${escapeHtml(file.category)}">${escapeHtml(extBadge)}</div>
            <div class="pan-row-info">
              <div class="pan-row-title-line">
                <span class="pan-row-name">${escapeHtml(file.name)}</span>
                ${isPrivate ? '<span class="pan-tag is-private">私密</span>' : ""}
                ${folderBadge}
                <span class="pan-tag ${file.storage_tier === "cf_d1" ? "is-cf" : ""}">${escapeHtml(tierTag)}</span>
                <span class="pan-tag">${escapeHtml(PAN_CATEGORY_LABELS[file.category])}</span>
              </div>
              ${file.note ? `<p class="pan-row-note">${escapeHtml(file.note)}</p>` : ""}
              <div class="pan-row-meta">
                <span>${escapeHtml(sizeText)}</span>
                <span>${escapeHtml(timeText)}</span>
                <span>下载 ${file.downloads} 次</span>
              </div>
            </div>
          </div>

          <div class="pan-row-actions">
            ${previewKind !== "none" ? `<button type="button" class="pan-act-btn" data-act="preview" data-id="${escapeHtml(file.id)}">预览</button>` : ""}
            <a class="pan-act-btn primary" href="${escapeHtml(downloadUrl)}" download="${escapeHtml(file.name)}">下载</a>
            ${
              mirrorUrl
                ? `<a class="pan-act-btn" href="${escapeHtml(mirrorUrl)}" target="_blank" rel="noopener noreferrer" title="国内 GitHub 镜像加速直下（免代理绕开 Cloudflare 国际出口限速）">镜像加速</a>`
                : ""
            }
            ${
              canDirect
                ? `<a class="pan-act-btn" href="${escapeHtml(file.asset_url)}" target="_blank" rel="noopener noreferrer" title="直接访问源地址（开代理时可满速下载）">直连</a>`
                : ""
            }
            ${!isPrivate ? `<button type="button" class="pan-act-btn" data-act="copy" data-id="${escapeHtml(file.id)}">复制链接</button>` : ""}
            ${
              state.isAdmin
                ? `
              <button type="button" class="pan-act-btn" data-act="toggle-vis" data-id="${escapeHtml(file.id)}">${isPrivate ? "设为公开" : "设为私密"}</button>
              <button type="button" class="pan-act-btn" data-act="edit" data-id="${escapeHtml(file.id)}">编辑</button>
            `
                : ""
            }
            <button type="button" class="pan-act-btn danger" data-act="delete" data-id="${escapeHtml(file.id)}">删除</button>
          </div>
        </article>
      `;
    })
    .join("");

  listEl.innerHTML = `${folderHtml}${filesHtml}`;
}

function hydratePanListCache(): boolean {
  try {
    const raw = window.sessionStorage.getItem(PAN_LIST_CACHE_KEY);
    if (!raw) return false;
    const cached = JSON.parse(raw) as Partial<PanListResponse>;
    if (!Array.isArray(cached.files) || !cached.stats) return false;
    state.files = cached.files;
    state.folders = Array.isArray(cached.folders) ? cached.folders : [];
    state.stats = cached.stats;
    state.loading = false;
    syncFolderDatalist();
    renderStatsLine();
    renderFileList();
    return true;
  } catch {
    return false;
  }
}

function savePanListCache(data: PanListResponse): void {
  if (data.isAdmin) return;
  try {
    window.sessionStorage.setItem(
      PAN_LIST_CACHE_KEY,
      JSON.stringify({
        files: data.files || [],
        folders: data.folders || [],
        stats: data.stats,
      }),
    );
  } catch {
    // ignore quota errors
  }
}

async function fetchPanList(silent = false): Promise<boolean> {
  state.loadError = "";
  if (state.files.length === 0 && state.folders.length === 0) {
    state.loading = true;
    renderFileList();
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 15_000);
  try {
    const resp = await fetch("/api/pan", {
      headers: getAuthHeaders(),
      cache: "no-store",
      signal: controller.signal,
    });
    const data = (await resp.json()) as PanListResponse;
    if (!resp.ok || data.status !== "ok") {
      state.loading = false;
      state.loadError = data.message || `加载失败 (HTTP ${resp.status})`;
      renderFileList();
      if (!silent) showToast(state.loadError);
      return false;
    }

    state.files = data.files || [];
    state.folders = data.folders || [];
    state.stats = data.stats;
    state.isAdmin = Boolean(data.isAdmin);
    state.loading = false;
    state.loadError = "";
    if (!state.isAdmin && state.adminPassword) {
      state.adminPassword = "";
      try {
        window.sessionStorage.removeItem(ADMIN_PWD_SESSION_KEY);
      } catch {
        // ignore
      }
    }
    savePanListCache(data);
    syncAdminUI();
    syncFolderDatalist();
    renderStatsLine();
    renderFileList();
    return true;
  } catch (err) {
    state.loading = false;
    const isAbort = err instanceof DOMException && err.name === "AbortError";
    state.loadError = isAbort
      ? "请求超时（15 秒），请检查网络或代理设置后重试"
      : "网络连接失败，无法读取文件库";
    renderFileList();
    if (!silent) showToast(state.loadError);
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

function requireAdmin(action: () => void): void {
  if (state.isAdmin) {
    action();
    return;
  }
  state.pendingAdminAction = action;
  const pwdInput = optById<HTMLInputElement>("adminPasswordInput");
  if (pwdInput) pwdInput.value = "";
  openModal("adminModal");
  window.setTimeout(() => pwdInput?.focus(), 40);
}

function xhrUpload(
  url: string,
  body: Blob,
  headers: Record<string, string>,
  onProgress: (loaded: number, total: number) => void,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", storageOrigin(window.location.origin) + url, true);
    for (const [k, v] of Object.entries(headers)) {
      xhr.setRequestHeader(k, v);
    }
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded, e.total);
    };
    xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText || "" });
    xhr.onerror = () => reject(new Error("网络中断"));
    xhr.send(body);
  });
}

async function uploadSingleFile(file: File): Promise<void> {
  const uploadStorageSelect = optById<HTMLSelectElement>("uploadStorageSelect");
  const rawPreferred = state.isAdmin ? uploadStorageSelect?.value || "auto" : "auto";
  const preferredTier: PanUploadTierPreference =
    rawPreferred === "cf_d1" || rawPreferred === "gh_single" ? rawPreferred : "auto";
  const tier = selectUploadTier(file.size, preferredTier);
  const uploadPrivateCheck = optById<HTMLInputElement>("uploadPrivateCheck");
  const visibility: PanVisibility =
    state.isAdmin && uploadPrivateCheck?.checked ? "private" : "public";
  const category = inferPanCategory(file.name, file.type);

  const tierSizeError = validateUploadTierSize(file.size, tier);
  if (tierSizeError) {
    state.queue.unshift({
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: file.name,
      size: file.size,
      tierLabel: tier === "cf_d1" ? "CF 极速" : "GitHub 直传",
      progress: 0,
      status: "error",
      detail: tierSizeError,
    });
    renderQueue();
    showToast(`「${file.name}」${tierSizeError}`);
    return;
  }

  const task: QueueTask = {
    id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: file.name,
    size: file.size,
    tierLabel: tier === "cf_d1" ? "CF 极速" : "GitHub 直传",
    progress: 0,
    status: "uploading",
    detail: "准备上传...",
  };
  state.queue.unshift(task);
  renderQueue();

  try {
    const headers: Record<string, string> = {
      ...getAuthHeaders(),
      "Content-Type": file.type || "application/octet-stream",
      "X-File-Name": encodeURIComponent(file.name),
      "X-Pan-Mime": encodeURIComponent(file.type || "application/octet-stream"),
      "X-Pan-Category": category,
      "X-Pan-Visibility": visibility,
      "X-Pan-Size": String(file.size),
    };
    if (state.isAdmin && preferredTier !== "auto") {
      headers["X-Pan-Storage-Tier"] = tier;
    }
    if (state.currentFolder) {
      headers["X-Pan-Folder"] = encodeURIComponent(state.currentFolder);
    }

    const res = await xhrUpload("/api/pan?action=upload", file, headers, (loaded, total) => {
      const pct = Math.min(99, Math.round((loaded / Math.max(1, total)) * 100));
      task.progress = pct;
      task.detail =
        pct >= 99 ? (tier === "cf_d1" ? "写入边缘索引..." : "同步 GitHub Releases...") : `${pct}%`;
      renderQueue();
    });

    const parsed = JSON.parse(res.text || "{}") as PanUploadResponse;
    if (res.status >= 200 && res.status < 300 && parsed.status === "ok") {
      task.progress = 100;
      task.status = "done";
      task.detail = "已完成";
      renderQueue();
      await fetchPanList(true);
    } else {
      throw new Error(parsed.error || parsed.message || `上传失败 (${res.status})`);
    }
  } catch (err) {
    task.status = "error";
    task.detail = err instanceof Error ? err.message : "上传失败";
    renderQueue();
    showToast(`「${file.name}」${task.detail}`);
  }
}

async function handleSelectedFiles(fileList: FileList | File[]): Promise<void> {
  const files = Array.from(fileList);
  if (files.length === 0) return;
  for (const file of files) {
    await uploadSingleFile(file);
  }
}

async function openPreviewModal(file: PanFileItem): Promise<void> {
  const kind = getPreviewKind(file.name, file.mime_type, file.size, file.storage_tier);
  if (kind === "none") return;

  const titleEl = optById("previewModalTitle");
  const subEl = optById("previewModalSub");
  const bodyEl = optById("previewModalBody");
  const rawLink = optById<HTMLAnchorElement>("previewOpenRawLink");
  const dlLink = optById<HTMLAnchorElement>("previewDownloadLink");

  const inlineUrl = buildFileUrl(file, true);
  const downloadUrl = buildFileUrl(file, false);

  if (titleEl) titleEl.textContent = file.name;
  if (subEl) {
    subEl.textContent = `${formatFileSize(file.size)} · ${PAN_TIER_LABELS[file.storage_tier]}`;
  }
  if (rawLink) rawLink.href = inlineUrl;
  if (dlLink) {
    dlLink.href = downloadUrl;
    dlLink.download = file.name;
  }

  openModal("previewModal");
  if (!bodyEl) return;

  if (kind === "image") {
    bodyEl.innerHTML = `<img class="pan-preview-img" src="${escapeHtml(inlineUrl)}" alt="${escapeHtml(file.name)}">`;
  } else if (kind === "pdf") {
    bodyEl.innerHTML = `<iframe class="pan-preview-iframe" src="${escapeHtml(inlineUrl)}" title="${escapeHtml(file.name)}"></iframe>`;
  } else if (kind === "audio") {
    bodyEl.innerHTML = `<audio class="pan-preview-audio" controls autoplay src="${escapeHtml(inlineUrl)}"></audio>`;
  } else if (kind === "video") {
    bodyEl.innerHTML = `<video class="pan-preview-video" controls playsinline src="${escapeHtml(inlineUrl)}"></video>`;
  } else if (kind === "text") {
    bodyEl.innerHTML = '<pre class="pan-preview-pre">正在加载文本内容...</pre>';
    try {
      const resp = await fetch(inlineUrl);
      const text = await resp.text();
      bodyEl.innerHTML = `<pre class="pan-preview-pre">${escapeHtml(text)}</pre>`;
    } catch {
      bodyEl.innerHTML = '<pre class="pan-preview-pre">预览加载失败，请点击下方直接下载。</pre>';
    }
  }
}

async function deleteFileWithAuth(file: PanFileItem): Promise<void> {
  if (!window.confirm(`确定永久删除「${file.name}」吗？此操作不可撤销。`)) return;
  try {
    const resp = await fetch(`/api/pan?id=${encodeURIComponent(file.id)}`, {
      method: "DELETE",
      headers: getAuthHeaders(),
    });
    const data = (await resp.json()) as { status?: string; error?: string };
    if (!resp.ok || data.status !== "ok") {
      showToast(data.error || "删除失败");
      return;
    }
    showToast(`已删除「${file.name}」`);
    await fetchPanList(true);
  } catch {
    showToast("网络错误，删除失败");
  }
}

async function toggleFileVisibility(file: PanFileItem): Promise<void> {
  const nextVis: PanVisibility = file.visibility === "private" ? "public" : "private";
  try {
    const resp = await fetch("/api/pan", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...getAuthHeaders(),
      },
      body: JSON.stringify({ id: file.id, visibility: nextVis }),
    });
    const data = (await resp.json()) as PanUploadResponse;
    if (!resp.ok || data.status !== "ok") {
      showToast(data.error || "切换权限失败");
      return;
    }
    showToast(
      nextVis === "private" ? `已将「${file.name}」设为私密` : `已将「${file.name}」设为公开`,
    );
    await fetchPanList(true);
  } catch {
    showToast("网络错误，切换失败");
  }
}

function openEditModal(file: PanFileItem): void {
  const idEl = optById<HTMLInputElement>("editFileId");
  const nameEl = optById<HTMLInputElement>("editNameInput");
  const catEl = optById<HTMLSelectElement>("editCatSelect");
  const visEl = optById<HTMLSelectElement>("editVisSelect");
  const folderEl = optById<HTMLInputElement>("editFolderInput");
  const noteEl = optById<HTMLInputElement>("editNoteInput");
  if (idEl) idEl.value = file.id;
  if (nameEl) nameEl.value = file.name;
  if (catEl) catEl.value = file.category;
  if (visEl) visEl.value = file.visibility;
  if (folderEl) folderEl.value = file.folder_path || "";
  if (noteEl) noteEl.value = file.note || "";
  openModal("editModal");
}

function renderApiDocs(): void {
  const origin = storageOrigin(window.location.origin);
  const davCode = optById("davEndpointCode");
  const uploadCode = optById("uploadSnippetCode");
  const directCode = optById("directLinkSnippetCode");

  if (davCode) {
    davCode.textContent = [
      `挂载地址: ${origin}/dav/`,
      `公开空间: ${origin}/dav/public/`,
      `私密空间: ${origin}/dav/private/`,
      "用户名: cenj (任意)",
      "密码: 填写在「API Key 管理」生成的密钥 (cjp_...)",
    ].join("\n");
  }

  if (uploadCode) {
    uploadCode.textContent = [
      "// 1. 跨站表单上传（公开文件可免密；私密/白名单需携带 Authorization）",
      "const form = new FormData();",
      "form.append('file', fileInput.files[0]);",
      "form.append('folder_path', 'assets/2026'); // 可选目录",
      `const res = await fetch('${origin}/api/pan?action=upload', {`,
      "  method: 'POST',",
      "  // headers: { Authorization: 'Bearer cjp_你的密钥' },",
      "  body: form",
      "});",
      "const { file } = await res.json();",
      `console.log('${origin}' + file.direct_url);`,
    ].join("\n");
  }

  if (directCode) {
    directCode.textContent = [
      `预览 / 媒体直链: ${origin}/api/pan-raw/<id>/<filename>`,
      `强制下载直链:   ${origin}/api/pan-raw/<id>/<filename>?download=1`,
    ].join("\n");
  }
}

function renderApiKeyList(): void {
  const listEl = optById("apiKeyList");
  if (!listEl) return;

  if (state.apiKeys.length === 0) {
    listEl.innerHTML = '<p class="pan-modal-desc">暂无 API Key，请在上方创建第一把接入密钥。</p>';
    return;
  }

  listEl.innerHTML = state.apiKeys
    .map((k) => {
      const perms: string[] = [];
      if (k.can_read) perms.push("读");
      if (k.can_write) perms.push("写");
      if (k.can_delete) perms.push("删");
      if (k.can_private) perms.push("私密");

      const statusText =
        k.status === "revoked" ? "已吊销" : k.status === "expired" ? "已过期" : "生效中";
      const originsText =
        k.allowed_origins.length > 0 ? k.allowed_origins.join(", ") : "允许全部来源 (*)";
      const expireText = k.expires_at
        ? `过期: ${new Date(k.expires_at).toLocaleDateString()}`
        : "永久有效";
      const usedText = k.last_used_at
        ? `调用 ${k.use_count} 次 · 最近 ${formatRelativeTime(k.last_used_at)}`
        : "尚未使用";

      return `
        <div class="pan-key-card" data-key-id="${escapeHtml(k.id)}">
          <div class="pan-key-card-top">
            <div>
              <span class="pan-key-label">${escapeHtml(k.label)}</span>
              <code class="pan-key-prefix">${escapeHtml(k.key_prefix)}...</code>
              <span class="pan-tag ${k.status === "active" ? "is-cf" : "is-private"}">${statusText}</span>
            </div>
            <div class="pan-key-actions">
              <button type="button" class="pan-act-btn" data-key-act="toggle" data-key-id="${escapeHtml(k.id)}">${k.revoked ? "恢复" : "吊销"}</button>
              <button type="button" class="pan-act-btn danger" data-key-act="delete" data-key-id="${escapeHtml(k.id)}">删除</button>
            </div>
          </div>
          <div class="pan-key-meta">
            <span>权限: ${escapeHtml(perms.join(" / ") || "无")}</span>
            <span>CORS: ${escapeHtml(originsText)}</span>
            <span>${escapeHtml(expireText)}</span>
            <span>${escapeHtml(usedText)}</span>
          </div>
        </div>
      `;
    })
    .join("");
}

async function fetchApiKeys(): Promise<void> {
  if (!state.isAdmin) return;
  try {
    const resp = await fetch("/api/pan-keys", {
      headers: getAuthHeaders(),
      cache: "no-store",
    });
    const data = (await resp.json()) as PanApiKeysListResponse;
    if (resp.ok && data.status === "ok") {
      state.apiKeys = data.keys || [];
      renderApiKeyList();
    }
  } catch {
    showToast("加载 API Key 列表失败");
  }
}

function switchApiTab(tab: "docs" | "keys"): void {
  state.apiTab = tab;
  const docsPane = optById("apiDocsPane");
  const keysPane = optById("apiKeysPane");
  if (docsPane) docsPane.hidden = tab !== "docs";
  if (keysPane) keysPane.hidden = tab !== "keys";
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-api-tab]")) {
    btn.classList.toggle("active", btn.dataset.apiTab === tab);
  }
  if (tab === "keys" && state.isAdmin) {
    void fetchApiKeys();
  }
}

function setClipPastedImage(file: File | null): void {
  if (state.clipPastedUrl) {
    URL.revokeObjectURL(state.clipPastedUrl);
    state.clipPastedUrl = "";
  }
  state.clipPastedFile = file;

  const wrap = optById("clipPastePreviewWrap");
  const imgEl = optById<HTMLImageElement>("clipPastePreviewImg");
  const metaEl = optById("clipPastePreviewMeta");
  if (!wrap || !imgEl || !metaEl) return;

  if (!file) {
    wrap.hidden = true;
    imgEl.removeAttribute("src");
    metaEl.textContent = "";
    return;
  }

  if (file.size > 5 * 1024 * 1024) {
    state.clipPastedFile = null;
    wrap.hidden = true;
    showToast("截图大小不能超过 5 MB");
    return;
  }

  const objUrl = URL.createObjectURL(file);
  state.clipPastedUrl = objUrl;
  imgEl.src = objUrl;
  metaEl.textContent = `${file.name || "粘贴截图"} · ${formatFileSize(file.size)}`;
  wrap.hidden = false;
}

function updateClipBadge(): void {
  const badge = optById("panClipBadge");
  if (!badge) return;
  const count = state.clips.length;
  badge.textContent = String(count);
  badge.hidden = count === 0;
}

function renderClipList(): void {
  const listEl = optById("clipList");
  const metaEl = optById("clipListMeta");
  if (!listEl) return;

  updateClipBadge();
  if (metaEl) {
    metaEl.textContent =
      state.clips.length > 0 ? `当前共有 ${state.clips.length} 条有效剪切板` : "暂无有效剪切板";
  }

  if (state.clips.length === 0) {
    listEl.innerHTML =
      '<div class="pan-clip-empty">还没有共享内容 · 在上方输入文字或直接 Ctrl+V 粘贴截图即可立即跨设备提取</div>';
    return;
  }

  listEl.innerHTML = state.clips
    .map((clip) => {
      const kindLabel = clip.kind === "mixed" ? "图文" : clip.kind === "image" ? "截图" : "文本";
      const remainText = formatClipRemaining(clip.expires_at);
      const timeText = formatRelativeTime(clip.created_at);

      return `
        <article class="pan-clip-card" data-clip-id="${escapeHtml(clip.id)}">
          <div class="pan-clip-card-head">
            <div class="pan-clip-tags">
              <span class="pan-tag">${kindLabel}</span>
              ${clip.visibility === "private" ? '<span class="pan-tag is-private">私密</span>' : ""}
              ${clip.burn_after_read ? '<span class="pan-tag is-burn">阅后即焚</span>' : ""}
            </div>
            <span class="pan-clip-time">${escapeHtml(timeText)} · ${escapeHtml(remainText)}</span>
          </div>

          ${
            clip.burn_after_read
              ? `<div class="pan-clip-masked">内容已保护 · 点击下方「查看并复制（即焚）」后将从云端永久销毁</div>`
              : `
                ${clip.content ? `<pre class="pan-clip-pre">${escapeHtml(clip.content)}</pre>` : ""}
                ${
                  clip.has_image && clip.image_url
                    ? `<img class="pan-clip-thumb" src="${escapeHtml(clip.image_url)}" alt="共享截图" data-act="clip-dl-img" data-id="${escapeHtml(clip.id)}" title="点击保存原图">`
                    : ""
                }
              `
          }

          <div class="pan-clip-card-actions">
            ${
              clip.burn_after_read
                ? `<button type="button" class="pan-act-btn primary" data-act="clip-consume" data-id="${escapeHtml(clip.id)}">查看并复制（即焚）</button>`
                : `
                  ${clip.content ? `<button type="button" class="pan-act-btn primary" data-act="clip-copy-text" data-id="${escapeHtml(clip.id)}">复制文字</button>` : ""}
                  ${clip.has_image && clip.image_url ? `<button type="button" class="pan-act-btn" data-act="clip-copy-img" data-id="${escapeHtml(clip.id)}">复制图片</button><button type="button" class="pan-act-btn" data-act="clip-dl-img" data-id="${escapeHtml(clip.id)}">下载图片</button>` : ""}
                `
            }
            ${state.isAdmin ? `<button type="button" class="pan-act-btn danger" data-act="clip-delete" data-id="${escapeHtml(clip.id)}">删除</button>` : ""}
          </div>
        </article>
      `;
    })
    .join("");
}

function showBurnedReveal(clip: PanClipItem, imageDataUrl?: string): void {
  const box = optById("clipBurnedReveal");
  if (!box) return;
  box.hidden = false;
  box.innerHTML = `
    <div class="pan-clip-card is-burned-reveal">
      <div class="pan-clip-card-head">
        <div class="pan-clip-tags">
          <span class="pan-tag is-burn">已提取并从云端销毁</span>
          ${clip.visibility === "private" ? '<span class="pan-tag is-private">私密</span>' : ""}
        </div>
        <button type="button" class="pan-text-btn" id="btnDismissBurnedReveal">收起</button>
      </div>
      ${clip.content ? `<pre class="pan-clip-pre">${escapeHtml(clip.content)}</pre>` : ""}
      ${imageDataUrl ? `<img class="pan-clip-thumb" src="${escapeHtml(imageDataUrl)}" alt="即焚截图">` : ""}
      <div class="pan-clip-card-actions">
        ${clip.content ? `<button type="button" class="pan-act-btn primary" id="btnCopyBurnedText">再次复制文字</button>` : ""}
        ${imageDataUrl ? `<a class="pan-act-btn" href="${escapeHtml(imageDataUrl)}" download="${escapeHtml(clip.id)}.png">保存截图</a>` : ""}
      </div>
    </div>
  `;

  optById("btnDismissBurnedReveal")?.addEventListener("click", () => {
    box.hidden = true;
    box.innerHTML = "";
  });
  optById("btnCopyBurnedText")?.addEventListener("click", () => {
    void copyToClipboard(clip.content).then((ok) => {
      showToast(ok ? "文字已复制" : "复制失败");
    });
  });
}

async function copyImageUrlToClipboard(imageUrl: string): Promise<boolean> {
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
    return false;
  }
  try {
    const resp = await fetch(imageUrl);
    if (!resp.ok) return false;
    let blob = await resp.blob();
    if (blob.type !== "image/png") {
      const bitmapUrl = URL.createObjectURL(blob);
      try {
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error("img decode error"));
          img.src = bitmapUrl;
        });
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return false;
        ctx.drawImage(img, 0, 0);
        const pngBlob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob((b) => resolve(b), "image/png"),
        );
        if (!pngBlob) return false;
        blob = pngBlob;
      } finally {
        URL.revokeObjectURL(bitmapUrl);
      }
    }
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    return true;
  } catch {
    return false;
  }
}

async function fetchPanClips(silent = false): Promise<void> {
  try {
    const resp = await fetch("/api/pan-clips", {
      headers: getAuthHeaders(),
      cache: "no-store",
    });
    const data = (await resp.json()) as PanClipsListResponse;
    if (resp.ok && data.status === "ok") {
      state.clips = data.clips || [];
      renderClipList();
    } else if (!silent) {
      showToast(data.message || "加载剪切板失败");
    }
  } catch {
    if (!silent) showToast("加载剪切板失败");
  }
}

function bindEvents(): void {
  const fileInput = optById<HTMLInputElement>("panFileInput");
  optById("btnTriggerUpload")?.addEventListener("click", () => fileInput?.click());
  optById("panDropBar")?.addEventListener("click", () => fileInput?.click());
  optById("panDropBar")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fileInput?.click();
    }
  });

  fileInput?.addEventListener("change", () => {
    if (fileInput.files && fileInput.files.length > 0) {
      void handleSelectedFiles(fileInput.files);
      fileInput.value = "";
    }
  });

  // Full-page drag & drop
  let dragDepth = 0;
  const dragOverlay = optById("panDragOverlay");
  window.addEventListener("dragenter", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    dragDepth += 1;
    if (dragOverlay) dragOverlay.hidden = false;
  });
  window.addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
  });
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 && dragOverlay) dragOverlay.hidden = true;
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    if (dragOverlay) dragOverlay.hidden = true;
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      void handleSelectedFiles(e.dataTransfer.files);
    }
  });

  // Search, category, visibility, sort
  const searchInput = optById<HTMLInputElement>("panSearchInput");
  const searchClear = optById("panSearchClear");
  searchInput?.addEventListener("input", () => {
    state.query = searchInput.value;
    if (searchClear) searchClear.hidden = !state.query;
    renderFileList();
  });
  searchClear?.addEventListener("click", () => {
    state.query = "";
    if (searchInput) searchInput.value = "";
    searchClear.hidden = true;
    renderFileList();
  });

  const catChips = optById("panCatChips");
  catChips?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-cat]");
    const cat = btn?.dataset.cat as PanCategoryFilter | undefined;
    if (!cat) return;
    state.category = cat;
    for (const item of catChips.querySelectorAll<HTMLButtonElement>("[data-cat]")) {
      item.classList.toggle("active", item.dataset.cat === cat);
    }
    renderFileList();
  });

  const visSwitch = optById("panVisSwitch");
  visSwitch?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-vis]");
    const vis = btn?.dataset.vis as PanVisibilityFilter | undefined;
    if (!vis) return;
    state.visibility = vis;
    for (const item of visSwitch.querySelectorAll<HTMLButtonElement>("[data-vis]")) {
      item.classList.toggle("active", item.dataset.vis === vis);
    }
    renderFileList();
  });

  optById<HTMLSelectElement>("panSortSelect")?.addEventListener("change", (e) => {
    state.sortBy = (e.target as HTMLSelectElement).value as PanSortBy;
    renderFileList();
  });

  optById("btnClearQueue")?.addEventListener("click", () => {
    state.queue = state.queue.filter((t) => t.status === "uploading" || t.status === "pending");
    renderQueue();
  });

  // API / WebDAV Modal
  optById("btnOpenApiModal")?.addEventListener("click", () => {
    renderApiDocs();
    const secretBox = optById("newApiKeyBox");
    if (secretBox) secretBox.hidden = true;
    syncAdminUI();
    switchApiTab(state.apiTab);
    openModal("apiModal");
  });

  for (const tabBtn of document.querySelectorAll<HTMLButtonElement>("[data-api-tab]")) {
    tabBtn.addEventListener("click", () => {
      const tab = tabBtn.dataset.apiTab === "keys" ? "keys" : "docs";
      switchApiTab(tab);
    });
  }

  optById("btnCopyDavUrl")?.addEventListener("click", () => {
    void copyToClipboard(`${storageOrigin(window.location.origin)}/dav/`).then((ok) => {
      showToast(ok ? "WebDAV 挂载地址已复制" : "复制失败");
    });
  });

  optById("btnCopyUploadSnippet")?.addEventListener("click", () => {
    const code = optById("uploadSnippetCode")?.textContent || "";
    void copyToClipboard(code).then((ok) => {
      showToast(ok ? "跨站上传示例代码已复制" : "复制失败");
    });
  });

  optById("btnUnlockFromApiModal")?.addEventListener("click", () => {
    requireAdmin(() => {
      syncAdminUI();
      void fetchApiKeys();
      showToast("已解锁管理权限，可创建 API Key");
    });
  });

  optById<HTMLFormElement>("apiKeyCreateForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const label = (optById<HTMLInputElement>("apiKeyLabelInput")?.value || "").trim();
    const ttlRaw = optById<HTMLSelectElement>("apiKeyTtlSelect")?.value || "";
    const ttlDays = ttlRaw ? Number.parseInt(ttlRaw, 10) : null;
    const canRead = Boolean(optById<HTMLInputElement>("apiKeyReadCheck")?.checked);
    const canWrite = Boolean(optById<HTMLInputElement>("apiKeyWriteCheck")?.checked);
    const canDelete = Boolean(optById<HTMLInputElement>("apiKeyDeleteCheck")?.checked);
    const canPrivate = Boolean(optById<HTMLInputElement>("apiKeyPrivateCheck")?.checked);
    const allowedOrigins = (optById<HTMLInputElement>("apiKeyOriginsInput")?.value || "").trim();
    const submitBtn = optById<HTMLButtonElement>("apiKeyCreateBtn");

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "生成中...";
    }

    try {
      const resp = await fetch("/api/pan-keys", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...getAuthHeaders(),
        },
        body: JSON.stringify({
          label,
          ttlDays,
          can_read: canRead,
          can_write: canWrite,
          can_delete: canDelete,
          can_private: canPrivate,
          allowed_origins: allowedOrigins,
        }),
      });
      const data = (await resp.json()) as PanApiKeyCreateResponse;
      if (!resp.ok || data.status !== "ok" || !data.secret) {
        showToast(data.error || "生成 API Key 失败");
      } else {
        const box = optById("newApiKeyBox");
        const valEl = optById("newApiKeySecretVal");
        if (valEl) valEl.textContent = data.secret;
        if (box) box.hidden = false;
        optById<HTMLFormElement>("apiKeyCreateForm")?.reset();
        const readChk = optById<HTMLInputElement>("apiKeyReadCheck");
        const writeChk = optById<HTMLInputElement>("apiKeyWriteCheck");
        if (readChk) readChk.checked = true;
        if (writeChk) writeChk.checked = true;
        showToast("已生成新 API Key");
        await fetchApiKeys();
      }
    } catch {
      showToast("网络错误，生成失败");
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "生成 API Key";
      }
    }
  });

  optById("btnCopyNewSecret")?.addEventListener("click", () => {
    const secret = optById("newApiKeySecretVal")?.textContent || "";
    if (!secret) return;
    void copyToClipboard(secret).then((ok) => {
      showToast(ok ? "API Key 已复制到剪贴板" : "复制失败");
    });
  });

  optById("apiKeyList")?.addEventListener("click", async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-key-act]");
    if (!btn) return;
    const act = btn.dataset.keyAct;
    const keyId = btn.dataset.keyId;
    if (!keyId) return;
    const target = state.apiKeys.find((k) => k.id === keyId);
    if (!target) return;

    if (act === "toggle") {
      try {
        const resp = await fetch("/api/pan-keys", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
          body: JSON.stringify({ id: keyId, revoked: !target.revoked }),
        });
        if (resp.ok) {
          showToast(target.revoked ? "已恢复密钥" : "已吊销密钥");
          await fetchApiKeys();
        }
      } catch {
        showToast("操作失败");
      }
    } else if (act === "delete") {
      if (!window.confirm(`确定永久删除密钥「${target.label}」吗？`)) return;
      try {
        const resp = await fetch(`/api/pan-keys?id=${encodeURIComponent(keyId)}`, {
          method: "DELETE",
          headers: getAuthHeaders(),
        });
        if (resp.ok) {
          showToast("已删除密钥");
          await fetchApiKeys();
        }
      } catch {
        showToast("删除失败");
      }
    }
  });

  // Admin unlock / lock
  optById("btnToggleAdmin")?.addEventListener("click", () => {
    if (state.isAdmin) {
      state.isAdmin = false;
      state.adminPassword = "";
      try {
        window.sessionStorage.removeItem(ADMIN_PWD_SESSION_KEY);
      } catch {
        // ignore
      }
      showToast("已锁定私密空间");
      void fetchPanList(true);
      void fetchPanClips(true);
      return;
    }
    requireAdmin(() => {
      showToast("管理权限已解锁");
    });
  });

  optById<HTMLFormElement>("adminUnlockForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const pwdInput = optById<HTMLInputElement>("adminPasswordInput");
    const submitBtn = optById<HTMLButtonElement>("adminSubmitBtn");
    const pwd = (pwdInput?.value || "").trim();
    if (!pwd) {
      showToast("请输入管理密码");
      return;
    }
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "验证中...";
    }

    state.adminPassword = pwd;
    await fetchPanList(true);

    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = "解锁";
    }

    if (state.isAdmin) {
      try {
        window.sessionStorage.setItem(ADMIN_PWD_SESSION_KEY, pwd);
      } catch {
        // ignore
      }
      closeModal("adminModal");
      void fetchPanClips(true);
      const pending = state.pendingAdminAction;
      state.pendingAdminAction = null;
      if (pending) pending();
      else showToast("已解锁私密空间与管理权限");
    } else {
      showToast("管理密码错误");
      if (pwdInput) {
        pwdInput.value = "";
        pwdInput.focus();
      }
    }
  });

  // Add external link modal
  optById("btnOpenLinkModal")?.addEventListener("click", () => {
    const form = optById<HTMLFormElement>("linkForm");
    form?.reset();
    openModal("linkModal");
    window.setTimeout(() => optById<HTMLInputElement>("linkNameInput")?.focus(), 40);
  });

  optById<HTMLFormElement>("linkForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = (optById<HTMLInputElement>("linkNameInput")?.value || "").trim();
    const url = (optById<HTMLInputElement>("linkUrlInput")?.value || "").trim();
    const category = (optById<HTMLSelectElement>("linkCatSelect")?.value || "other") as PanCategory;
    const visibility = (
      state.isAdmin ? optById<HTMLSelectElement>("linkVisSelect")?.value || "public" : "public"
    ) as PanVisibility;
    const note = (optById<HTMLInputElement>("linkNoteInput")?.value || "").trim();
    const submitBtn = optById<HTMLButtonElement>("linkSubmitBtn");

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "保存中...";
    }
    try {
      const resp = await fetch("/api/pan?action=link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...getAuthHeaders(),
        },
        body: JSON.stringify({
          name,
          url,
          category,
          visibility,
          folder_path: state.currentFolder,
          note,
        }),
      });
      const data = (await resp.json()) as PanUploadResponse;
      if (!resp.ok || data.status !== "ok") {
        showToast(data.error || "添加外链失败");
      } else {
        closeModal("linkModal");
        showToast(`已添加「${name}」`);
        await fetchPanList(true);
      }
    } catch {
      showToast("网络错误，保存失败");
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "保存资源";
      }
    }
  });

  // Edit file modal
  optById<HTMLFormElement>("editForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = optById<HTMLInputElement>("editFileId")?.value || "";
    const name = (optById<HTMLInputElement>("editNameInput")?.value || "").trim();
    const category = (optById<HTMLSelectElement>("editCatSelect")?.value || "other") as PanCategory;
    const visibility = (optById<HTMLSelectElement>("editVisSelect")?.value ||
      "public") as PanVisibility;
    const folderPath = (optById<HTMLInputElement>("editFolderInput")?.value || "").trim();
    const note = (optById<HTMLInputElement>("editNoteInput")?.value || "").trim();
    const submitBtn = optById<HTMLButtonElement>("editSubmitBtn");

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "保存中...";
    }
    try {
      const resp = await fetch("/api/pan", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...getAuthHeaders(),
        },
        body: JSON.stringify({ id, name, category, visibility, folder_path: folderPath, note }),
      });
      const data = (await resp.json()) as PanUploadResponse;
      if (!resp.ok || data.status !== "ok") {
        showToast(data.error || "保存失败");
      } else {
        closeModal("editModal");
        showToast("已保存修改");
        await fetchPanList(true);
      }
    } catch {
      showToast("网络错误，保存失败");
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "保存修改";
      }
    }
  });

  // Folder modal & breadcrumb navigation
  const openFolderModal = (
    mode: "create" | "rename",
    oldPath = "",
    visibility: PanVisibility = "public",
  ): void => {
    const modeEl = optById<HTMLInputElement>("folderModeInput");
    const oldEl = optById<HTMLInputElement>("folderOldPathInput");
    const nameEl = optById<HTMLInputElement>("folderNameInput");
    const visField = optById("folderVisField");
    const visEl = optById<HTMLSelectElement>("folderVisSelect");
    const titleEl = optById("folderModalTitle");
    const descEl = optById("folderModalDesc");
    const labelEl = optById("folderNameLabel");
    const submitBtn = optById<HTMLButtonElement>("folderSubmitBtn");

    if (modeEl) modeEl.value = mode;
    if (oldEl) oldEl.value = oldPath;

    if (mode === "rename") {
      if (titleEl) titleEl.textContent = "重命名 / 移动文件夹";
      if (descEl) {
        descEl.textContent = `修改目录 /${oldPath} 的路径，目录内全部文件与子目录将同步迁移。`;
      }
      if (labelEl) labelEl.textContent = "新目录路径";
      if (nameEl) nameEl.value = oldPath;
      if (visField) visField.hidden = true;
      if (visEl) visEl.value = visibility;
      if (submitBtn) submitBtn.textContent = "保存";
    } else {
      if (titleEl) titleEl.textContent = "新建文件夹";
      if (descEl) {
        descEl.textContent = state.currentFolder
          ? `将在 /${state.currentFolder} 下创建子文件夹，与 WebDAV 目录树实时同步。`
          : "在根目录下创建文件夹，支持多级路径（如 docs/2026），与 WebDAV 实时同步。";
      }
      if (labelEl) labelEl.textContent = "文件夹名称";
      if (nameEl) nameEl.value = "";
      if (visField) visField.hidden = !state.isAdmin;
      if (visEl) {
        visEl.value = state.visibility === "private" && state.isAdmin ? "private" : "public";
      }
      if (submitBtn) submitBtn.textContent = "创建";
    }

    openModal("folderModal");
    window.setTimeout(() => nameEl?.focus(), 40);
  };

  optById("panBreadcrumbs")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-crumb-path]");
    if (!btn) return;
    setCurrentFolder(btn.dataset.crumbPath || "");
  });

  optById("btnFolderUp")?.addEventListener("click", () => {
    if (!state.currentFolder) return;
    const parts = state.currentFolder.split("/");
    parts.pop();
    setCurrentFolder(parts.join("/"));
  });

  optById("btnNewFolder")?.addEventListener("click", () => {
    openFolderModal("create");
  });

  optById<HTMLFormElement>("folderForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const mode = optById<HTMLInputElement>("folderModeInput")?.value || "create";
    const oldPath = (optById<HTMLInputElement>("folderOldPathInput")?.value || "").trim();
    const rawName = (optById<HTMLInputElement>("folderNameInput")?.value || "").trim();
    const visibility = (
      state.isAdmin ? optById<HTMLSelectElement>("folderVisSelect")?.value || "public" : "public"
    ) as PanVisibility;
    const submitBtn = optById<HTMLButtonElement>("folderSubmitBtn");

    const cleanInput = normalizeFolderPathClient(rawName);
    if (!cleanInput) {
      showToast("请输入有效的文件夹名称");
      return;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = mode === "rename" ? "保存中..." : "创建中...";
    }

    try {
      if (mode === "rename") {
        const resp = await fetch("/api/pan?action=rename_folder", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
          body: JSON.stringify({
            old_path: oldPath,
            new_path: cleanInput,
            visibility,
          }),
        });
        const data = (await resp.json()) as PanFolderResponse;
        if (!resp.ok || data.status !== "ok") {
          showToast(data.error || "重命名文件夹失败");
        } else {
          closeModal("folderModal");
          if (state.currentFolder === oldPath || state.currentFolder.startsWith(`${oldPath}/`)) {
            setCurrentFolder(`${cleanInput}${state.currentFolder.slice(oldPath.length)}`);
          }
          showToast(`已将目录重命名为 /${cleanInput}`);
          await fetchPanList(true);
        }
      } else {
        const fullPath = state.currentFolder ? `${state.currentFolder}/${cleanInput}` : cleanInput;
        const resp = await fetch("/api/pan?action=mkdir", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
          body: JSON.stringify({ path: fullPath, visibility }),
        });
        const data = (await resp.json()) as PanFolderResponse;
        if (!resp.ok || data.status !== "ok") {
          showToast(data.error || "创建文件夹失败");
        } else {
          closeModal("folderModal");
          showToast(`已创建文件夹 /${fullPath}`);
          await fetchPanList(true);
        }
      }
    } catch {
      showToast("网络错误，操作失败");
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = mode === "rename" ? "保存" : "创建";
      }
    }
  });

  // Batch management controls
  optById("btnBatchMode")?.addEventListener("click", () => {
    state.batchMode = !state.batchMode;
    if (!state.batchMode) {
      clearBatchSelection();
    }
    renderFileList();
  });

  optById("btnBatchSelectAll")?.addEventListener("click", () => {
    const { subfolders, visible } = getCurrentViewBatchTargets();
    const totalVisible = subfolders.length + visible.length;
    const allSelected =
      totalVisible > 0 &&
      subfolders.every((f) => state.selectedFolders.has(f.path)) &&
      visible.every((f) => state.selectedFileIds.has(f.id));
    if (allSelected) {
      clearBatchSelection();
    } else {
      for (const f of subfolders) {
        state.selectedFolders.set(f.path, f.visibility);
      }
      for (const file of visible) {
        state.selectedFileIds.add(file.id);
      }
    }
    renderFileList();
  });

  optById("btnBatchClear")?.addEventListener("click", () => {
    clearBatchSelection();
    renderFileList();
  });

  optById("btnBatchZip")?.addEventListener("click", () => {
    void runBatchZipDownload();
  });

  optById("btnBatchCopyLinks")?.addEventListener("click", () => {
    void runBatchCopyLinks();
  });

  optById("btnBatchMove")?.addEventListener("click", () => {
    if (getSelectedCount() === 0) return;
    requireAdmin(() => {
      const input = optById<HTMLInputElement>("batchMoveTargetInput");
      if (input) input.value = state.currentFolder;
      openModal("batchMoveModal");
      window.setTimeout(() => input?.focus(), 40);
    });
  });

  optById<HTMLFormElement>("batchMoveForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const rawTarget = (optById<HTMLInputElement>("batchMoveTargetInput")?.value || "").trim();
    const targetFolder = normalizeFolderPathClient(rawTarget);
    const submitBtn = optById<HTMLButtonElement>("batchMoveSubmitBtn");
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "移动中...";
    }
    const ok = await runBatchMutation({ op: "move", target_folder: targetFolder });
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = "确认移动";
    }
    if (ok) {
      closeModal("batchMoveModal");
      showToast(targetFolder ? `已移动至 /${targetFolder}` : "已移动至根目录");
    }
  });

  optById("btnBatchSetPublic")?.addEventListener("click", () => {
    if (getSelectedCount() === 0) return;
    requireAdmin(async () => {
      const ok = await runBatchMutation({ op: "visibility", visibility: "public" });
      if (ok) showToast("已批量设为公开");
    });
  });

  optById("btnBatchSetPrivate")?.addEventListener("click", () => {
    if (getSelectedCount() === 0) return;
    requireAdmin(async () => {
      const ok = await runBatchMutation({ op: "visibility", visibility: "private" });
      if (ok) showToast("已批量设为私密");
    });
  });

  optById("btnBatchDelete")?.addEventListener("click", () => {
    const count = getSelectedCount();
    if (count === 0) return;
    requireAdmin(async () => {
      if (
        !window.confirm(
          `确定永久删除选中的 ${count} 个项目（含选中文件夹内的全部子文件）吗？此操作无法撤销。`,
        )
      ) {
        return;
      }
      const ok = await runBatchMutation({ op: "delete" });
      if (ok) showToast("已批量删除所选项目");
    });
  });

  // Batch checkbox change delegation
  optById("panFileList")?.addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    if (!input.classList.contains("pan-batch-check")) return;
    const kind = input.dataset.selectKind;
    if (kind === "file") {
      const id = input.dataset.id || "";
      if (!id) return;
      if (input.checked) state.selectedFileIds.add(id);
      else state.selectedFileIds.delete(id);
    } else if (kind === "folder") {
      const folder = input.dataset.folder || "";
      const vis = (input.dataset.vis === "private" ? "private" : "public") as PanVisibility;
      if (!folder) return;
      if (input.checked) state.selectedFolders.set(folder, vis);
      else state.selectedFolders.delete(folder);
    }
    renderFileList();
  });

  // File & folder row delegated actions
  optById("panFileList")?.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest(".pan-batch-check-wrap")) return;
    const target = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!target) return;
    const act = target.dataset.act;

    if (act === "toggle-select-file") {
      const id = target.dataset.id || "";
      if (!id) return;
      if (state.selectedFileIds.has(id)) state.selectedFileIds.delete(id);
      else state.selectedFileIds.add(id);
      renderFileList();
      return;
    }

    if (act === "toggle-select-folder") {
      const folder = target.dataset.folder || "";
      const vis = (target.dataset.vis === "private" ? "private" : "public") as PanVisibility;
      if (!folder) return;
      if (state.selectedFolders.has(folder)) state.selectedFolders.delete(folder);
      else state.selectedFolders.set(folder, vis);
      renderFileList();
      return;
    }

    if (act === "open-folder") {
      const folder = target.dataset.folder || "";
      state.query = "";
      const searchInput = optById<HTMLInputElement>("panSearchInput");
      const searchClear = optById("panSearchClear");
      if (searchInput) searchInput.value = "";
      if (searchClear) searchClear.hidden = true;
      setCurrentFolder(folder);
      return;
    }

    if (act === "rename-folder") {
      const folder = target.dataset.folder || "";
      const vis = (target.dataset.vis === "private" ? "private" : "public") as PanVisibility;
      if (!folder) return;
      requireAdmin(() => {
        openFolderModal("rename", folder, vis);
      });
      return;
    }

    if (act === "delete-folder") {
      const folder = target.dataset.folder || "";
      const vis = (target.dataset.vis === "private" ? "private" : "public") as PanVisibility;
      if (!folder) return;
      requireAdmin(async () => {
        if (!window.confirm(`确定永久删除文件夹 /${folder} 及其内部所有文件吗？此操作无法撤销。`)) {
          return;
        }
        try {
          const resp = await fetch(
            `/api/pan?folder=${encodeURIComponent(folder)}&visibility=${encodeURIComponent(vis)}`,
            {
              method: "DELETE",
              headers: getAuthHeaders(),
            },
          );
          const data = (await resp.json()) as PanFolderResponse;
          if (!resp.ok || data.status !== "ok") {
            showToast(data.error || "删除文件夹失败");
          } else {
            if (state.currentFolder === folder || state.currentFolder.startsWith(`${folder}/`)) {
              const parts = folder.split("/");
              parts.pop();
              setCurrentFolder(parts.join("/"));
            }
            showToast(`已删除文件夹 /${folder}`);
            await fetchPanList(true);
          }
        } catch {
          showToast("删除文件夹失败");
        }
      });
      return;
    }

    const id = target.dataset.id;
    const file = state.files.find((f) => f.id === id);
    if (!file) return;

    if (act === "preview") {
      void openPreviewModal(file);
    } else if (act === "copy") {
      const fullUrl = `${window.location.origin}${buildFriendlyDirectUrl(file, false)}`;
      void copyToClipboard(fullUrl).then((ok) => {
        showToast(ok ? "友好直链已复制到剪贴板" : "复制失败");
      });
    } else if (act === "toggle-vis") {
      requireAdmin(() => {
        void toggleFileVisibility(file);
      });
    } else if (act === "edit") {
      requireAdmin(() => {
        openEditModal(file);
      });
    } else if (act === "delete") {
      requireAdmin(() => {
        void deleteFileWithAuth(file);
      });
    }
  });

  // Temporary shared clipboard modal
  const clipModal = optById("clipModal");
  const clipTextInput = optById<HTMLTextAreaElement>("clipTextInput");
  const clipImageInput = optById<HTMLInputElement>("clipImageInput");

  optById("btnOpenClipModal")?.addEventListener("click", () => {
    openModal("clipModal");
    void fetchPanClips();
    window.setTimeout(() => clipTextInput?.focus(), 40);
  });

  optById("btnRefreshClips")?.addEventListener("click", () => {
    void fetchPanClips().then(() => showToast("剪切板已刷新"));
  });

  optById("btnPickClipImage")?.addEventListener("click", () => clipImageInput?.click());
  optById("btnClearClipImage")?.addEventListener("click", () => setClipPastedImage(null));

  clipImageInput?.addEventListener("change", () => {
    const file = clipImageInput.files?.[0] ?? null;
    setClipPastedImage(file);
    clipImageInput.value = "";
  });

  window.addEventListener("paste", (e) => {
    if (!clipModal || clipModal.hidden) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        const blob = item.getAsFile();
        if (blob) {
          e.preventDefault();
          setClipPastedImage(blob);
          showToast("已粘贴截图，点击「发布剪切板」即可共享");
          return;
        }
      }
    }
  });

  optById<HTMLFormElement>("clipForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const content = clipTextInput?.value || "";
    const imageFile = state.clipPastedFile;
    if (!content.trim() && !imageFile) {
      showToast("请输入文字内容或粘贴截图图片");
      return;
    }

    const ttlMinutes = Number.parseInt(
      optById<HTMLSelectElement>("clipTtlSelect")?.value || "1440",
      10,
    );
    const burnAfterRead = Boolean(optById<HTMLInputElement>("clipBurnCheck")?.checked);
    const visibility: PanVisibility =
      state.isAdmin && optById<HTMLInputElement>("clipPrivateCheck")?.checked
        ? "private"
        : "public";

    const submitBtn = optById<HTMLButtonElement>("btnSaveClip");
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "发布中...";
    }

    try {
      let resp: Response;
      if (imageFile) {
        const fd = new FormData();
        fd.append("content", content);
        fd.append("image", imageFile, imageFile.name || "screenshot.png");
        fd.append("ttlMinutes", String(ttlMinutes));
        if (burnAfterRead) fd.append("burn_after_read", "1");
        fd.append("visibility", visibility);
        resp = await fetch(`${storageOrigin(window.location.origin)}/api/pan-clips`, {
          method: "POST",
          headers: getAuthHeaders(),
          body: fd,
        });
      } else {
        resp = await fetch("/api/pan-clips", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
          body: JSON.stringify({
            content,
            ttlMinutes,
            burn_after_read: burnAfterRead,
            visibility,
          }),
        });
      }

      const data = (await resp.json()) as PanClipCreateResponse;
      if (!resp.ok || data.status !== "ok") {
        showToast(data.error || "发布剪切板失败");
      } else {
        if (clipTextInput) clipTextInput.value = "";
        setClipPastedImage(null);
        const burnChk = optById<HTMLInputElement>("clipBurnCheck");
        if (burnChk) burnChk.checked = false;
        showToast("已发布到临时共享剪切板");
        await fetchPanClips(true);
      }
    } catch {
      showToast("网络错误，发布失败");
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "发布剪切板";
      }
    }
  });

  optById("clipList")?.addEventListener("click", async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!btn) return;
    const act = btn.dataset.act;
    const id = btn.dataset.id || "";
    const clip = state.clips.find((c) => c.id === id);
    if (!clip) return;

    if (act === "clip-copy-text") {
      const ok = await copyToClipboard(clip.content);
      showToast(ok ? "文字已复制到剪贴板" : "复制失败");
    } else if (act === "clip-copy-img") {
      if (!clip.image_url) return;
      const ok = await copyImageUrlToClipboard(clip.image_url);
      showToast(ok ? "截图已复制到剪贴板" : "当前浏览器不支持直拷图片，请点「下载图片」");
    } else if (act === "clip-dl-img") {
      if (!clip.image_url) return;
      const a = document.createElement("a");
      a.href = clip.image_url;
      const ext = clip.image_mime.includes("jpeg")
        ? "jpg"
        : clip.image_mime.includes("webp")
          ? "webp"
          : "png";
      a.download = `${clip.id}.${ext}`;
      a.click();
    } else if (act === "clip-consume") {
      try {
        const resp = await fetch("/api/pan-clips?action=consume", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...getAuthHeaders(),
          },
          body: JSON.stringify({ id: clip.id }),
        });
        const data = (await resp.json()) as PanClipConsumeResponse;
        if (!resp.ok || data.status !== "ok" || !data.clip) {
          showToast(data.error || "提取失败或内容已被销毁");
          await fetchPanClips(true);
          return;
        }
        if (data.clip.content) {
          await copyToClipboard(data.clip.content);
        }
        showBurnedReveal(data.clip, data.image_data_url);
        showToast(data.clip.content ? "已提取并复制，云端副本已销毁" : "已提取，云端副本已销毁");
        await fetchPanClips(true);
      } catch {
        showToast("提取失败");
      }
    } else if (act === "clip-delete") {
      requireAdmin(async () => {
        try {
          const resp = await fetch(`/api/pan-clips?id=${encodeURIComponent(clip.id)}`, {
            method: "DELETE",
            headers: getAuthHeaders(),
          });
          const data = (await resp.json()) as { status?: string; error?: string };
          if (!resp.ok || data.status !== "ok") {
            showToast(data.error || "删除失败");
          } else {
            showToast("已删除该条剪切板");
            await fetchPanClips(true);
          }
        } catch {
          showToast("删除失败");
        }
      });
    }
  });

  // Modal close handlers
  for (const closeBtn of document.querySelectorAll<HTMLElement>("[data-close-modal]")) {
    closeBtn.addEventListener("click", () => {
      const targetId = closeBtn.dataset.closeModal;
      if (targetId) closeModal(targetId);
    });
  }
  for (const backdrop of document.querySelectorAll<HTMLElement>(".pan-modal-backdrop")) {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal(backdrop.id);
    });
  }
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      for (const id of [
        "batchMoveModal",
        "folderModal",
        "clipModal",
        "apiModal",
        "previewModal",
        "editModal",
        "linkModal",
        "adminModal",
      ]) {
        const el = optById(id);
        if (el && !el.hidden) closeModal(id);
      }
    }
  });
}

bindEvents();
hydratePanListCache();
void fetchPanList();
void fetchPanClips(true);
if (new URLSearchParams(window.location.search).get("clip") === "1") {
  openModal("clipModal");
  void fetchPanClips();
}
