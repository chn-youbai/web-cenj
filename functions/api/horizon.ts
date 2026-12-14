/**
 * /api/horizon — 霓虹地平线 3D 开放公路竞速全站共享 Cloudflare D1 排行榜接口
 *
 * - GET   拉取三大挑战（测速极速 / 单次漂移连击 / 霓虹环道单圈）前 10 排行榜
 * - POST  匿名提交挑战成绩，按合法数值边界校验入库并自动裁剪保留前 50 名
 */

import type {
  HorizonCarId,
  HorizonCategory,
  HorizonLeaderboardResponse,
  HorizonLeaderboardsMap,
  HorizonScoreEntry,
  HorizonSubmitResponse,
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

const VALID_CAR_IDS = new Set<HorizonCarId>([
  "apex_gtr",
  "spectre_v12",
  "drift_rx9",
  "nomad_rally",
]);

const TOP_LIMIT = 10;
const KEEP_MAX_PER_CATEGORY = 50;

interface HorizonRow {
  id: string;
  category: string;
  nickname: string;
  car_id: string;
  score: number;
  created_at: number;
}

function isValidCategory(raw: unknown): raw is HorizonCategory {
  return raw === "speed_trap" || raw === "drift_score" || raw === "lap_time";
}

function normalizeCarId(raw: unknown): HorizonCarId {
  if (typeof raw === "string" && VALID_CAR_IDS.has(raw as HorizonCarId)) {
    return raw as HorizonCarId;
  }
  return "apex_gtr";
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

function mapRow(row: HorizonRow, fallbackCat: HorizonCategory): HorizonScoreEntry {
  return {
    id: row.id,
    category: isValidCategory(row.category) ? row.category : fallbackCat,
    nickname: row.nickname || "匿名车手",
    car_id: normalizeCarId(row.car_id),
    score: Math.trunc(Number(row.score) || 0),
    created_at: Number(row.created_at) || 0,
  };
}

async function fetchCategoryBoard(
  db: D1Database,
  category: HorizonCategory,
  limit = TOP_LIMIT,
): Promise<HorizonScoreEntry[]> {
  const dir = CATEGORY_RULES[category].higherIsBetter ? "DESC" : "ASC";
  const res = await db
    .prepare(
      `SELECT id, category, nickname, car_id, score, created_at
       FROM horizon_scores
       WHERE category = ?
       ORDER BY score ${dir}, created_at ASC
       LIMIT ?`,
    )
    .bind(category, limit)
    .all<HorizonRow>();
  return (res.results || []).map((row) => mapRow(row, category));
}

async function fetchAllLeaderboards(db: D1Database): Promise<HorizonLeaderboardsMap> {
  const [speed_trap, drift_score, lap_time] = await Promise.all([
    fetchCategoryBoard(db, "speed_trap", TOP_LIMIT),
    fetchCategoryBoard(db, "drift_score", TOP_LIMIT),
    fetchCategoryBoard(db, "lap_time", TOP_LIMIT),
  ]);
  return { speed_trap, drift_score, lap_time };
}

export const onRequestOptions: PagesFunction<Env> = async () => {
  return noContentOptions("GET, POST, OPTIONS");
};

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  if (!env.DB) {
    const payload: HorizonLeaderboardResponse = {
      status: "local_only",
      leaderboards: emptyLeaderboards(),
      message: "未绑定 Cloudflare D1，当前使用本地排行榜模式",
    };
    return noStoreJsonResponse(payload);
  }

  try {
    await ensureHorizonTables(env.DB);
    const leaderboards = await fetchAllLeaderboards(env.DB);
    const payload: HorizonLeaderboardResponse = {
      status: "ok",
      leaderboards,
    };
    return noStoreJsonResponse(payload);
  } catch (err) {
    return noStoreJsonResponse(
      {
        status: "error",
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
  const nickname = sanitizeNickname(parsed.data.nickname);

  if (!env.DB) {
    const entry: HorizonScoreEntry = {
      id: generateEntryId(),
      category,
      nickname,
      car_id: carId,
      score,
      created_at: Date.now(),
    };
    const payload: HorizonSubmitResponse = {
      status: "local_only",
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

    const prevTop = await fetchCategoryBoard(env.DB, category, 1);
    const prevBest = prevTop[0]?.score ?? null;
    const isNewRecord =
      prevBest === null || (rule.higherIsBetter ? score > prevBest : score < prevBest);

    const entry: HorizonScoreEntry = {
      id: generateEntryId(),
      category,
      nickname,
      car_id: carId,
      score,
      created_at: Date.now(),
    };

    await env.DB.prepare(
      `INSERT INTO horizon_scores (id, category, nickname, car_id, score, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(entry.id, entry.category, entry.nickname, entry.car_id, entry.score, entry.created_at)
      .run();

    // 轻量裁剪超出前 50 名的历史低分记录，避免 D1 无限膨胀
    const dir = rule.higherIsBetter ? "DESC" : "ASC";
    await env.DB.prepare(
      `DELETE FROM horizon_scores
       WHERE category = ?
         AND id NOT IN (
           SELECT id FROM horizon_scores
           WHERE category = ?
           ORDER BY score ${dir}, created_at ASC
           LIMIT ?
         )`,
    )
      .bind(category, category, KEEP_MAX_PER_CATEGORY)
      .run()
      .catch(() => undefined);

    const leaderboards = await fetchAllLeaderboards(env.DB);
    const idx = leaderboards[category].findIndex((item) => item.id === entry.id);
    const rank = idx >= 0 ? idx + 1 : null;

    const payload: HorizonSubmitResponse = {
      status: "ok",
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
