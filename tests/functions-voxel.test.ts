import type {
  VoxelOpsResponse,
  VoxelWorldMutateResponse,
  VoxelWorldStateResponse,
  VoxelWorldsListResponse,
} from "@shared/types";
import { describe, expect, it } from "vitest";
import { DEFAULT_VOXEL_WORLD_ID } from "../functions/_lib/db";
import type { Env } from "../functions/_lib/env";
import {
  onRequestDelete,
  onRequestGet,
  onRequestPatch,
  onRequestPost,
} from "../functions/api/voxel";

interface MockWorld {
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

interface MockBlock {
  world_id: string;
  x: number;
  y: number;
  z: number;
  block_id: number;
  rev: number;
  updated_at: number;
}

function createMockVoxelEnv(adminPassword = "secret-admin-pass") {
  const worlds = new Map<string, MockWorld>();
  const blocks = new Map<string, MockBlock>();

  const db = {
    prepare(sql: string) {
      const s = sql.replace(/\s+/g, " ").trim();
      let args: unknown[] = [];

      const execRun = async () => {
        if (s.startsWith("INSERT OR IGNORE INTO voxel_worlds")) {
          const id = String(args[0]);
          if (!worlds.has(id)) {
            worlds.set(id, {
              id,
              name: String(args[1]),
              seed: Number(args[2]),
              is_locked: 0,
              revision: 0,
              epoch: 1,
              block_count: 0,
              created_at: Number(args[3]),
              updated_at: Number(args[4]),
            });
          }
        } else if (s.startsWith("INSERT INTO voxel_worlds")) {
          const id = String(args[0]);
          worlds.set(id, {
            id,
            name: String(args[1]),
            seed: Number(args[2]),
            is_locked: 0,
            revision: 0,
            epoch: 1,
            block_count: 0,
            created_at: Number(args[3]),
            updated_at: Number(args[4]),
          });
        } else if (s.startsWith("INSERT INTO voxel_blocks")) {
          const wId = String(args[0]);
          const x = Number(args[1]);
          const y = Number(args[2]);
          const z = Number(args[3]);
          blocks.set(`${wId}:${x},${y},${z}`, {
            world_id: wId,
            x,
            y,
            z,
            block_id: Number(args[4]),
            rev: Number(args[5]),
            updated_at: Number(args[6]),
          });
        } else if (s.startsWith("UPDATE voxel_worlds SET revision = ?")) {
          const w = worlds.get(String(args[3]));
          if (w) {
            w.revision = Number(args[0]);
            w.block_count = Number(args[1]);
            w.updated_at = Number(args[2]);
          }
        } else if (s.startsWith("UPDATE voxel_worlds SET name = ?")) {
          const w = worlds.get(String(args[3]));
          if (w) {
            w.name = String(args[0]);
            w.is_locked = Number(args[1]);
            w.updated_at = Number(args[2]);
          }
        } else if (s.startsWith("UPDATE voxel_worlds SET seed = ?")) {
          const w = worlds.get(String(args[3]));
          if (w) {
            w.seed = Number(args[0]);
            w.revision = 0;
            w.epoch = Number(args[1]);
            w.block_count = 0;
            w.updated_at = Number(args[2]);
          }
        } else if (s.startsWith("DELETE FROM voxel_blocks WHERE world_id = ?")) {
          const wId = String(args[0]);
          for (const [k, v] of Array.from(blocks.entries())) {
            if (v.world_id === wId) blocks.delete(k);
          }
        } else if (s.startsWith("DELETE FROM voxel_worlds WHERE id = ?")) {
          worlds.delete(String(args[0]));
        }
        return { success: true, meta: {} };
      };

      const stmt = {
        bind(...params: unknown[]) {
          args = params;
          return stmt;
        },
        async first() {
          if (s.includes("FROM voxel_worlds WHERE id = ?")) {
            return worlds.get(String(args[0])) ?? null;
          }
          if (s === "SELECT COUNT(*) AS cnt FROM voxel_worlds") {
            return { cnt: worlds.size };
          }
          if (s === "SELECT COUNT(*) AS cnt FROM voxel_blocks WHERE world_id = ?") {
            const wId = String(args[0]);
            let cnt = 0;
            for (const b of blocks.values()) {
              if (b.world_id === wId) cnt += 1;
            }
            return { cnt };
          }
          return null;
        },
        async all() {
          if (s.includes("FROM voxel_worlds ORDER BY")) {
            return { results: Array.from(worlds.values()) };
          }
          if (s.includes("FROM voxel_blocks WHERE world_id = ? AND rev > ?")) {
            const wId = String(args[0]);
            const since = Number(args[1]);
            const results = Array.from(blocks.values())
              .filter((b) => b.world_id === wId && b.rev > since)
              .sort((a, b) => a.rev - b.rev);
            return { results };
          }
          if (s.includes("FROM voxel_blocks WHERE world_id = ? ORDER BY rev ASC")) {
            const wId = String(args[0]);
            const results = Array.from(blocks.values())
              .filter((b) => b.world_id === wId)
              .sort((a, b) => a.rev - b.rev);
            return { results };
          }
          return { results: [] };
        },
        run: execRun,
      };
      return stmt as unknown as D1PreparedStatement;
    },
    async batch(stmts: D1PreparedStatement[]) {
      const results = [];
      for (const st of stmts) {
        results.push(await st.run());
      }
      return results;
    },
  } as unknown as D1Database;

  const env: Env = { DB: db, ADMIN_PASSWORD: adminPassword };
  return { env, worlds, blocks };
}

function makeCtx(request: Request, env: Env) {
  return {
    request,
    env,
    waitUntil: () => {},
  } as unknown as Parameters<typeof onRequestGet>[0];
}

describe("Cloudflare Pages Function: /api/voxel (Public Sandbox D1 Sync)", () => {
  it("auto-seeds default public world and supports public block edits + incremental delta polling", async () => {
    const { env } = createMockVoxelEnv();

    const listResp = await onRequestGet(
      makeCtx(new Request("https://example.com/api/voxel?action=worlds"), env),
    );
    expect(listResp.status).toBe(200);
    const listJson = (await listResp.json()) as VoxelWorldsListResponse;
    expect(listJson.worlds).toHaveLength(1);
    expect(listJson.worlds[0]?.id).toBe(DEFAULT_VOXEL_WORLD_ID);

    // 新世界 revision=0 时携带 since=0&epoch=1 增量轮询不应触发 fullSync 重置
    const idlePollResp = await onRequestGet(
      makeCtx(
        new Request(
          `https://example.com/api/voxel?world=${DEFAULT_VOXEL_WORLD_ID}&since=0&epoch=1`,
        ),
        env,
      ),
    );
    const idlePollJson = (await idlePollResp.json()) as VoxelWorldStateResponse;
    expect(idlePollJson.fullSync).toBe(false);
    expect(idlePollJson.revision).toBe(0);
    expect(idlePollJson.blocks).toHaveLength(0);

    // 游客提交 3 条操作（其中同一坐标覆写应自动去重为 2 条）
    const post1 = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/voxel?action=ops", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            worldId: DEFAULT_VOXEL_WORLD_ID,
            ops: [
              { x: 2, y: 24, z: 3, blockId: 9 },
              { x: 2, y: 24, z: 3, blockId: 14 },
              { x: 3, y: 24, z: 3, blockId: 12 },
            ],
          }),
        }),
        env,
      ),
    );
    expect(post1.status).toBe(200);
    const opsRes1 = (await post1.json()) as VoxelOpsResponse;
    expect(opsRes1.revision).toBe(1);
    expect(opsRes1.applied).toBe(2);
    expect(opsRes1.blockCount).toBe(2);

    // 再提交第 2 批操作 -> revision 递增为 2
    await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/voxel?action=ops", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            worldId: DEFAULT_VOXEL_WORLD_ID,
            ops: [{ x: 4, y: 25, z: 3, blockId: 10 }],
          }),
        }),
        env,
      ),
    );

    // 客户端携带 since=1&epoch=1 增量轮询，只收到 rev=2 的 1 条改动
    const pollResp = await onRequestGet(
      makeCtx(
        new Request(
          `https://example.com/api/voxel?world=${DEFAULT_VOXEL_WORLD_ID}&since=1&epoch=1`,
        ),
        env,
      ),
    );
    const pollJson = (await pollResp.json()) as VoxelWorldStateResponse;
    expect(pollJson.fullSync).toBe(false);
    expect(pollJson.revision).toBe(2);
    expect(pollJson.blocks).toHaveLength(1);
    expect(pollJson.blocks[0]?.x).toBe(4);
    expect(pollJson.blocks[0]?.blockId).toBe(10);
  });

  it("rejects bedrock y=0 edits, invalid blockIds, and oversized anti-abuse batches", async () => {
    const { env } = createMockVoxelEnv();

    const bedrockResp = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/voxel?action=ops", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            worldId: DEFAULT_VOXEL_WORLD_ID,
            ops: [{ x: 0, y: 0, z: 0, blockId: 0 }],
          }),
        }),
        env,
      ),
    );
    expect(bedrockResp.status).toBe(400);

    const tooManyOps = Array.from({ length: 101 }, (_, i) => ({
      x: i,
      y: 25,
      z: 0,
      blockId: 1,
    }));
    const abuseResp = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/voxel?action=ops", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            worldId: DEFAULT_VOXEL_WORLD_ID,
            ops: tooManyOps,
          }),
        }),
        env,
      ),
    );
    expect(abuseResp.status).toBe(400);
  });

  it("enforces admin lock/reset/delete protection and bumps epoch on reset", async () => {
    const { env } = createMockVoxelEnv("admin123");

    // 访客创建自定义世界
    const createResp = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/voxel?action=create", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "海边木屋", seed: "2026" }),
        }),
        env,
      ),
    );
    expect(createResp.status).toBe(201);
    const created = (await createResp.json()) as VoxelWorldMutateResponse;
    const customId = created.world!.id;

    // 管理员锁定该世界
    const lockResp = await onRequestPatch(
      makeCtx(
        new Request("https://example.com/api/voxel", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "X-Admin-Password": "admin123",
          },
          body: JSON.stringify({ worldId: customId, is_locked: true }),
        }),
        env,
      ),
    );
    expect(lockResp.status).toBe(200);

    // 游客写入被 403 拒绝
    const guestWrite = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/voxel?action=ops", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            worldId: customId,
            ops: [{ x: 1, y: 24, z: 1, blockId: 6 }],
          }),
        }),
        env,
      ),
    );
    expect(guestWrite.status).toBe(403);

    // 管理员写入成功
    const adminWrite = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/voxel?action=ops", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Admin-Password": "admin123",
          },
          body: JSON.stringify({
            worldId: customId,
            ops: [{ x: 1, y: 24, z: 1, blockId: 6 }],
          }),
        }),
        env,
      ),
    );
    expect(adminWrite.status).toBe(200);

    // 管理员重置世界 -> epoch 递增为 2，旧 epoch 轮询会收到 fullSync = true
    const resetResp = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/voxel?action=reset", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Admin-Password": "admin123",
          },
          body: JSON.stringify({ worldId: customId, seed: 9999 }),
        }),
        env,
      ),
    );
    expect(resetResp.status).toBe(200);

    const stalePoll = await onRequestGet(
      makeCtx(new Request(`https://example.com/api/voxel?world=${customId}&since=1&epoch=1`), env),
    );
    const staleJson = (await stalePoll.json()) as VoxelWorldStateResponse;
    expect(staleJson.fullSync).toBe(true);
    expect(staleJson.epoch).toBe(2);
    expect(staleJson.blocks).toHaveLength(0);

    // 默认世界不可删除，自定义世界可由管理员删除
    const delDefault = await onRequestDelete(
      makeCtx(
        new Request(`https://example.com/api/voxel?world=${DEFAULT_VOXEL_WORLD_ID}`, {
          method: "DELETE",
          headers: { "X-Admin-Password": "admin123" },
        }),
        env,
      ),
    );
    expect(delDefault.status).toBe(400);

    const delCustom = await onRequestDelete(
      makeCtx(
        new Request(`https://example.com/api/voxel?world=${customId}`, {
          method: "DELETE",
          headers: { "X-Admin-Password": "admin123" },
        }),
        env,
      ),
    );
    expect(delCustom.status).toBe(200);
  });
});
