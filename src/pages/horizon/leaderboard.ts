/**
 * 地平线（Horizon）— 多赛道隔离本地最佳纪录、版本化幽灵车轨迹持久化、车库配置兼容迁移 + Cloudflare D1 分榜同步
 *
 * 本地存档兼容策略：
 * - 原图（twilight_lake, v2）严格继承既有键：cenj_horizon_best_v2 / cenj_horizon_ghost_v2 / cenj_horizon_landmarks_v2
 * - 新图（tidal_coast 等）使用独立且带路线几何版本号的键，避免切图串数据或路线微调后回放错位
 * - 旧版 cenj_horizon_garage_v2 缺少 modelId / trackId 时自动回退至 ferrari_458 + twilight_lake，完整保留已有调校与配色
 */

import { postJson, requestJson } from "@/core/api";
import { getStorageItem, setStorageItem } from "@/core/storage";
import type {
  HorizonCarId,
  HorizonCategory,
  HorizonLeaderboardResponse,
  HorizonLeaderboardsMap,
  HorizonModelId,
  HorizonSubmitResponse,
  HorizonTrackId,
} from "@shared/types";
import { getCarSpec, normalizeModelId } from "./cars";
import type { GhostRun } from "./physics";
import { getHorizonTrack, normalizeTrackId } from "./world-data";

const KEY_NICKNAME = "cenj_horizon_nick_v1";
const KEY_GARAGE = "cenj_horizon_garage_v2";

// 暮光湖环线（v2）历史存档键（保持 100% 向后兼容）
const KEY_TWILIGHT_BEST_V2 = "cenj_horizon_best_v2";
const KEY_TWILIGHT_GHOST_V2 = "cenj_horizon_ghost_v2";
const KEY_TWILIGHT_LANDMARKS_V2 = "cenj_horizon_landmarks_v2";

export interface LocalBestScores {
  speed_trap: number | null;
  drift_score: number | null;
  lap_time: number | null;
}

export interface GaragePrefs {
  trackId: HorizonTrackId;
  modelId: HorizonModelId;
  carId: HorizonCarId;
  paintHex: string;
  rimHex: string;
}

export function resolveTrackStorageKeys(trackId: HorizonTrackId): {
  bestKey: string;
  ghostKey: string;
  landmarksKey: string;
  trackVersion: number;
} {
  const track = getHorizonTrack(trackId);
  if (track.id === "twilight_lake" && track.version === 2) {
    return {
      bestKey: KEY_TWILIGHT_BEST_V2,
      ghostKey: KEY_TWILIGHT_GHOST_V2,
      landmarksKey: KEY_TWILIGHT_LANDMARKS_V2,
      trackVersion: track.version,
    };
  }
  return {
    bestKey: `cenj_horizon_best_${track.id}_v${track.version}`,
    ghostKey: `cenj_horizon_ghost_${track.id}_v${track.version}`,
    landmarksKey: `cenj_horizon_landmarks_${track.id}_v${track.version}`,
    trackVersion: track.version,
  };
}

export function formatHorizonScore(category: HorizonCategory, score: number | null): string {
  if (score === null || !Number.isFinite(score) || score <= 0) return "--";
  if (category === "speed_trap") return `${Math.round(score)} km/h`;
  if (category === "drift_score") return `${Math.round(score).toLocaleString()} pts`;
  return formatLapTimeMs(score);
}

export function formatLapTimeMs(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const mins = Math.floor(safe / 60_000);
  const secs = Math.floor((safe % 60_000) / 1000);
  const millis = safe % 1000;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

export function getDriverNickname(): string {
  return (getStorageItem(KEY_NICKNAME) || "").trim() || "匿名车手";
}

export function saveDriverNickname(raw: string): string {
  let filtered = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    const ch = raw[i];
    if (code >= 32 && code !== 127 && ch !== "<" && ch !== ">") {
      filtered += ch;
    }
  }
  const clean = filtered.replace(/\s+/g, " ").trim().slice(0, 16);
  const finalName = clean || "匿名车手";
  setStorageItem(KEY_NICKNAME, finalName);
  return finalName;
}

export function loadLocalBests(trackId: HorizonTrackId = "twilight_lake"): LocalBestScores {
  try {
    const { bestKey } = resolveTrackStorageKeys(trackId);
    const raw = getStorageItem(bestKey);
    if (!raw) return { speed_trap: null, drift_score: null, lap_time: null };
    const parsed = JSON.parse(raw) as Partial<LocalBestScores>;
    return {
      speed_trap: typeof parsed.speed_trap === "number" ? parsed.speed_trap : null,
      drift_score: typeof parsed.drift_score === "number" ? parsed.drift_score : null,
      lap_time: typeof parsed.lap_time === "number" ? parsed.lap_time : null,
    };
  } catch {
    return { speed_trap: null, drift_score: null, lap_time: null };
  }
}

export function saveLocalBest(
  category: HorizonCategory,
  score: number,
  trackId: HorizonTrackId = "twilight_lake",
): { updated: boolean; bests: LocalBestScores } {
  const { bestKey } = resolveTrackStorageKeys(trackId);
  const bests = loadLocalBests(trackId);
  const prev = bests[category];
  const higherIsBetter = category !== "lap_time";
  const improved = prev === null || (higherIsBetter ? score > prev : score < prev);
  if (improved) {
    bests[category] = Math.round(score);
    setStorageItem(bestKey, JSON.stringify(bests));
  }
  return { updated: improved, bests };
}

export function loadBestGhost(trackId: HorizonTrackId = "twilight_lake"): GhostRun | null {
  try {
    const { ghostKey, trackVersion } = resolveTrackStorageKeys(trackId);
    const raw = getStorageItem(ghostKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GhostRun;
    if (
      parsed &&
      typeof parsed.lapMs === "number" &&
      Array.isArray(parsed.frames) &&
      parsed.frames.length >= 4
    ) {
      // 若存档携带了 trackVersion 且与当前路线几何版本不一致，自动失效以防错位回放；旧版无字段存档在 twilight_lake v2 下无缝兼容
      if (parsed.trackVersion !== undefined && parsed.trackVersion !== trackVersion) {
        return null;
      }
      return parsed;
    }
  } catch {
    // ignore corrupt ghost
  }
  return null;
}

export function saveBestGhost(
  run: GhostRun,
  trackId: HorizonTrackId = "twilight_lake",
  modelId?: HorizonModelId,
): void {
  try {
    const { ghostKey, trackVersion } = resolveTrackStorageKeys(trackId);
    const compact: GhostRun = {
      lapMs: Math.round(run.lapMs),
      trackVersion,
      modelId: modelId ?? run.modelId ?? "ferrari_458",
      frames: run.frames.map((f) => ({
        t: Math.round(f.t),
        x: Math.round(f.x * 100) / 100,
        y: Math.round(f.y * 100) / 100,
        z: Math.round(f.z * 100) / 100,
        yaw: Math.round(f.yaw * 1000) / 1000,
        pitch: Math.round(f.pitch * 1000) / 1000,
        roll: Math.round(f.roll * 1000) / 1000,
        frac: Math.round(f.frac * 10000) / 10000,
      })),
    };
    setStorageItem(ghostKey, JSON.stringify(compact));
  } catch {
    // storage quota fallback
  }
}

export function loadGaragePrefs(): GaragePrefs {
  try {
    const raw = getStorageItem(KEY_GARAGE);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<GaragePrefs>;
      if (parsed.carId && typeof parsed.paintHex === "string") {
        const validCar = getCarSpec(parsed.carId);
        return {
          trackId: normalizeTrackId(parsed.trackId),
          modelId: normalizeModelId(parsed.modelId),
          carId: validCar.id,
          paintHex: parsed.paintHex,
          rimHex: typeof parsed.rimHex === "string" ? parsed.rimHex : "#2d3340",
        };
      }
    }
  } catch {
    // fallback default
  }
  return {
    trackId: "twilight_lake",
    modelId: "ferrari_458",
    carId: "apex_gtr",
    paintHex: "#c8102e",
    rimHex: "#2d3340",
  };
}

export function saveGaragePrefs(prefs: GaragePrefs): void {
  setStorageItem(KEY_GARAGE, JSON.stringify(prefs));
}

export function loadDiscoveredLandmarks(trackId: HorizonTrackId = "twilight_lake"): Set<string> {
  try {
    const { landmarksKey } = resolveTrackStorageKeys(trackId);
    const raw = getStorageItem(landmarksKey);
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as unknown;
    if (Array.isArray(arr)) {
      return new Set(arr.filter((v): v is string => typeof v === "string"));
    }
  } catch {
    // ignore
  }
  return new Set();
}

export function saveDiscoveredLandmarks(
  set: Set<string>,
  trackId: HorizonTrackId = "twilight_lake",
): void {
  const { landmarksKey } = resolveTrackStorageKeys(trackId);
  setStorageItem(landmarksKey, JSON.stringify(Array.from(set)));
}

export function emptyLeaderboards(): HorizonLeaderboardsMap {
  return { speed_trap: [], drift_score: [], lap_time: [] };
}

export async function fetchHorizonLeaderboards(trackId: HorizonTrackId = "twilight_lake"): Promise<{
  status: "ok" | "local_only" | "error";
  trackId: HorizonTrackId;
  leaderboards: HorizonLeaderboardsMap;
}> {
  try {
    const query = `?track=${encodeURIComponent(trackId)}`;
    const resp = await requestJson<HorizonLeaderboardResponse>(`/api/horizon${query}`);
    if (resp.status === "ok") {
      return { status: "ok", trackId, leaderboards: resp.leaderboards };
    }
    return { status: "local_only", trackId, leaderboards: emptyLeaderboards() };
  } catch {
    return { status: "local_only", trackId, leaderboards: emptyLeaderboards() };
  }
}

export async function submitHorizonScore(
  category: HorizonCategory,
  score: number,
  carId: HorizonCarId,
  trackId: HorizonTrackId = "twilight_lake",
  modelId: HorizonModelId = "ferrari_458",
): Promise<HorizonSubmitResponse | null> {
  try {
    return await postJson<HorizonSubmitResponse>("/api/horizon", {
      trackId,
      category,
      score: Math.round(score),
      carId,
      modelId,
      nickname: getDriverNickname(),
    });
  } catch {
    return null;
  }
}
