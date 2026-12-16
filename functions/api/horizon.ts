/**
 * /api/horizon — 地平线 3D 开放公路竞速全站共享 Cloudflare D1 排行榜接口（支持多地图分榜隔离）
 *
 * - GET   按 ?track=twilight_lake|tidal_coast（缺省归暮光湖）拉取三大挑战前 10 排行榜
 * - POST  匿名提交挑战成绩，按 (track_id, category) 分组校验、排名并自动裁剪保留各组前 50 名
 * - 兼容旧客户端：未传 trackId 时自动归属 twilight_lake；car_id 保留四套调校原含义，model_id 可选记录实车模型
 */

import type {
  HorizonCarId,
  HorizonCategory,
  HorizonLeaderboardResponse,
  HorizonLeaderboardsMap,
  HorizonModelId,
  HorizonScoreEntry,
  HorizonSubmitResponse,
  HorizonTrackId,
} from "@shared/types";
import { ensureHorizonTables } from "../_lib/db";
import type { Env } from "../_lib/env";
import { getErrorMessage, noContentOptions, noStoreJsonResponse, readJsonBody } from "../_lib/http";

interface CategoryRule {
  higherIsBetter: boolean;
  min: number;
  max: number;
}

const CATEGORY_RULES: Record<HorizonCategory, CategoryRule> = {
  speed_trap: { higherIsBetter: true, min: 40, max: 520 }, // km/h
  drift_score: { higherIsBetter: true, min: 100, max: 1_000_000 }, // pts
  lap_time: { higherIsBetter: false, min: 15_000, max: 600_000 }, // ms
};

const VALID_TRACK_IDS = new Set<HorizonTrackId>(["twilight_lake", "tidal_coast"]);

const VALID_CAR_IDS = new Set<HorizonCarId>([
  "apex_gtr",
  "spectre_v12",
  "drift_rx9",
  "nomad_rally",
]);

const VALID_MODEL_IDS = new Set<HorizonModelId>(["ferrari_458", "cape_gt", "gravel_rs"]);

const TOP_LIMIT = 10;
const KEEP_MAX_PER_CATEGORY = 50;

interface HorizonRow {
  id: string;
  track_id?: string | null;
  category: string;
  nickname: string;
  car_id: string;
  model_id?: string | null;
  score: number;
  created_at: number;
}

function isValidCategory(raw: unknown): raw is HorizonCategory {
  return raw === "speed_trap" || raw === "drift_score" || raw === "lap_time";
}

function normalizeTrackId(raw: unknown): HorizonTrackId {
  if (typeof raw === "string" && VALID_TRACK_IDS.has(raw as HorizonTrackId)) {
    return raw as HorizonTrackId;
  }
  return "twilight_lake";
}

function normalizeCarId(raw: unknown): HorizonCarId {
  if (typeof raw === "string" && VALID_CAR_IDS.has(raw as HorizonCarId)) {
    return raw as HorizonCarId;
  }
  return "apex_gtr";
}

function normalizeOptionalModelId(raw: unknown): HorizonModelId | null {
  if (typeof raw === "string" && VALID_MODEL_IDS.has(raw as HorizonModelId)) {
    return raw as HorizonModelId;
  }
  return null;
}

function sanitizeNickname(raw: unknown): string {
  if (typeof raw !== "string") return "匿名车手";
  let filtered = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    const ch = raw[i];
    if (code >= 32 && code !== 127 && ch !== "<" && ch !== ">") {
      filtered += ch;
    }
  }
  const cleaned = filtered.replace(/\s+/g, " ").trim().slice(0, 16);
  return cleaned || "匿名车手";
}

function emptyLeaderboards(): HorizonLeaderboardsMap {
  return {
    speed_trap: [],
    drift_score: [],
    lap_time: [],
  };
}

function generateEntryId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `hz_${ts}_${rand}`;
}

function mapRow(
  row: HorizonRow,
  fallbackTrack: HorizonTrackId,
  fallbackCat: HorizonCategory,
): HorizonScoreEntry {
  const modelId = normalizeOptionalModelId(row.model_id);
  return {
    id: row.id,
    track_id: normalizeTrackId(row.track_id ?? fallbackTrack),
    category: isValidCategory(row.category) ? row.category : fallbackCat,
    nickname: row.nickname || "匿名车手",
    car_id: normalizeCarId(row.car_id),
    ...(modelId ? { model_id: modelId } : {}),
    score: Math.trunc(Number(row.score) || 0),
    created_at: Number(row.created_at) || 0,
  };
}

async function fetchCategoryBoard(
  db: D1Database,
  trackId: HorizonTrackId,
  category: HorizonCategory,
  limit = TOP_LIMIT,
): Promise<HorizonScoreEntry[]> {
  const dir = CATEGORY_RULES[category].higherIsBetter ? "DESC" : "ASC";
  const res = await db
    .prepare(
      `SELECT id, track_id, category, nickname, car_id, model_id, score, created_at
       FROM horizon_scores
       WHERE track_id = ? AND category = ?
       ORDER BY score ${dir}, created_at ASC
       LIMIT ?`,
    )
    .bind(trackId, category, limit)
    .all<HorizonRow>();
  return (res.results || []).map((row) => mapRow(row, trackId, category));
}

async function fetchAllLeaderboards(
  db: D1Database,
  trackId: HorizonTrackId,
): Promise<HorizonLeaderboardsMap> {
  const [speed_trap, drift_score, lap_time] = await Promise.all([
    fetchCategoryBoard(db, trackId, "speed_trap", TOP_LIMIT),
    fetchCategoryBoard(db, trackId, "drift_score", TOP_LIMIT),
    fetchCategoryBoard(db, trackId, "lap_time", TOP_LIMIT),
  ]);
  return { speed_trap, drift_score, lap_time };
}

export const onRequestOptions: PagesFunction<Env> = async () => {
  return noContentOptions("GET, POST, OPTIONS");
};

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url);
  const rawTrack = url.searchParams.get("track") ?? url.searchParams.get("trackId");
  if (rawTrack !== null && !VALID_TRACK_IDS.has(rawTrack as HorizonTrackId)) {
    return noStoreJsonResponse({ status: "error", message: "无效的赛道 ID" }, 400);
  }
  const trackId = normalizeTrackId(rawTrack);

  if (!env.DB) {
    const payload: HorizonLeaderboardResponse = {
      status: "local_only",
      trackId,
      leaderboards: emptyLeaderboards(),
      message: "未绑定 Cloudflare D1，当前使用本地排行榜模式",
    };
    return noStoreJsonResponse(payload);
  }

  try {
    await ensureHorizonTables(env.DB);
    const leaderboards = await fetchAllLeaderboards(env.DB, trackId);
    const payload: HorizonLeaderboardResponse = {
      status: "ok",
      trackId,
      leaderboards,
    };
    return noStoreJsonResponse(payload);
  } catch (err) {
    return noStoreJsonResponse(
      {
        status: "error",
        trackId,
        leaderboards: emptyLeaderboards(),
        message: getErrorMessage(err),
      },
      500,
    );
  }
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const parsed = await readJsonBody<Record<string, unknown>>(request);
  if (!parsed.ok) {
    return noStoreJsonResponse({ status: "error", message: "请求体必须为合法 JSON" }, 400);
  }

  const rawTrack = parsed.data.trackId ?? parsed.data.track_id;
  if (
    rawTrack !== undefined &&
    rawTrack !== null &&
    (typeof rawTrack !== "string" || !VALID_TRACK_IDS.has(rawTrack as HorizonTrackId))
  ) {
    return noStoreJsonResponse({ status: "error", message: "无效的赛道 ID" }, 400);
  }
  const trackId = normalizeTrackId(rawTrack);

  const category = parsed.data.category;
  if (!isValidCategory(category)) {
    return noStoreJsonResponse({ status: "error", message: "无效的挑战类别" }, 400);
  }

  const score = Number(parsed.data.score);
  const rule = CATEGORY_RULES[category];
  if (!Number.isInteger(score) || score < rule.min || score > rule.max) {
    return noStoreJsonResponse({ status: "error", message: "成绩数值超出合法范围" }, 400);
  }

  const carId = normalizeCarId(parsed.data.carId ?? parsed.data.car_id);
  const modelId = normalizeOptionalModelId(parsed.data.modelId ?? parsed.data.model_id);
  const nickname = sanitizeNickname(parsed.data.nickname);

  if (!env.DB) {
    const entry: HorizonScoreEntry = {
      id: generateEntryId(),
      track_id: trackId,
      category,
      nickname,
      car_id: carId,
      ...(modelId ? { model_id: modelId } : {}),
      score,
      created_at: Date.now(),
    };
    const payload: HorizonSubmitResponse = {
      status: "local_only",
      trackId,
      entry,
      rank: null,
      isNewRecord: false,
      leaderboards: emptyLeaderboards(),
      message: "未绑定 Cloudflare D1，成绩仅保存在本地",
    };
    return noStoreJsonResponse(payload);
  }

  try {
    await ensureHorizonTables(env.DB);

    const prevTop = await fetchCategoryBoard(env.DB, trackId, category, 1);
    const prevBest = prevTop[0]?.score ?? null;
    const isNewRecord =
      prevBest === null || (rule.higherIsBetter ? score > prevBest : score < prevBest);

    const entry: HorizonScoreEntry = {
      id: generateEntryId(),
      track_id: trackId,
      category,
      nickname,
      car_id: carId,
      ...(modelId ? { model_id: modelId } : {}),
      score,
      created_at: Date.now(),
    };

    await env.DB.prepare(
      `INSERT INTO horizon_scores (id, track_id, category, nickname, car_id, model_id, score, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        entry.id,
        trackId,
        entry.category,
        entry.nickname,
        entry.car_id,
        modelId,
        entry.score,
        entry.created_at,
      )
      .run();

    // 按 (track_id, category) 分组裁剪保留前 50 名，确保新地图成绩绝不挤掉原图成绩
    const dir = rule.higherIsBetter ? "DESC" : "ASC";
    await env.DB.prepare(
      `DELETE FROM horizon_scores
       WHERE track_id = ? AND category = ?
         AND id NOT IN (
           SELECT id FROM horizon_scores
           WHERE track_id = ? AND category = ?
           ORDER BY score ${dir}, created_at ASC
           LIMIT ?
         )`,
    )
      .bind(trackId, category, trackId, category, KEEP_MAX_PER_CATEGORY)
      .run()
      .catch(() => undefined);

    const leaderboards = await fetchAllLeaderboards(env.DB, trackId);
    const idx = leaderboards[category].findIndex((item) => item.id === entry.id);
    const rank = idx >= 0 ? idx + 1 : null;

    const payload: HorizonSubmitResponse = {
      status: "ok",
      trackId,
      entry,
      rank,
      isNewRecord,
      leaderboards,
    };
    return noStoreJsonResponse(payload);
  } catch (err) {
    return noStoreJsonResponse(
      {
        status: "error",
        trackId,
        entry: null,
        rank: null,
        isNewRecord: false,
        leaderboards: emptyLeaderboards(),
        message: getErrorMessage(err),
      },
      500,
    );
  }
};
