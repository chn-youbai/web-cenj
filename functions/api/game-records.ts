/**
 * /api/game-records — 游乐场小游戏（2048 / 航拍拼图 / 记忆翻卡）全站共享云端纪录接口
 * - GET  获取三款游戏的当前全站最佳纪录
 * - POST 匿名提交成绩，仅当严格优于当前全站纪录时更新并返回最新快照
 */

import type {
  GameRecordEntry,
  GameRecordSubmitResponse,
  GameRecordsMap,
  GameRecordsResponse,
  PlaygroundGameRecordId,
} from "@shared/types";
import { ensureGameRecordsTable } from "../_lib/db";
import type { Env } from "../_lib/env";
import { getErrorMessage, noContentOptions, noStoreJsonResponse, readJsonBody } from "../_lib/http";

interface GameRule {
  higherIsBetter: boolean;
  min: number;
  max: number;
}

const GAME_RULES: Record<PlaygroundGameRecordId, GameRule> = {
  "2048": { higherIsBetter: true, min: 2, max: 10_000_000 },
  puzzle: { higherIsBetter: false, min: 1, max: 10_000 },
  memory: { higherIsBetter: false, min: 8, max: 10_000 },
};

interface RecordRow {
  game_id: string;
  best_value: number;
  updated_at: number;
}

function isValidGameId(id: unknown): id is PlaygroundGameRecordId {
  return id === "2048" || id === "puzzle" || id === "memory";
}

function emptyRecordsMap(): GameRecordsMap {
  return {
    "2048": null,
    puzzle: null,
    memory: null,
  };
}

function isBetterScore(
  gameId: PlaygroundGameRecordId,
  candidate: number,
  current: number | null,
): boolean {
  if (current === null) return true;
  return GAME_RULES[gameId].higherIsBetter ? candidate > current : candidate < current;
}

async function readAllRecords(db: D1Database): Promise<GameRecordsMap> {
  const map = emptyRecordsMap();
  const res = await db
    .prepare("SELECT game_id, best_value, updated_at FROM game_records")
    .all<RecordRow>();
  for (const row of res.results || []) {
    if (!isValidGameId(row.game_id)) continue;
    const val = Number(row.best_value);
    if (!Number.isFinite(val) || val <= 0) continue;
    map[row.game_id] = {
      game_id: row.game_id,
      best_value: Math.trunc(val),
      updated_at: Number(row.updated_at) || 0,
    };
  }
  return map;
}

export const onRequestOptions: PagesFunction<Env> = async () => {
  return noContentOptions("GET, POST, OPTIONS");
};

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  if (!env.DB) {
    const payload: GameRecordsResponse = {
      status: "local_only",
      records: emptyRecordsMap(),
      message: "未绑定 Cloudflare D1，仅保留本地纪录",
    };
    return noStoreJsonResponse(payload);
  }

  try {
    await ensureGameRecordsTable(env.DB);
    const records = await readAllRecords(env.DB);
    const payload: GameRecordsResponse = {
      status: "ok",
      records,
    };
    return noStoreJsonResponse(payload);
  } catch (err) {
    return noStoreJsonResponse(
      {
        status: "error",
        records: emptyRecordsMap(),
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

  const gameId = parsed.data.gameId;
  const rawValue = Number(parsed.data.value);
  if (!isValidGameId(gameId)) {
    return noStoreJsonResponse({ status: "error", message: "无效的游戏类型" }, 400);
  }

  const rule = GAME_RULES[gameId];
  if (!Number.isInteger(rawValue) || rawValue < rule.min || rawValue > rule.max) {
    return noStoreJsonResponse({ status: "error", message: "成绩数值超出有效范围" }, 400);
  }

  if (!env.DB) {
    const payload: GameRecordSubmitResponse = {
      status: "local_only",
      updated: false,
      record: null,
      records: emptyRecordsMap(),
      message: "未绑定 Cloudflare D1，仅保留本地纪录",
    };
    return noStoreJsonResponse(payload);
  }

  try {
    await ensureGameRecordsTable(env.DB);

    const existing = await env.DB.prepare(
      "SELECT game_id, best_value, updated_at FROM game_records WHERE game_id = ?",
    )
      .bind(gameId)
      .first<RecordRow>();

    const currentVal = existing ? Number(existing.best_value) : null;
    let updated = false;
    const now = Date.now();

    if (isBetterScore(gameId, rawValue, currentVal)) {
      if (existing) {
        const cmpOp = rule.higherIsBetter ? "<" : ">";
        await env.DB.prepare(
          `UPDATE game_records SET best_value = ?, updated_at = ? WHERE game_id = ? AND best_value ${cmpOp} ?`,
        )
          .bind(rawValue, now, gameId, rawValue)
          .run();
      } else {
        await env.DB.prepare(
          "INSERT OR IGNORE INTO game_records (game_id, best_value, updated_at) VALUES (?, ?, ?)",
        )
          .bind(gameId, rawValue, now)
          .run();
      }
      updated = true;
    }

    const records = await readAllRecords(env.DB);
    const latest: GameRecordEntry | null = records[gameId];
    const actuallyUpdated = updated && latest !== null && latest.best_value === rawValue;

    const payload: GameRecordSubmitResponse = {
      status: "ok",
      updated: actuallyUpdated,
      record: latest,
      records,
    };
    return noStoreJsonResponse(payload);
  } catch (err) {
    return noStoreJsonResponse(
      {
        status: "error",
        updated: false,
        record: null,
        records: emptyRecordsMap(),
        message: getErrorMessage(err),
      },
      500,
    );
  }
};
