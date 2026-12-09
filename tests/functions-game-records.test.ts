import type { GameRecordSubmitResponse, GameRecordsResponse } from "@shared/types";
import { describe, expect, it } from "vitest";
import type { Env } from "../functions/_lib/env";
import { onRequestGet, onRequestPost } from "../functions/api/game-records";

interface MockRow {
  game_id: string;
  best_value: number;
  updated_at: number;
}

function createMockGameRecordsEnv() {
  const rows = new Map<string, MockRow>();

  const db = {
    prepare(sql: string) {
      const s = sql.replace(/\s+/g, " ").trim();
      let args: unknown[] = [];

      const stmt = {
        bind(...params: unknown[]) {
          args = params;
          return stmt;
        },
        async first() {
          if (s.startsWith("SELECT game_id, best_value, updated_at FROM game_records WHERE")) {
            return rows.get(String(args[0])) ?? null;
          }
          return null;
        },
        async all() {
          if (s === "SELECT game_id, best_value, updated_at FROM game_records") {
            return { results: Array.from(rows.values()) };
          }
          return { results: [] };
        },
        async run() {
          if (s.startsWith("INSERT OR IGNORE INTO game_records")) {
            const id = String(args[0]);
            if (!rows.has(id)) {
              rows.set(id, {
                game_id: id,
                best_value: Number(args[1]),
                updated_at: Number(args[2]),
              });
            }
          } else if (s.startsWith("UPDATE game_records SET best_value = ?")) {
            const val = Number(args[0]);
            const updatedAt = Number(args[1]);
            const id = String(args[2]);
            const existing = rows.get(id);
            if (existing) {
              const isHigher = s.includes("best_value < ?");
              const shouldUpdate = isHigher ? existing.best_value < val : existing.best_value > val;
              if (shouldUpdate) {
                existing.best_value = val;
                existing.updated_at = updatedAt;
              }
            }
          }
          return { success: true, meta: {} };
        },
      };
      return stmt as unknown as D1PreparedStatement;
    },
  } as unknown as D1Database;

  const env: Env = { DB: db };
  return { env, rows };
}

function makeCtx(request: Request, env: Env) {
  return {
    request,
    env,
    waitUntil: () => {},
  } as unknown as Parameters<typeof onRequestGet>[0];
}

describe("Cloudflare Pages Function: /api/game-records", () => {
  it("tracks highest score for 2048 and lowest moves for puzzle & memory", async () => {
    const { env } = createMockGameRecordsEnv();

    const emptyResp = await onRequestGet(
      makeCtx(new Request("https://example.com/api/game-records"), env),
    );
    expect(emptyResp.status).toBe(200);
    const emptyJson = (await emptyResp.json()) as GameRecordsResponse;
    expect(emptyJson.records["2048"]).toBeNull();
    expect(emptyJson.records.puzzle).toBeNull();
    expect(emptyJson.records.memory).toBeNull();

    // 2048: 1024 -> updated, 512 -> ignored, 2048 -> updated
    const r1 = (await (
      await onRequestPost(
        makeCtx(
          new Request("https://example.com/api/game-records", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ gameId: "2048", value: 1024 }),
          }),
          env,
        ),
      )
    ).json()) as GameRecordSubmitResponse;
    expect(r1.updated).toBe(true);
    expect(r1.record?.best_value).toBe(1024);

    const r2 = (await (
      await onRequestPost(
        makeCtx(
          new Request("https://example.com/api/game-records", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ gameId: "2048", value: 512 }),
          }),
          env,
        ),
      )
    ).json()) as GameRecordSubmitResponse;
    expect(r2.updated).toBe(false);
    expect(r2.record?.best_value).toBe(1024);

    const r3 = (await (
      await onRequestPost(
        makeCtx(
          new Request("https://example.com/api/game-records", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ gameId: "2048", value: 2048 }),
          }),
          env,
        ),
      )
    ).json()) as GameRecordSubmitResponse;
    expect(r3.updated).toBe(true);
    expect(r3.record?.best_value).toBe(2048);

    // puzzle & memory: lower moves is better
    const p1 = (await (
      await onRequestPost(
        makeCtx(
          new Request("https://example.com/api/game-records", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ gameId: "puzzle", value: 35 }),
          }),
          env,
        ),
      )
    ).json()) as GameRecordSubmitResponse;
    expect(p1.updated).toBe(true);

    const p2 = (await (
      await onRequestPost(
        makeCtx(
          new Request("https://example.com/api/game-records", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ gameId: "puzzle", value: 40 }),
          }),
          env,
        ),
      )
    ).json()) as GameRecordSubmitResponse;
    expect(p2.updated).toBe(false);
    expect(p2.record?.best_value).toBe(35);

    const p3 = (await (
      await onRequestPost(
        makeCtx(
          new Request("https://example.com/api/game-records", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ gameId: "puzzle", value: 21 }),
          }),
          env,
        ),
      )
    ).json()) as GameRecordSubmitResponse;
    expect(p3.updated).toBe(true);
    expect(p3.record?.best_value).toBe(21);

    const m1 = (await (
      await onRequestPost(
        makeCtx(
          new Request("https://example.com/api/game-records", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ gameId: "memory", value: 14 }),
          }),
          env,
        ),
      )
    ).json()) as GameRecordSubmitResponse;
    expect(m1.updated).toBe(true);
    expect(m1.records.memory?.best_value).toBe(14);
  });

  it("rejects invalid game IDs and out-of-range values, and falls back gracefully without DB", async () => {
    const { env } = createMockGameRecordsEnv();

    const badGame = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/game-records", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ gameId: "tetris", value: 100 }),
        }),
        env,
      ),
    );
    expect(badGame.status).toBe(400);

    const impossibleMemory = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/game-records", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ gameId: "memory", value: 3 }),
        }),
        env,
      ),
    );
    expect(impossibleMemory.status).toBe(400);

    const noDbResp = await onRequestGet(
      makeCtx(new Request("https://example.com/api/game-records"), {} as Env),
    );
    const noDbJson = (await noDbResp.json()) as GameRecordsResponse;
    expect(noDbJson.status).toBe("local_only");
  });
});
