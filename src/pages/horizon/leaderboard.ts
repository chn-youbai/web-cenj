/**
 * 地平线 · 暮光湖环线 — 本地最佳纪录、幽灵车轨迹持久化、车库配置 + Cloudflare D1 全站排行榜同步
 */

import { postJson, requestJson } from "@/core/api";
import { getStorageItem, setStorageItem } from "@/core/storage";
import type {
  HorizonCarId,
  HorizonCategory,
  HorizonLeaderboardResponse,
  HorizonLeaderboardsMap,
  HorizonSubmitResponse,
} from "@shared/types";
import type { GhostRun } from "./physics";

const KEY_NICKNAME = "cenj_horizon_nick_v1";
const KEY_LOCAL_BEST = "cenj_horizon_best_v2";
const KEY_GARAGE = "cenj_horizon_garage_v2";
const KEY_DISCOVERED = "cenj_horizon_landmarks_v2";
const KEY_BEST_GHOST = "cenj_horizon_ghost_v2";

export interface LocalBestScores {
  speed_trap: number | null;
  drift_score: number | null;
  lap_time: number | null;
}

export interface GaragePrefs {
  carId: HorizonCarId;
  paintHex: string;
  rimHex: string;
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

export function loadLocalBests(): LocalBestScores {
  try {
    const raw = getStorageItem(KEY_LOCAL_BEST);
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
): { updated: boolean; bests: LocalBestScores } {
  const bests = loadLocalBests();
  const prev = bests[category];
  const higherIsBetter = category !== "lap_time";
  const improved = prev === null || (higherIsBetter ? score > prev : score < prev);
  if (improved) {
    bests[category] = Math.round(score);
    setStorageItem(KEY_LOCAL_BEST, JSON.stringify(bests));
  }
  return { updated: improved, bests };
}

export function loadBestGhost(): GhostRun | null {
  try {
    const raw = getStorageItem(KEY_BEST_GHOST);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GhostRun;
    if (
      parsed &&
      typeof parsed.lapMs === "number" &&
      Array.isArray(parsed.frames) &&
      parsed.frames.length >= 4
    ) {
      return parsed;
    }
  } catch {
    // ignore corrupt ghost
  }
  return null;
}

export function saveBestGhost(run: GhostRun): void {
  try {
    // 压缩数值精度，单圈约 15KB，安全存入 localStorage
    const compact: GhostRun = {
      lapMs: Math.round(run.lapMs),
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
    setStorageItem(KEY_BEST_GHOST, JSON.stringify(compact));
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
        return {
          carId: parsed.carId,
          paintHex: parsed.paintHex,
          rimHex: typeof parsed.rimHex === "string" ? parsed.rimHex : "#2d3340",
        };
      }
    }
  } catch {
    // fallback default
  }
  return { carId: "apex_gtr", paintHex: "#c8102e", rimHex: "#2d3340" };
}

export function saveGaragePrefs(prefs: GaragePrefs): void {
  setStorageItem(KEY_GARAGE, JSON.stringify(prefs));
}

export function loadDiscoveredLandmarks(): Set<string> {
  try {
    const raw = getStorageItem(KEY_DISCOVERED);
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

export function saveDiscoveredLandmarks(set: Set<string>): void {
  setStorageItem(KEY_DISCOVERED, JSON.stringify(Array.from(set)));
}

export function emptyLeaderboards(): HorizonLeaderboardsMap {
  return { speed_trap: [], drift_score: [], lap_time: [] };
}

export async function fetchHorizonLeaderboards(): Promise<{
  status: "ok" | "local_only" | "error";
  leaderboards: HorizonLeaderboardsMap;
}> {
  try {
    const resp = await requestJson<HorizonLeaderboardResponse>("/api/horizon");
    if (resp.status === "ok") {
      return { status: "ok", leaderboards: resp.leaderboards };
    }
    return { status: "local_only", leaderboards: emptyLeaderboards() };
  } catch {
    return { status: "local_only", leaderboards: emptyLeaderboards() };
  }
}

export async function submitHorizonScore(
  category: HorizonCategory,
  score: number,
  carId: HorizonCarId,
): Promise<HorizonSubmitResponse | null> {
  try {
    return await postJson<HorizonSubmitResponse>("/api/horizon", {
      category,
      score: Math.round(score),
      carId,
      nickname: getDriverNickname(),
    });
  } catch {
    return null;
  }
}
