/**
 * /api/sign — 游乐场无限画布签名展板 Cloudflare D1 增量同步与管理员控制接口
 *
 * - GET                              拉取全量（deleted=0）或增量（since & epoch）笔迹与删除墓碑
 * - POST ?action=ops                 提交笔迹新增/恢复（put）与开放橡皮擦删除（delete），单次 ≤ 50 笔
 * - POST ?action=clear               [管理员] 清空整张画布并递增 epoch
 * - PATCH                            [管理员] 锁定只读展览 / 解除锁定
 */

import type {
  SignBoardMutateResponse,
  SignBoardStateResponse,
  SignBoardSummary,
  SignBrushType,
  SignOp,
  SignOpsResponse,
  SignStroke,
} from "@shared/types";
import { verifyAdminPassword } from "../_lib/auth";
import { DEFAULT_SIGN_BOARD_ID, ensureSignTables } from "../_lib/db";
import type { Env } from "../_lib/env";
import { getErrorMessage, noContentOptions, noStoreJsonResponse, readJsonBody } from "../_lib/http";
import { revisionPage } from "../_lib/revision-page";

const MAX_OPS_PER_REQUEST = 50;
const MAX_POINTS_ARRAY_LEN = 1800; // 600 points * 3 (x, y, w)
const MAX_WORLD_COORD = 100000;
const MAX_STROKE_SPAN = 4000;
const MIN_STROKE_SIZE = 1;
const MAX_STROKE_SIZE = 36;
const MAX_FULL_STROKES = 10000;
const MAX_DELTA_STROKES = 5000;

interface BoardMetaRow {
  id: string;
  is_locked: number;
  revision: number;
  epoch: number;
  active_count: number;
  updated_at: number;
}

interface StrokeRow {
  id: string;
  brush: string;
  color: string;
  size: number;
  points_json: string;
  deleted: number;
  rev: number;
  created_at: number;
}

function toBoardSummary(row: BoardMetaRow): SignBoardSummary {
  return {
    id: row.id,
    is_locked: Number(row.is_locked) === 1,
    revision: Number(row.revision) || 0,
    epoch: Number(row.epoch) || 1,
    active_count: Number(row.active_count) || 0,
    updated_at: Number(row.updated_at) || 0,
  };
}

function makeLocalFallbackBoard(): SignBoardSummary {
  return {
    id: DEFAULT_SIGN_BOARD_ID,
    is_locked: false,
    revision: 0,
    epoch: 1,
    active_count: 0,
    updated_at: Date.now(),
  };
}

function isValidStrokeId(raw: unknown): raw is string {
  return typeof raw === "string" && /^s_[a-z0-9_-]{4,40}$/.test(raw);
}

function isValidBrush(raw: unknown): raw is SignBrushType {
  return raw === "fountain" || raw === "marker" || raw === "highlighter";
}

function isValidColor(raw: unknown): raw is string {
  return typeof raw === "string" && (raw === "ink" || /^#[0-9a-fA-F]{6}$/.test(raw));
}

function validateAndSanitizeStroke(
  raw: unknown,
): { ok: true; stroke: SignStroke } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "笔迹对象格式无效" };
  }
  const obj = raw as Record<string, unknown>;
  if (!isValidStrokeId(obj.id)) {
    return { ok: false, error: "笔迹 ID 格式无效" };
  }
  if (!isValidBrush(obj.brush)) {
    return { ok: false, error: "不支持的笔刷类型" };
  }
  if (!isValidColor(obj.color)) {
    return { ok: false, error: "墨色格式无效" };
  }
  const size = Number(obj.size);
  if (!Number.isFinite(size) || size < MIN_STROKE_SIZE || size > MAX_STROKE_SIZE) {
    return { ok: false, error: `笔触粗细需在 ${MIN_STROKE_SIZE}~${MAX_STROKE_SIZE} 之间` };
  }

  const rawPts = obj.points;
  if (!Array.isArray(rawPts) || rawPts.length < 3 || rawPts.length > MAX_POINTS_ARRAY_LEN) {
    return { ok: false, error: "笔迹点位数量超出有效范围" };
  }
  if (rawPts.length % 3 !== 0) {
    return { ok: false, error: "笔迹点位数组长度必须为 3 的倍数" };
  }

  const points: number[] = [];
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < rawPts.length; i += 3) {
    const px = Number(rawPts[i]);
    const py = Number(rawPts[i + 1]);
    const pw = Number(rawPts[i + 2]);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pw)) {
      return { ok: false, error: "笔迹坐标必须为有限数值" };
    }
    if (Math.abs(px) > MAX_WORLD_COORD || Math.abs(py) > MAX_WORLD_COORD) {
      return { ok: false, error: `笔迹坐标超出 ±${MAX_WORLD_COORD} 画布边界` };
    }
    if (pw < 0.05 || pw > 2.5) {
      return { ok: false, error: "笔锋权重超出有效范围" };
    }
    const rx = Math.round(px * 10) / 10;
    const ry = Math.round(py * 10) / 10;
    const rw = Math.round(pw * 100) / 100;
    points.push(rx, ry, rw);
    if (rx < minX) minX = rx;
    if (rx > maxX) maxX = rx;
    if (ry < minY) minY = ry;
    if (ry > maxY) maxY = ry;
  }

  if (maxX - minX > MAX_STROKE_SPAN || maxY - minY > MAX_STROKE_SPAN) {
    return { ok: false, error: `单笔跨度不可超过 ${MAX_STROKE_SPAN} 像素` };
  }

  const createdRaw = Number(obj.created_at);
  const createdAt =
    Number.isFinite(createdRaw) && createdRaw > 0 ? Math.trunc(createdRaw) : Date.now();

  return {
    ok: true,
    stroke: {
      id: obj.id,
      brush: obj.brush,
      color: obj.color,
      size: Math.round(size * 10) / 10,
      points,
      created_at: createdAt,
    },
  };
}

function validateOps(rawOps: unknown): { ok: true; ops: SignOp[] } | { ok: false; error: string } {
  if (!Array.isArray(rawOps) || rawOps.length === 0) {
    return { ok: false, error: "ops 必须为非空数组" };
  }
  if (rawOps.length > MAX_OPS_PER_REQUEST) {
    return { ok: false, error: `单次最多提交 ${MAX_OPS_PER_REQUEST} 条笔迹操作` };
  }

  const dedup = new Map<string, SignOp>();
  for (const item of rawOps) {
    if (!item || typeof item !== "object") {
      return { ok: false, error: "操作项格式无效" };
    }
    const obj = item as Record<string, unknown>;
    if (obj.type === "put") {
      const checked = validateAndSanitizeStroke(obj.stroke);
      if (!checked.ok) return checked;
      dedup.set(checked.stroke.id, { type: "put", stroke: checked.stroke });
    } else if (obj.type === "delete") {
      if (!isValidStrokeId(obj.id)) {
        return { ok: false, error: "删除操作缺少有效笔迹 ID" };
      }
      dedup.set(obj.id, { type: "delete", id: obj.id });
    } else {
      return { ok: false, error: "不支持的操作类型" };
    }
  }

  return { ok: true, ops: Array.from(dedup.values()) };
}

function parseStrokeRow(row: StrokeRow): SignStroke | null {
  try {
    const pts = JSON.parse(row.points_json) as unknown;
    if (!Array.isArray(pts) || pts.length < 3) return null;
    const brush: SignBrushType = isValidBrush(row.brush) ? row.brush : "fountain";
    return {
      id: row.id,
      brush,
      color: isValidColor(row.color) ? row.color : "ink",
      size: Number(row.size) || 4,
      points: pts.map((n) => Number(n) || 0),
      created_at: Number(row.created_at) || 0,
      rev: Number(row.rev) || 0,
    };
  } catch {
    return null;
  }
}

export const onRequestOptions: PagesFunction<Env> = async () => {
  return noContentOptions("GET, POST, PATCH, OPTIONS");
};

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url);
  const auth = verifyAdminPassword(env, request);

  if (!env.DB) {
    const fallback = makeLocalFallbackBoard();
    const payload: SignBoardStateResponse = {
      status: "local_only",
      isAdmin: auth.valid,
      board: fallback,
      strokes: [],
      deletedIds: [],
      fullSync: true,
      revision: 0,
      epoch: 1,
      message: "当前未绑定 Cloudflare D1，已切换为本地签名模式",
    };
    return noStoreJsonResponse(payload);
  }

  try {
    await ensureSignTables(env.DB);
    const metaRow = await env.DB.prepare(
      "SELECT id, is_locked, revision, epoch, active_count, updated_at FROM sign_board_meta WHERE id = ?",
    )
      .bind(DEFAULT_SIGN_BOARD_ID)
      .first<BoardMetaRow>();

    const board = metaRow ? toBoardSummary(metaRow) : makeLocalFallbackBoard();
    const hasSince = url.searchParams.has("since");
    const sinceRaw = hasSince
      ? Number.parseInt(url.searchParams.get("since") || "", 10)
      : Number.NaN;
    const clientEpochRaw = Number.parseInt(url.searchParams.get("epoch") || "0", 10);
    const since = Number.isFinite(sinceRaw) && sinceRaw >= 0 ? sinceRaw : -1;
    const epochMatches = clientEpochRaw > 0 && clientEpochRaw === board.epoch;
    const incremental = since >= 0 && epochMatches;

    const strokes: SignStroke[] = [];
    const deletedIds: string[] = [];

    let revision = board.revision;
    if (!incremental || board.revision > since) {
      const limit = incremental ? MAX_DELTA_STROKES : MAX_FULL_STROKES;
      const query = env.DB.prepare(
        `SELECT id, brush, color, size, points_json, deleted, rev, created_at
         FROM sign_strokes WHERE ${incremental ? "rev > ?" : "deleted = 0"}
         AND rev <= ? ORDER BY rev ASC LIMIT ?`,
      );
      const res = await query
        .bind(...(incremental ? [since] : []), board.revision, limit + 1)
        .all<StrokeRow>();
      const page = revisionPage(res.results, limit, board.revision);
      revision = page.revision;
      for (const row of page.rows) {
        if (Number(row.deleted) === 1) deletedIds.push(row.id);
        else {
          const parsed = parseStrokeRow(row);
          if (parsed) strokes.push(parsed);
        }
      }
    }

    const payload: SignBoardStateResponse = {
      status: "ok",
      isAdmin: auth.valid,
      board,
      strokes,
      deletedIds,
      fullSync: !incremental,
      revision,
      epoch: board.epoch,
    };
    return noStoreJsonResponse(payload);
  } catch (err) {
    return noStoreJsonResponse({ status: "error", message: getErrorMessage(err) }, 500);
  }
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url);
  const action = (url.searchParams.get("action") || "ops").trim().toLowerCase();

  const parsed = await readJsonBody<Record<string, unknown>>(request);
  if (!parsed.ok) {
    return noStoreJsonResponse({ status: "error", message: "请求体必须为合法 JSON" }, 400);
  }
  const body = parsed.data;
  const auth = verifyAdminPassword(env, request, body);

  if (!env.DB) {
    const payload: SignOpsResponse = {
      status: "local_only",
      revision: 0,
      epoch: 1,
      applied: 0,
      activeCount: 0,
      message: "未绑定 D1 数据库，签名仅保存在本地",
    };
    return noStoreJsonResponse(payload);
  }

  try {
    await ensureSignTables(env.DB);

    const metaRow = await env.DB.prepare(
      "SELECT id, is_locked, revision, epoch, active_count, updated_at FROM sign_board_meta WHERE id = ?",
    )
      .bind(DEFAULT_SIGN_BOARD_ID)
      .first<BoardMetaRow>();
    const currentBoard = metaRow ? toBoardSummary(metaRow) : makeLocalFallbackBoard();

    if (action === "clear") {
      if (!auth.configured) {
        return noStoreJsonResponse({ status: "error", message: "服务端未配置管理员密码" }, 503);
      }
      if (!auth.valid) {
        return noStoreJsonResponse({ status: "error", message: "需要管理员权限才能清空画布" }, 401);
      }

      const [, updated] = await env.DB.batch<BoardMetaRow>([
        env.DB.prepare("DELETE FROM sign_strokes"),
        env.DB.prepare(
          "UPDATE sign_board_meta SET revision = 0, epoch = epoch + 1, active_count = 0, updated_at = ? WHERE id = ? RETURNING *",
        ).bind(Date.now(), DEFAULT_SIGN_BOARD_ID),
      ]);
      const row = updated?.results[0];
      if (!row) throw new Error("展板不存在");
      const resp: SignBoardMutateResponse = {
        status: "ok",
        board: toBoardSummary(row),
        message: "画布已清空",
      };
      return noStoreJsonResponse(resp);
    }

    // 默认 action: "ops" — 开放公共提交新增/恢复/擦除笔迹
    if (currentBoard.is_locked && !auth.valid) {
      return noStoreJsonResponse(
        { status: "error", message: "当前签名展板已被管理员锁定为只读展览模式" },
        403,
      );
    }

    const validated = validateOps(body.ops);
    if (!validated.ok) {
      return noStoreJsonResponse({ status: "error", message: validated.error }, 400);
    }

    // 同一 D1 batch 中读取当前版本并推进一次，防止并发提交共用同一个版本。
    const epoch = body.epoch ?? currentBoard.epoch;
    if (body.epoch !== undefined && (!Number.isSafeInteger(body.epoch) || Number(body.epoch) < 1)) {
      return noStoreJsonResponse({ status: "error", message: "无效的 epoch" }, 400);
    }
    const guard = [DEFAULT_SIGN_BOARD_ID, epoch, Number(auth.valid)];
    const condition = "id = ? AND epoch = ? AND (is_locked = 0 OR ? = 1)";
    const now = Date.now();
    const statements: D1PreparedStatement[] = [];

    for (const op of validated.ops) {
      if (op.type === "put") {
        const s = op.stroke;
        statements.push(
          env.DB.prepare(
            `INSERT INTO sign_strokes
              (id, brush, color, size, points_json, deleted, rev, created_at, updated_at)
             SELECT ?, ?, ?, ?, ?, 0, revision + 1, ?, ? FROM sign_board_meta WHERE ${condition}
             ON CONFLICT(id) DO UPDATE SET
               brush = excluded.brush,
               color = excluded.color,
               size = excluded.size,
               points_json = excluded.points_json,
               deleted = 0,
               rev = excluded.rev,
               updated_at = excluded.updated_at`,
          ).bind(
            s.id,
            s.brush,
            s.color,
            s.size,
            JSON.stringify(s.points),
            s.created_at,
            now,
            ...guard,
          ),
        );
      } else {
        statements.push(
          env.DB.prepare(
            `UPDATE sign_strokes SET deleted = 1, points_json = '[]',
             rev = (SELECT revision + 1 FROM sign_board_meta WHERE id = ?), updated_at = ?
             WHERE id = ? AND EXISTS (SELECT 1 FROM sign_board_meta WHERE ${condition})`,
          ).bind(DEFAULT_SIGN_BOARD_ID, now, op.id, ...guard),
        );
      }
    }
    statements.push(
      env.DB.prepare(
        `UPDATE sign_board_meta SET revision = revision + 1,
       active_count = (SELECT COUNT(*) FROM sign_strokes WHERE deleted = 0), updated_at = ?
       WHERE ${condition} RETURNING *`,
      ).bind(now, ...guard),
    );
    const results = await env.DB.batch<BoardMetaRow>(statements);
    const updated = results.at(-1)?.results[0];
    if (!updated)
      return noStoreJsonResponse({ status: "error", message: "展板已清空或锁定，请重新加载" }, 409);
    const resp: SignOpsResponse = {
      status: "ok",
      revision: updated.revision,
      epoch: updated.epoch,
      applied: validated.ops.length,
      activeCount: updated.active_count,
    };
    return noStoreJsonResponse(resp);
  } catch (err) {
    return noStoreJsonResponse({ status: "error", message: getErrorMessage(err) }, 500);
  }
};

export const onRequestPatch: PagesFunction<Env> = async ({ request, env }) => {
  const parsed = await readJsonBody<Record<string, unknown>>(request);
  if (!parsed.ok) {
    return noStoreJsonResponse({ status: "error", message: "请求体必须为合法 JSON" }, 400);
  }
  const body = parsed.data;
  const auth = verifyAdminPassword(env, request, body);
  if (!auth.configured) {
    return noStoreJsonResponse({ status: "error", message: "服务端未配置管理员密码" }, 503);
  }
  if (!auth.valid) {
    return noStoreJsonResponse({ status: "error", message: "需要管理员权限" }, 401);
  }
  if (!env.DB) {
    return noStoreJsonResponse({ status: "error", message: "未绑定 D1 数据库" }, 503);
  }

  try {
    await ensureSignTables(env.DB);
    const metaRow = await env.DB.prepare(
      "SELECT id, is_locked, revision, epoch, active_count, updated_at FROM sign_board_meta WHERE id = ?",
    )
      .bind(DEFAULT_SIGN_BOARD_ID)
      .first<BoardMetaRow>();
    const current = metaRow ? toBoardSummary(metaRow) : makeLocalFallbackBoard();

    const nextLocked =
      typeof body.is_locked === "boolean" ? (body.is_locked ? 1 : 0) : current.is_locked ? 1 : 0;
    const now = Date.now();

    await env.DB.prepare("UPDATE sign_board_meta SET is_locked = ?, updated_at = ? WHERE id = ?")
      .bind(nextLocked, now, DEFAULT_SIGN_BOARD_ID)
      .run();

    const resp: SignBoardMutateResponse = {
      status: "ok",
      board: {
        ...current,
        is_locked: nextLocked === 1,
        updated_at: now,
      },
    };
    return noStoreJsonResponse(resp);
  } catch (err) {
    return noStoreJsonResponse({ status: "error", message: getErrorMessage(err) }, 500);
  }
};
