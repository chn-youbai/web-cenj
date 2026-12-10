/**
 * 游乐场小游戏（2048 / 航拍拼图 / 记忆翻卡）本地与云端纪录统一管理模块
 * - 本地纪录：持久化在浏览器 localStorage（保留原有 Key 向下兼容）
 * - 云端纪录：全站共享 Cloudflare D1 纪录（/api/game-records），匿名静默刷新并弹轻量 Toast 庆祝
 */

import { postJson, requestJson } from "@/core/api";
import { getStorageItem, setStorageItem } from "@/core/storage";
import { showToast } from "@/core/toast";
import type {
  GameRecordSubmitResponse,
  GameRecordsMap,
  GameRecordsResponse,
  PlaygroundGameRecordId,
} from "@shared/types";

const LOCAL_KEYS: Record<PlaygroundGameRecordId, string> = {
  "2048": "cenj_game_2048_best_v1",
  puzzle: "cenj_game_puzzle_best_v1",
  memory: "cenj_game_memory_best_v1",
};

const HIGHER_IS_BETTER: Record<PlaygroundGameRecordId, boolean> = {
  "2048": true,
  puzzle: false,
  memory: false,
};

const GAME_LABELS: Record<PlaygroundGameRecordId, string> = {
  "2048": "2048",
  puzzle: "航拍拼图",
  memory: "记忆翻卡",
};

type CloudListener = (records: GameRecordsMap, loaded: boolean) => void;

const cloudRecords: GameRecordsMap = {
  "2048": null,
  puzzle: null,
  memory: null,
};

let cloudLoaded = false;
let cloudAvailable = true;
let initPromise: Promise<void> | null = null;
const listeners = new Set<CloudListener>();

const scheduledTimers = new Map<PlaygroundGameRecordId, number>();
const pendingValues = new Map<PlaygroundGameRecordId, number>();
const lastToastAt = new Map<PlaygroundGameRecordId, number>();
let pageHideBound = false;

export function isBetterRecord(
  gameId: PlaygroundGameRecordId,
  candidate: number,
  current: number | null,
): boolean {
  if (!Number.isFinite(candidate) || candidate <= 0) return false;
  if (current === null || current <= 0) return true;
  return HIGHER_IS_BETTER[gameId] ? candidate > current : candidate < current;
}

export function formatRecordValue(gameId: PlaygroundGameRecordId, value: number | null): string {
  if (value === null || value <= 0) return "--";
  return gameId === "2048" ? String(value) : `${value} 步`;
}

export function getLocalRecord(gameId: PlaygroundGameRecordId): number | null {
  const raw = Number.parseInt(getStorageItem(LOCAL_KEYS[gameId]) || "0", 10);
  return Number.isFinite(raw) && raw > 0 ? raw : null;
}

export function updateLocalRecord(
  gameId: PlaygroundGameRecordId,
  candidate: number,
): { updated: boolean; best: number | null } {
  const current = getLocalRecord(gameId);
  const val = Math.trunc(candidate);
  if (isBetterRecord(gameId, val, current)) {
    setStorageItem(LOCAL_KEYS[gameId], String(val));
    return { updated: true, best: val };
  }
  return { updated: false, best: current };
}

export function getCloudRecordValue(gameId: PlaygroundGameRecordId): number | null {
  return cloudRecords[gameId]?.best_value ?? null;
}

export function isCloudLoaded(): boolean {
  return cloudLoaded;
}

function notifyListeners(): void {
  const snapshot: GameRecordsMap = {
    "2048": cloudRecords["2048"],
    puzzle: cloudRecords.puzzle,
    memory: cloudRecords.memory,
  };
  for (const fn of listeners) {
    fn(snapshot, cloudLoaded);
  }
}

export function subscribeCloudRecords(listener: CloudListener): () => void {
  listeners.add(listener);
  listener(
    {
      "2048": cloudRecords["2048"],
      puzzle: cloudRecords.puzzle,
      memory: cloudRecords.memory,
    },
    cloudLoaded,
  );
  return () => {
    listeners.delete(listener);
  };
}

function applyRecordsSnapshot(map: GameRecordsMap): void {
  cloudRecords["2048"] = map["2048"] ?? null;
  cloudRecords.puzzle = map.puzzle ?? null;
  cloudRecords.memory = map.memory ?? null;
}

function bindPageHideFlush(): void {
  if (pageHideBound || typeof window === "undefined") return;
  pageHideBound = true;
  window.addEventListener("pagehide", () => {
    if (!cloudAvailable) return;
    for (const [gameId, val] of pendingValues.entries()) {
      const timer = scheduledTimers.get(gameId);
      if (timer !== undefined) {
        window.clearTimeout(timer);
        scheduledTimers.delete(gameId);
      }
      pendingValues.delete(gameId);
      void fetch("/api/game-records", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gameId, value: val }),
        keepalive: true,
      }).catch(() => undefined);
    }
  });
}

const ALL_GAME_IDS: readonly PlaygroundGameRecordId[] = ["2048", "puzzle", "memory"];

async function syncBetterLocalRecordsToCloud(): Promise<void> {
  if (!cloudAvailable) return;
  let syncedCount = 0;
  for (const gameId of ALL_GAME_IDS) {
    const localBest = getLocalRecord(gameId);
    if (localBest === null) continue;
    if (!isBetterRecord(gameId, localBest, getCloudRecordValue(gameId))) continue;
    const updated = await submitCloudRecord(gameId, localBest, { silent: true });
    if (updated) syncedCount += 1;
  }
  if (syncedCount > 0) {
    showToast("已自动将本地最佳纪录同步至云端", 2400);
  }
}

export function initCloudRecords(): Promise<void> {
  bindPageHideFlush();
  if (initPromise) return initPromise;
  initPromise = requestJson<GameRecordsResponse>("/api/game-records", { timeoutMs: 10000 })
    .then(async (resp) => {
      if (resp.status === "local_only") {
        cloudAvailable = false;
      } else if (resp.status === "ok" && resp.records) {
        cloudAvailable = true;
        applyRecordsSnapshot(resp.records);
      }
      cloudLoaded = true;
      notifyListeners();
      if (cloudAvailable) {
        await syncBetterLocalRecordsToCloud();
      }
    })
    .catch(() => {
      cloudLoaded = true;
      notifyListeners();
    });
  return initPromise;
}

function maybeCelebrateCloudRecord(
  gameId: PlaygroundGameRecordId,
  value: number,
  throttleMs: number,
): void {
  const now = Date.now();
  const prev = lastToastAt.get(gameId) ?? 0;
  if (throttleMs > 0 && now - prev < throttleMs) return;
  lastToastAt.set(gameId, now);
  const formatted = gameId === "2048" ? `${value} 分` : `${value} 步`;
  showToast(`刷新全站${GAME_LABELS[gameId]}云端纪录：${formatted}！`, 2600);
}

/** 立即向云端提交破纪录成绩 */
export async function submitCloudRecord(
  gameId: PlaygroundGameRecordId,
  candidate: number,
  options?: { toastThrottleMs?: number; silent?: boolean },
): Promise<boolean> {
  if (!cloudAvailable) return false;
  const val = Math.trunc(candidate);
  if (!isBetterRecord(gameId, val, getCloudRecordValue(gameId))) {
    return false;
  }

  try {
    const resp = await postJson<GameRecordSubmitResponse>(
      "/api/game-records",
      { gameId, value: val },
      { timeoutMs: 10000 },
    );
    if (resp.status === "local_only") {
      cloudAvailable = false;
      return false;
    }
    if (resp.status === "ok" && resp.records) {
      applyRecordsSnapshot(resp.records);
      cloudLoaded = true;
      notifyListeners();
      if (resp.updated && !options?.silent) {
        maybeCelebrateCloudRecord(gameId, val, options?.toastThrottleMs ?? 0);
      }
      return resp.updated;
    }
  } catch {
    // 离线或网络抖动时静默降级，不影响本地畅玩
  }
  return false;
}

/** 为高频得分游戏（2048）防抖提交云端纪录，避免每次合并都发请求 */
export function scheduleCloudRecordSubmit(
  gameId: PlaygroundGameRecordId,
  candidate: number,
  delayMs = 1500,
): void {
  if (!cloudAvailable) return;
  const val = Math.trunc(candidate);
  if (!isBetterRecord(gameId, val, getCloudRecordValue(gameId))) {
    return;
  }

  const prevPending = pendingValues.get(gameId) ?? null;
  if (prevPending !== null && !isBetterRecord(gameId, val, prevPending)) {
    return;
  }
  pendingValues.set(gameId, val);

  const existingTimer = scheduledTimers.get(gameId);
  if (existingTimer !== undefined) {
    window.clearTimeout(existingTimer);
  }
  const timer = window.setTimeout(() => {
    scheduledTimers.delete(gameId);
    const latest = pendingValues.get(gameId);
    pendingValues.delete(gameId);
    if (latest !== undefined) {
      void submitCloudRecord(gameId, latest, { toastThrottleMs: 8000 });
    }
  }, delayMs);
  scheduledTimers.set(gameId, timer);
}

/** 棋局结束或重开时立即刷写未提交的防抖云端成绩 */
export function flushScheduledCloudSubmit(
  gameId: PlaygroundGameRecordId,
  fallbackCandidate?: number,
): void {
  const existingTimer = scheduledTimers.get(gameId);
  if (existingTimer !== undefined) {
    window.clearTimeout(existingTimer);
    scheduledTimers.delete(gameId);
  }
  let target = pendingValues.get(gameId) ?? null;
  pendingValues.delete(gameId);

  if (
    fallbackCandidate !== undefined &&
    isBetterRecord(gameId, Math.trunc(fallbackCandidate), target)
  ) {
    target = Math.trunc(fallbackCandidate);
  }

  if (target !== null && isBetterRecord(gameId, target, getCloudRecordValue(gameId))) {
    void submitCloudRecord(gameId, target, { toastThrottleMs: 4000 });
  }
}
