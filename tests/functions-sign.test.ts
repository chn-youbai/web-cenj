import type {
  SignBoardMutateResponse,
  SignBoardStateResponse,
  SignOpsResponse,
} from "@shared/types";
import { describe, expect, it } from "vitest";
import { DEFAULT_SIGN_BOARD_ID } from "../functions/_lib/db";
import type { Env } from "../functions/_lib/env";
import { onRequestGet, onRequestPatch, onRequestPost } from "../functions/api/sign";

import { createTestDatabase } from "./functions-d1";

function createMockSignEnv(adminPassword = "secret-admin-pass") {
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

describe("Cloudflare Pages Function: /api/sign (Infinite Canvas Sync)", () => {
  it("auto-seeds default board and treats since=0&epoch=1 as an incremental empty poll", async () => {
    const { env } = createMockSignEnv();

    const initResp = await onRequestGet(makeCtx(new Request("https://example.com/api/sign"), env));
    expect(initResp.status).toBe(200);
    const initData = (await initResp.json()) as SignBoardStateResponse;
    expect(initData.status).toBe("ok");
    expect(initData.board.id).toBe(DEFAULT_SIGN_BOARD_ID);
    expect(initData.fullSync).toBe(true);
    expect(initData.revision).toBe(0);
    expect(initData.epoch).toBe(1);
    expect(initData.strokes).toEqual([]);

    const deltaResp = await onRequestGet(
      makeCtx(new Request("https://example.com/api/sign?since=0&epoch=1"), env),
    );
    expect(deltaResp.status).toBe(200);
    const deltaData = (await deltaResp.json()) as SignBoardStateResponse;
    expect(deltaData.fullSync).toBe(false);
    expect(deltaData.revision).toBe(0);
    expect(deltaData.strokes).toEqual([]);
    expect(deltaData.deletedIds).toEqual([]);
  });

  it("supports public stroke put, open eraser tombstone delete, incremental delta, and undo restore", async () => {
    const { env } = createMockSignEnv();

    const strokeA = {
      id: "s_alpha_001",
      brush: "fountain",
      color: "ink",
      size: 5,
      points: [10, 20, 1.1, 45, 55, 0.85],
      created_at: 1700000000000,
    };
    const strokeB = {
      id: "s_beta_002",
      brush: "highlighter",
      color: "#d97757",
      size: 16,
      points: [100, 120, 1, 240, 120, 1],
      created_at: 1700000001000,
    };

    const putResp = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/sign?action=ops", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ops: [
              { type: "put", stroke: strokeA },
              { type: "put", stroke: strokeB },
            ],
          }),
        }),
        env,
      ),
    );
    expect(putResp.status).toBe(200);
    const putData = (await putResp.json()) as SignOpsResponse;
    expect(putData.revision).toBe(1);
    expect(putData.activeCount).toBe(2);

    const deltaAfterPut = await onRequestGet(
      makeCtx(new Request("https://example.com/api/sign?since=0&epoch=1"), env),
    );
    const deltaPutBody = (await deltaAfterPut.json()) as SignBoardStateResponse;
    expect(deltaPutBody.fullSync).toBe(false);
    expect(deltaPutBody.strokes).toHaveLength(2);
    expect(deltaPutBody.deletedIds).toEqual([]);

    // 另一位游客用整笔橡皮擦删除 strokeA
    const delResp = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/sign?action=ops", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ops: [{ type: "delete", id: strokeA.id }],
          }),
        }),
        env,
      ),
    );
    expect(delResp.status).toBe(200);
    const delData = (await delResp.json()) as SignOpsResponse;
    expect(delData.revision).toBe(2);
    expect(delData.activeCount).toBe(1);

    const deltaAfterDel = await onRequestGet(
      makeCtx(new Request("https://example.com/api/sign?since=1&epoch=1"), env),
    );
    const deltaDelBody = (await deltaAfterDel.json()) as SignBoardStateResponse;
    expect(deltaDelBody.fullSync).toBe(false);
    expect(deltaDelBody.strokes).toEqual([]);
    expect(deltaDelBody.deletedIds).toEqual([strokeA.id]);

    // 撤销橡皮擦恢复 strokeA（deleted 翻回 0）
    const restoreResp = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/sign?action=ops", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ops: [{ type: "put", stroke: strokeA }],
          }),
        }),
        env,
      ),
    );
    expect(restoreResp.status).toBe(200);
    const restoreData = (await restoreResp.json()) as SignOpsResponse;
    expect(restoreData.revision).toBe(3);
    expect(restoreData.activeCount).toBe(2);

    const fullAfterRestore = await onRequestGet(
      makeCtx(new Request("https://example.com/api/sign"), env),
    );
    const fullBody = (await fullAfterRestore.json()) as SignBoardStateResponse;
    expect(fullBody.strokes.map((s) => s.id)).toEqual([strokeB.id, strokeA.id]);
  });

  it("rejects invalid stroke payloads (span > 4000, invalid ID, >50 ops)", async () => {
    const { env } = createMockSignEnv();

    const oversizedSpanResp = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/sign?action=ops", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ops: [
              {
                type: "put",
                stroke: {
                  id: "s_span_fail",
                  brush: "marker",
                  color: "ink",
                  size: 4,
                  points: [0, 0, 1, 4500, 0, 1],
                  created_at: 1700000000000,
                },
              },
            ],
          }),
        }),
        env,
      ),
    );
    expect(oversizedSpanResp.status).toBe(400);

    const badIdResp = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/sign?action=ops", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ops: [{ type: "delete", id: "invalid-id" }],
          }),
        }),
        env,
      ),
    );
    expect(badIdResp.status).toBe(400);

    const tooManyOps = Array.from({ length: 51 }, (_, idx) => ({
      type: "delete",
      id: `s_too_many_${String(idx).padStart(2, "0")}`,
    }));
    const tooManyResp = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/sign?action=ops", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ops: tooManyOps }),
        }),
        env,
      ),
    );
    expect(tooManyResp.status).toBe(400);
  });

  it("enforces admin lock (403 for guests) and clear (epoch bump forcing fullSync on stale poll)", async () => {
    const { env } = createMockSignEnv("top-secret");

    await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/sign?action=ops", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ops: [
              {
                type: "put",
                stroke: {
                  id: "s_lock_test_01",
                  brush: "fountain",
                  color: "#2e6b9e",
                  size: 6,
                  points: [0, 0, 1, 20, 20, 1],
                  created_at: 1700000000000,
                },
              },
            ],
          }),
        }),
        env,
      ),
    );

    const unauthorizedPatch = await onRequestPatch(
      makeCtx(
        new Request("https://example.com/api/sign", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ is_locked: true }),
        }),
        env,
      ),
    );
    expect(unauthorizedPatch.status).toBe(401);

    const lockResp = await onRequestPatch(
      makeCtx(
        new Request("https://example.com/api/sign", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "X-Admin-Password": "top-secret",
          },
          body: JSON.stringify({ is_locked: true }),
        }),
        env,
      ),
    );
    expect(lockResp.status).toBe(200);
    const lockBody = (await lockResp.json()) as SignBoardMutateResponse;
    expect(lockBody.board?.is_locked).toBe(true);

    const guestBlocked = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/sign?action=ops", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ops: [{ type: "delete", id: "s_lock_test_01" }],
          }),
        }),
        env,
      ),
    );
    expect(guestBlocked.status).toBe(403);

    const clearResp = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/sign?action=clear", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Admin-Password": "top-secret",
          },
          body: JSON.stringify({}),
        }),
        env,
      ),
    );
    expect(clearResp.status).toBe(200);
    const clearBody = (await clearResp.json()) as SignBoardMutateResponse;
    expect(clearBody.board?.epoch).toBe(2);
    expect(clearBody.board?.revision).toBe(0);
    expect(clearBody.board?.active_count).toBe(0);

    const stalePoll = await onRequestGet(
      makeCtx(new Request("https://example.com/api/sign?since=1&epoch=1"), env),
    );
    const staleBody = (await stalePoll.json()) as SignBoardStateResponse;
    expect(staleBody.fullSync).toBe(true);
    expect(staleBody.epoch).toBe(2);
    expect(staleBody.strokes).toEqual([]);
  });
});
