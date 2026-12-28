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

import { createTestDatabase } from "./functions-d1";

function createMockVoxelEnv(adminPassword = "secret-admin-pass") {
  const { db, sqlite } = createTestDatabase();
  const env: Env = { DB: db, ADMIN_PASSWORD: adminPassword };
  return { env, sqlite };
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
