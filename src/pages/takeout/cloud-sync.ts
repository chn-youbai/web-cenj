import { normalizeToPayloadV2 } from "./migrate";
import { applyPayloadV2, exportPayloadV2, saveLocalData, state } from "./store";

let isSyncing = false;
let debounceTimer: number | null = null;
let toastNotifier: (msg: string) => void = () => {};

export function registerSyncToast(fn: (msg: string) => void): void {
  toastNotifier = fn;
}

function updateSyncBadge(mode: "idle" | "syncing" | "synced" | "offline", text: string): void {
  const badge = document.getElementById("cloud-sync-badge");
  if (!badge) return;
  badge.className = `tk-sync-badge is-${mode}`;
  badge.textContent = text;
}

function formatShortTime(isoOrNow?: string): string {
  const d = isoOrNow ? new Date(isoOrNow) : new Date();
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export async function syncToCloud(isManual = false): Promise<boolean> {
  if (isSyncing) return false;
  isSyncing = true;
  updateSyncBadge("syncing", "同步中…");

  const payload = exportPayloadV2();

  try {
    const resp = await fetch("/api/takeout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (resp.ok) {
      const json = (await resp.json()) as {
        status?: string;
        revision?: number;
        updateTime?: string;
      };
      if (typeof json.revision === "number" && json.revision > 0) {
        state.revision = json.revision;
      }
      if (typeof json.updateTime === "string" && json.updateTime) {
        state.lastSyncedAt = json.updateTime;
      }
      state.dirty = false;
      saveLocalData();
      updateSyncBadge(
        "synced",
        `已同步 ${formatShortTime(state.lastSyncedAt)} · v${state.revision}`,
      );
      if (isManual) toastNotifier("云端账本已同步");
      return true;
    }

    updateSyncBadge("offline", "本地已存");
    if (isManual) toastNotifier("云端暂不可用，已保存到本地");
    return false;
  } catch {
    updateSyncBadge("offline", "离线模式");
    if (isManual) toastNotifier("网络离线，已保存至本地");
    return false;
  } finally {
    isSyncing = false;
  }
}

export async function fetchFromCloud(
  onDataUpdated: () => void,
  forceApply = false,
): Promise<boolean> {
  if (isSyncing) return false;
  updateSyncBadge("syncing", "拉取云端…");

  try {
    const resp = await fetch("/api/takeout", { cache: "no-store" });
    if (!resp.ok) {
      updateSyncBadge("offline", "本地模式");
      return false;
    }

    const raw = (await resp.json()) as Record<string, unknown>;
    const cloudPayload = normalizeToPayloadV2(raw);

    if (cloudPayload) {
      const shouldApply =
        forceApply ||
        (!state.dirty &&
          (cloudPayload.revision !== state.revision ||
            (state.batches.length === 0 && cloudPayload.batches.length > 0)));

      if (shouldApply) {
        applyPayloadV2(cloudPayload, false);
        onDataUpdated();
        updateSyncBadge(
          "synced",
          `已同步 ${formatShortTime(cloudPayload.updateTime)} · v${cloudPayload.revision}`,
        );
        return true;
      }

      if (state.dirty) {
        // Push local unsynced changes immediately
        await syncToCloud(false);
        return true;
      }

      updateSyncBadge(
        "synced",
        `已同步 ${formatShortTime(cloudPayload.updateTime)} · v${cloudPayload.revision}`,
      );
      return true;
    }

    // Cloud is empty: push local data if we have any
    if (state.batches.length > 0 || state.dirty) {
      await syncToCloud(false);
    } else {
      updateSyncBadge("synced", "云端就绪");
    }
    return true;
  } catch {
    updateSyncBadge("offline", "离线模式");
    return false;
  }
}

export function saveData(autoSync = true): void {
  state.dirty = true;
  saveLocalData();
  if (!autoSync) return;

  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
  }
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    void syncToCloud(false);
  }, 350);
}
