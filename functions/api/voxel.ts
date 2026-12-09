/**
 * /api/voxel — 方块世界公共沙盒 Cloudflare D1 增量同步与多世界管理接口
 *
 * - GET ?action=worlds                   获取世界列表
 * - GET ?world=<id>&since=<rev>&epoch=   获取世界元信息与全量/增量方块变更
 * - POST ?action=ops                     公共沙盒提交方块修改（单次 ≤ 100 块，锁定世界仅管理员可改）
 * - POST ?action=create                  创建新的可分享公共世界
 * - POST ?action=reset                   [管理员] 清空世界增量并递增 epoch（可选换新种子）
 * - PATCH                                [管理员] 锁定/解锁或重命名世界
 * - DELETE ?world=<id>                   [管理员] 删除非默认世界
 */

import type {
  VoxelBlockDelta,
  VoxelBlockOp,
  VoxelOpsResponse,
  VoxelWorldMutateResponse,
  VoxelWorldStateResponse,
  VoxelWorldSummary,
  VoxelWorldsListResponse,
} from "@shared/types";
import { verifyAdminPassword } from "../_lib/auth";
import {
  DEFAULT_VOXEL_WORLD_ID,
  DEFAULT_VOXEL_WORLD_NAME,
  DEFAULT_VOXEL_WORLD_SEED,
  ensureVoxelTables,
} from "../_lib/db";
import type { Env } from "../_lib/env";
import { getErrorMessage, noContentOptions, noStoreJsonResponse, readJsonBody } from "../_lib/http";

const MAX_OPS_PER_REQUEST = 100;
const MAX_WORLD_COORD = 512;
const MIN_EDIT_Y = 1;
const MAX_EDIT_Y = 63;
const MAX_BLOCK_ID = 15;
const MAX_PUBLIC_WORLDS = 50;
const MAX_RETURNED_BLOCKS = 50000;

interface WorldRow {
  id: string;
  name: string;
  seed: number;
  is_locked: number;
  revision: number;
  epoch: number;
  block_count: number;
  created_at: number;
  updated_at: number;
}

interface BlockRow {
  x: number;
  y: number;
  z: number;
  block_id: number;
  rev: number;
}

function toWorldSummary(row: WorldRow): VoxelWorldSummary {
  return {
    id: row.id,
    name: row.name,
    seed: Number(row.seed) || DEFAULT_VOXEL_WORLD_SEED,
    is_locked: Number(row.is_locked) === 1,
    revision: Number(row.revision) || 0,
    epoch: Number(row.epoch) || 1,
    block_count: Number(row.block_count) || 0,
    created_at: Number(row.created_at) || 0,
    updated_at: Number(row.updated_at) || 0,
  };
}

function sanitizeWorldId(raw: string | null | undefined): string {
  const cleaned = (raw || "").trim().toLowerCase();
  if (!cleaned) return DEFAULT_VOXEL_WORLD_ID;
  if (!/^[a-z0-9_-]{2,48}$/.test(cleaned)) {
    return "";
  }
  return cleaned;
}

function sanitizeWorldName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, 32);
}

function normalizeSeed(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.abs(Math.trunc(raw)) % 2147483647 || 1337;
  }
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isFinite(parsed)) {
      return Math.abs(parsed) % 2147483647 || 1337;
    }
    let h = 2166136261;
    const text = raw.trim();
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return Math.abs(h) % 2147483647 || 1337;
  }
  return Math.floor(Math.random() * 900000000) + 100000;
}

function validateOps(
  rawOps: unknown,
): { ok: true; ops: VoxelBlockOp[] } | { ok: false; error: string } {
  if (!Array.isArray(rawOps) || rawOps.length === 0) {
    return { ok: false, error: "ops 必须为非空数组" };
  }
  if (rawOps.length > MAX_OPS_PER_REQUEST) {
    return { ok: false, error: `单次最多提交 ${MAX_OPS_PER_REQUEST} 个方块修改` };
  }

  const dedup = new Map<string, VoxelBlockOp>();
  for (const item of rawOps) {
    if (!item || typeof item !== "object") {
      return { ok: false, error: "方块操作格式无效" };
    }
    const obj = item as Record<string, unknown>;
    const x = Number(obj.x);
    const y = Number(obj.y);
    const z = Number(obj.z);
    const blockId = Number(obj.blockId);

    if (
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      !Number.isInteger(z) ||
      !Number.isInteger(blockId)
    ) {
      return { ok: false, error: "方块坐标与类型必须为整数" };
    }
    if (
      x < -MAX_WORLD_COORD ||
      x > MAX_WORLD_COORD ||
      z < -MAX_WORLD_COORD ||
      z > MAX_WORLD_COORD ||
      y < MIN_EDIT_Y ||
      y > MAX_EDIT_Y
    ) {
      return {
        ok: false,
        error: `方块坐标越界（X/Z 需在 ±${MAX_WORLD_COORD} 内，Y 需在 ${MIN_EDIT_Y}~${MAX_EDIT_Y} 内）`,
      };
    }
    if (blockId < 0 || blockId > MAX_BLOCK_ID) {
      return { ok: false, error: "无效的方块类型 ID" };
    }

    dedup.set(`${x},${y},${z}`, { x, y, z, blockId });
  }

  return { ok: true, ops: Array.from(dedup.values()) };
}

function generateWorldId(): string {
  const bytes = new Uint8Array(5);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, "0");
  }
  return `w_${hex}`;
}

function makeDefaultFallbackWorld(): VoxelWorldSummary {
  const now = Date.now();
  return {
    id: DEFAULT_VOXEL_WORLD_ID,
    name: DEFAULT_VOXEL_WORLD_NAME,
    seed: DEFAULT_VOXEL_WORLD_SEED,
    is_locked: false,
    revision: 0,
    epoch: 1,
    block_count: 0,
    created_at: now,
    updated_at: now,
  };
}

export const onRequestOptions: PagesFunction<Env> = async () => {
  return noContentOptions("GET, POST, PATCH, DELETE, OPTIONS");
};

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url);
  const action = (url.searchParams.get("action") || "").trim().toLowerCase();
  const auth = verifyAdminPassword(env, request);

  if (!env.DB) {
    if (action === "worlds") {
      const payload: VoxelWorldsListResponse = {
        status: "local_only",
        isAdmin: auth.valid,
        worlds: [makeDefaultFallbackWorld()],
        message: "当前未绑定 Cloudflare D1，已切换为本地模式",
      };
      return noStoreJsonResponse(payload);
    }
    const fallbackWorld = makeDefaultFallbackWorld();
    const payload: VoxelWorldStateResponse = {
      status: "local_only",
      isAdmin: auth.valid,
      world: fallbackWorld,
      blocks: [],
      fullSync: true,
      revision: 0,
      epoch: 1,
      message: "当前未绑定 Cloudflare D1，已切换为本地模式",
    };
    return noStoreJsonResponse(payload);
  }

  try {
    await ensureVoxelTables(env.DB);

    if (action === "worlds") {
      const res = await env.DB.prepare(
        `SELECT id, name, seed, is_locked, revision, epoch, block_count, created_at, updated_at
         FROM voxel_worlds
         ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, updated_at DESC`,
      )
        .bind(DEFAULT_VOXEL_WORLD_ID)
        .all<WorldRow>();

      const worlds = (res.results || []).map(toWorldSummary);
      const payload: VoxelWorldsListResponse = {
        status: "ok",
        isAdmin: auth.valid,
        worlds,
      };
      return noStoreJsonResponse(payload);
    }

    const worldId = sanitizeWorldId(url.searchParams.get("world"));
    if (!worldId) {
      return noStoreJsonResponse({ status: "error", message: "无效的世界 ID" }, 400);
    }

    const row = await env.DB.prepare(
      `SELECT id, name, seed, is_locked, revision, epoch, block_count, created_at, updated_at
       FROM voxel_worlds WHERE id = ?`,
    )
      .bind(worldId)
      .first<WorldRow>();

    if (!row) {
      return noStoreJsonResponse({ status: "error", message: "世界不存在或已被删除" }, 404);
    }

    const world = toWorldSummary(row);
    const hasSince = url.searchParams.has("since");
    const sinceRaw = hasSince
      ? Number.parseInt(url.searchParams.get("since") || "", 10)
      : Number.NaN;
    const clientEpochRaw = Number.parseInt(url.searchParams.get("epoch") || "0", 10);
    const since = Number.isFinite(sinceRaw) && sinceRaw >= 0 ? sinceRaw : -1;
    const epochMatches = clientEpochRaw > 0 && clientEpochRaw === world.epoch;
    const incremental = since >= 0 && epochMatches;

    let blocks: VoxelBlockDelta[] = [];
    if (incremental) {
      if (world.revision > since) {
        const deltaRes = await env.DB.prepare(
          `SELECT x, y, z, block_id, rev
           FROM voxel_blocks
           WHERE world_id = ? AND rev > ?
           ORDER BY rev ASC
           LIMIT ?`,
        )
          .bind(worldId, since, MAX_RETURNED_BLOCKS)
          .all<BlockRow>();
        blocks = (deltaRes.results || []).map((b) => ({
          x: Number(b.x),
          y: Number(b.y),
          z: Number(b.z),
          blockId: Number(b.block_id),
          rev: Number(b.rev),
        }));
      }
    } else {
      const allRes = await env.DB.prepare(
        `SELECT x, y, z, block_id, rev
         FROM voxel_blocks
         WHERE world_id = ?
         ORDER BY rev ASC
         LIMIT ?`,
      )
        .bind(worldId, MAX_RETURNED_BLOCKS)
        .all<BlockRow>();
      blocks = (allRes.results || []).map((b) => ({
        x: Number(b.x),
        y: Number(b.y),
        z: Number(b.z),
        blockId: Number(b.block_id),
        rev: Number(b.rev),
      }));
    }

    const payload: VoxelWorldStateResponse = {
      status: "ok",
      isAdmin: auth.valid,
      world,
      blocks,
      fullSync: !incremental,
      revision: world.revision,
      epoch: world.epoch,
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
    const payload: VoxelOpsResponse = {
      status: "local_only",
      revision: 0,
      epoch: 1,
      applied: 0,
      message: "未绑定 D1 数据库，更改仅保存在本地",
    };
    return noStoreJsonResponse(payload);
  }

  try {
    await ensureVoxelTables(env.DB);

    if (action === "create") {
      const name = sanitizeWorldName(body.name);
      if (!name) {
        return noStoreJsonResponse({ status: "error", message: "请填写世界名称" }, 400);
      }
      if (!auth.valid) {
        const countRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM voxel_worlds").first<{
          cnt?: number;
        }>();
        if (Number(countRow?.cnt || 0) >= MAX_PUBLIC_WORLDS) {
          return noStoreJsonResponse(
            { status: "error", message: `公共世界数量已达上限（${MAX_PUBLIC_WORLDS}）` },
            429,
          );
        }
      }

      const id = generateWorldId();
      const seed = normalizeSeed(body.seed);
      const now = Date.now();
      await env.DB.prepare(
        `INSERT INTO voxel_worlds
          (id, name, seed, is_locked, revision, epoch, block_count, created_at, updated_at)
         VALUES (?, ?, ?, 0, 0, 1, 0, ?, ?)`,
      )
        .bind(id, name, seed, now, now)
        .run();

      const world: VoxelWorldSummary = {
        id,
        name,
        seed,
        is_locked: false,
        revision: 0,
        epoch: 1,
        block_count: 0,
        created_at: now,
        updated_at: now,
      };
      const resp: VoxelWorldMutateResponse = { status: "ok", world };
      return noStoreJsonResponse(resp, 201);
    }

    if (action === "reset") {
      if (!auth.configured) {
        return noStoreJsonResponse({ status: "error", message: "服务端未配置管理员密码" }, 503);
      }
      if (!auth.valid) {
        return noStoreJsonResponse({ status: "error", message: "需要管理员权限才能重置世界" }, 401);
      }

      const worldId = sanitizeWorldId(typeof body.worldId === "string" ? body.worldId : "");
      if (!worldId) {
        return noStoreJsonResponse({ status: "error", message: "无效的世界 ID" }, 400);
      }
      const existing = await env.DB.prepare(
        `SELECT id, name, seed, is_locked, revision, epoch, block_count, created_at, updated_at
         FROM voxel_worlds WHERE id = ?`,
      )
        .bind(worldId)
        .first<WorldRow>();

      if (!existing) {
        return noStoreJsonResponse({ status: "error", message: "世界不存在" }, 404);
      }

      const nextSeed =
        body.seed !== undefined && body.seed !== ""
          ? normalizeSeed(body.seed)
          : Number(existing.seed);
      const nextEpoch = (Number(existing.epoch) || 1) + 1;
      const now = Date.now();

      await env.DB.prepare("DELETE FROM voxel_blocks WHERE world_id = ?").bind(worldId).run();
      await env.DB.prepare(
        `UPDATE voxel_worlds
         SET seed = ?, revision = 0, epoch = ?, block_count = 0, updated_at = ?
         WHERE id = ?`,
      )
        .bind(nextSeed, nextEpoch, now, worldId)
        .run();

      const world: VoxelWorldSummary = {
        ...toWorldSummary(existing),
        seed: nextSeed,
        revision: 0,
        epoch: nextEpoch,
        block_count: 0,
        updated_at: now,
      };
      const resp: VoxelWorldMutateResponse = {
        status: "ok",
        world,
        message: "世界已重置",
      };
      return noStoreJsonResponse(resp);
    }

    // Default action: "ops" — apply block edits
    const worldId = sanitizeWorldId(typeof body.worldId === "string" ? body.worldId : "");
    if (!worldId) {
      return noStoreJsonResponse({ status: "error", message: "无效的世界 ID" }, 400);
    }

    const validOps = validateOps(body.ops);
    if (!validOps.ok) {
      return noStoreJsonResponse({ status: "error", message: validOps.error }, 400);
    }

    const existing = await env.DB.prepare(
      `SELECT id, name, seed, is_locked, revision, epoch, block_count, created_at, updated_at
       FROM voxel_worlds WHERE id = ?`,
    )
      .bind(worldId)
      .first<WorldRow>();

    if (!existing) {
      return noStoreJsonResponse({ status: "error", message: "世界不存在" }, 404);
    }
    if (Number(existing.is_locked) === 1 && !auth.valid) {
      return noStoreJsonResponse(
        { status: "error", message: "该世界已被管理员锁定为只读展览模式" },
        403,
      );
    }

    const nextRev = (Number(existing.revision) || 0) + 1;
    const now = Date.now();

    const statements: D1PreparedStatement[] = [];
    for (const op of validOps.ops) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO voxel_blocks (world_id, x, y, z, block_id, rev, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(world_id, x, y, z) DO UPDATE SET
             block_id = excluded.block_id,
             rev = excluded.rev,
             updated_at = excluded.updated_at`,
        ).bind(worldId, op.x, op.y, op.z, op.blockId, nextRev, now),
      );
    }

    if (typeof env.DB.batch === "function") {
      await env.DB.batch(statements);
    } else {
      for (const stmt of statements) {
        await stmt.run();
      }
    }

    const countRow = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM voxel_blocks WHERE world_id = ?",
    )
      .bind(worldId)
      .first<{ cnt?: number }>();
    const blockCount = Number(countRow?.cnt ?? existing.block_count ?? 0);

    await env.DB.prepare(
      `UPDATE voxel_worlds
       SET revision = ?, block_count = ?, updated_at = ?
       WHERE id = ?`,
    )
      .bind(nextRev, blockCount, now, worldId)
      .run();

    const resp: VoxelOpsResponse = {
      status: "ok",
      revision: nextRev,
      epoch: Number(existing.epoch) || 1,
      applied: validOps.ops.length,
      blockCount,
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
    await ensureVoxelTables(env.DB);
    const worldId = sanitizeWorldId(typeof body.worldId === "string" ? body.worldId : "");
    if (!worldId) {
      return noStoreJsonResponse({ status: "error", message: "无效的世界 ID" }, 400);
    }

    const existing = await env.DB.prepare(
      `SELECT id, name, seed, is_locked, revision, epoch, block_count, created_at, updated_at
       FROM voxel_worlds WHERE id = ?`,
    )
      .bind(worldId)
      .first<WorldRow>();

    if (!existing) {
      return noStoreJsonResponse({ status: "error", message: "世界不存在" }, 404);
    }

    const nextName =
      body.name !== undefined ? sanitizeWorldName(body.name) || existing.name : existing.name;
    const nextLocked =
      typeof body.is_locked === "boolean" ? (body.is_locked ? 1 : 0) : Number(existing.is_locked);
    const now = Date.now();

    await env.DB.prepare(
      "UPDATE voxel_worlds SET name = ?, is_locked = ?, updated_at = ? WHERE id = ?",
    )
      .bind(nextName, nextLocked, now, worldId)
      .run();

    const resp: VoxelWorldMutateResponse = {
      status: "ok",
      world: {
        ...toWorldSummary(existing),
        name: nextName,
        is_locked: nextLocked === 1,
        updated_at: now,
      },
    };
    return noStoreJsonResponse(resp);
  } catch (err) {
    return noStoreJsonResponse({ status: "error", message: getErrorMessage(err) }, 500);
  }
};

export const onRequestDelete: PagesFunction<Env> = async ({ request, env }) => {
  const auth = verifyAdminPassword(env, request);
  if (!auth.configured) {
    return noStoreJsonResponse({ status: "error", message: "服务端未配置管理员密码" }, 503);
  }
  if (!auth.valid) {
    return noStoreJsonResponse({ status: "error", message: "需要管理员权限" }, 401);
  }
  if (!env.DB) {
    return noStoreJsonResponse({ status: "error", message: "未绑定 D1 数据库" }, 503);
  }

  const url = new URL(request.url);
  const worldId = sanitizeWorldId(url.searchParams.get("world"));
  if (!worldId) {
    return noStoreJsonResponse({ status: "error", message: "无效的世界 ID" }, 400);
  }
  if (worldId === DEFAULT_VOXEL_WORLD_ID) {
    return noStoreJsonResponse(
      { status: "error", message: "默认公共世界不可删除，如需清空请使用重置功能" },
      400,
    );
  }

  try {
    await ensureVoxelTables(env.DB);
    await env.DB.prepare("DELETE FROM voxel_blocks WHERE world_id = ?").bind(worldId).run();
    await env.DB.prepare("DELETE FROM voxel_worlds WHERE id = ?").bind(worldId).run();
    const resp: VoxelWorldMutateResponse = {
      status: "ok",
      deletedId: worldId,
      message: "世界已删除",
    };
    return noStoreJsonResponse(resp);
  } catch (err) {
    return noStoreJsonResponse({ status: "error", message: getErrorMessage(err) }, 500);
  }
};
