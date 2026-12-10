import type {
  SignBoardMutateResponse,
  SignBoardStateResponse,
  SignOpsResponse,
} from "@shared/types";
import { describe, expect, it } from "vitest";
import { DEFAULT_SIGN_BOARD_ID } from "../functions/_lib/db";
import type { Env } from "../functions/_lib/env";
import { onRequestGet, onRequestPatch, onRequestPost } from "../functions/api/sign";

interface MockBoardMeta {
  id: string;
  is_locked: number;
  revision: number;
  epoch: number;
  active_count: number;
  updated_at: number;
}

interface MockStroke {
  id: string;
  brush: string;
  color: string;
  size: number;
  points_json: string;
  deleted: number;
  rev: number;
  created_at: number;
  updated_at: number;
}

function createMockSignEnv(adminPassword = "secret-admin-pass") {
  const boardMeta = new Map<string, MockBoardMeta>();
  const strokes = new Map<string, MockStroke>();

  const db = {
    prepare(sql: string) {
      const s = sql.replace(/\s+/g, " ").trim();
      let args: unknown[] = [];

      const execRun = async () => {
        if (s.startsWith("INSERT OR IGNORE INTO sign_board_meta")) {
          const id = String(args[0]);
          if (!boardMeta.has(id)) {
            boardMeta.set(id, {
              id,
              is_locked: 0,
              revision: 0,
              epoch: 1,
              active_count: 0,
              updated_at: Number(args[1]),
            });
          }
        } else if (s.startsWith("INSERT INTO sign_strokes")) {
          const id = String(args[0]);
          const existing = strokes.get(id);
          strokes.set(id, {
            id,
            brush: String(args[1]),
            color: String(args[2]),
            size: Number(args[3]),
            points_json: String(args[4]),
            deleted: 0,
            rev: Number(args[5]),
            created_at: existing ? existing.created_at : Number(args[6]),
            updated_at: Number(args[7]),
          });
        } else if (s.startsWith("UPDATE sign_strokes SET deleted = 1")) {
          const rev = Number(args[0]);
          const updatedAt = Number(args[1]);
          const id = String(args[2]);
          const existing = strokes.get(id);
          if (existing) {
            existing.deleted = 1;
            existing.points_json = "[]";
            existing.rev = rev;
            existing.updated_at = updatedAt;
          }
        } else if (s === "DELETE FROM sign_strokes") {
          strokes.clear();
        } else if (s.startsWith("UPDATE sign_board_meta SET revision = 0, epoch = ?")) {
          const meta = boardMeta.get(String(args[2]));
          if (meta) {
            meta.revision = 0;
            meta.epoch = Number(args[0]);
            meta.active_count = 0;
            meta.updated_at = Number(args[1]);
          }
        } else if (s.startsWith("UPDATE sign_board_meta SET revision = ?, active_count = ?")) {
          const meta = boardMeta.get(String(args[3]));
          if (meta) {
            meta.revision = Number(args[0]);
            meta.active_count = Number(args[1]);
            meta.updated_at = Number(args[2]);
          }
        } else if (s.startsWith("UPDATE sign_board_meta SET is_locked = ?")) {
          const meta = boardMeta.get(String(args[2]));
          if (meta) {
            meta.is_locked = Number(args[0]);
            meta.updated_at = Number(args[1]);
          }
        }
        return { success: true, meta: {} };
      };

      const stmt = {
        bind(...params: unknown[]) {
          args = params;
          return stmt;
        },
        async first() {
          if (s.includes("FROM sign_board_meta WHERE id = ?")) {
            return boardMeta.get(String(args[0])) ?? null;
          }
          if (s === "SELECT COUNT(*) AS cnt FROM sign_strokes WHERE deleted = 0") {
            let cnt = 0;
            for (const row of strokes.values()) {
              if (row.deleted === 0) cnt += 1;
            }
            return { cnt };
          }
          return null;
        },
        async all() {
          if (s.includes("FROM sign_strokes WHERE rev > ?")) {
            const since = Number(args[0]);
            const limit = Number(args[1]);
            const results = Array.from(strokes.values())
              .filter((row) => row.rev > since)
              .sort((a, b) => a.rev - b.rev)
              .slice(0, limit);
            return { results };
          }
          if (s.includes("FROM sign_strokes WHERE deleted = 0")) {
            const limit = Number(args[0]);
            const results = Array.from(strokes.values())
              .filter((row) => row.deleted === 0)
              .sort((a, b) => a.rev - b.rev)
              .slice(0, limit);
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
  return { env, boardMeta, strokes };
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
