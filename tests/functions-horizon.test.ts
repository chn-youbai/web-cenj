import type { HorizonLeaderboardResponse, HorizonSubmitResponse } from "@shared/types";
import { describe, expect, it } from "vitest";
import type { Env } from "../functions/_lib/env";
import { onRequestGet, onRequestPost } from "../functions/api/horizon";

interface MockHorizonRow {
  id: string;
  category: string;
  nickname: string;
  car_id: string;
  score: number;
  created_at: number;
}

function createMockHorizonEnv() {
  const rows: MockHorizonRow[] = [];

  const db = {
    prepare(sql: string) {
      const s = sql.replace(/\s+/g, " ").trim();
      let args: unknown[] = [];

      const stmt = {
        bind(...params: unknown[]) {
          args = params;
          return stmt;
        },
        async all() {
          if (s.includes("FROM horizon_scores WHERE category = ?")) {
            const cat = String(args[0]);
            const limit = Number(args[1]) || 10;
            const desc = s.includes("ORDER BY score DESC");
            const filtered = rows
              .filter((r) => r.category === cat)
              .sort((a, b) =>
                desc
                  ? b.score - a.score || a.created_at - b.created_at
                  : a.score - b.score || a.created_at - b.created_at,
              )
              .slice(0, limit);
            return { results: filtered };
          }
          return { results: [] };
        },
        async run() {
          if (s.startsWith("INSERT INTO horizon_scores")) {
            rows.push({
              id: String(args[0]),
              category: String(args[1]),
              nickname: String(args[2]),
              car_id: String(args[3]),
              score: Number(args[4]),
              created_at: Number(args[5]),
            });
          } else if (s.startsWith("DELETE FROM horizon_scores WHERE category = ?")) {
            const cat = String(args[0]);
            const keep = Number(args[2]) || 50;
            const desc = s.includes("ORDER BY score DESC");
            const catRows = rows
              .filter((r) => r.category === cat)
              .sort((a, b) =>
                desc
                  ? b.score - a.score || a.created_at - b.created_at
                  : a.score - b.score || a.created_at - b.created_at,
              );
            const keepIds = new Set(catRows.slice(0, keep).map((r) => r.id));
            for (let i = rows.length - 1; i >= 0; i--) {
              const row = rows[i];
              if (row && row.category === cat && !keepIds.has(row.id)) {
                rows.splice(i, 1);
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

describe("Cloudflare Pages Function: /api/horizon (Neon Horizon Leaderboards)", () => {
  it("sorts speed_trap & drift_score descending and lap_time ascending, and flags new records", async () => {
    const { env } = createMockHorizonEnv();

    const initResp = await onRequestGet(
      makeCtx(new Request("https://example.com/api/horizon"), env),
    );
    expect(initResp.status).toBe(200);
    const initBody = (await initResp.json()) as HorizonLeaderboardResponse;
    expect(initBody.status).toBe("ok");
    expect(initBody.leaderboards.lap_time).toEqual([]);

    // 测速点提交：280 -> 326（刷新第 1 名）
    const s1 = (await (
      await onRequestPost(
        makeCtx(
          new Request("https://example.com/api/horizon", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              category: "speed_trap",
              score: 280,
              carId: "apex_gtr",
              nickname: "夜神",
            }),
          }),
          env,
        ),
      )
    ).json()) as HorizonSubmitResponse;
    expect(s1.isNewRecord).toBe(true);
    expect(s1.rank).toBe(1);

    const s2 = (await (
      await onRequestPost(
        makeCtx(
          new Request("https://example.com/api/horizon", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              category: "speed_trap",
              score: 326,
              carId: "spectre_v12",
              nickname: "  <NeonKing>  ",
            }),
          }),
          env,
        ),
      )
    ).json()) as HorizonSubmitResponse;
    expect(s2.isNewRecord).toBe(true);
    expect(s2.rank).toBe(1);
    expect(s2.entry?.nickname).toBe("NeonKing");
    expect(s2.leaderboards.speed_trap.map((r) => r.score)).toEqual([326, 280]);

    // 环道计时赛（用时越短越好）：42500ms -> 38200ms（刷新第 1 名）
    await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/horizon", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            category: "lap_time",
            score: 42500,
            carId: "apex_gtr",
            nickname: "A",
          }),
        }),
        env,
      ),
    );
    const lap2 = (await (
      await onRequestPost(
        makeCtx(
          new Request("https://example.com/api/horizon", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              category: "lap_time",
              score: 38200,
              carId: "drift_rx9",
              nickname: "B",
            }),
          }),
          env,
        ),
      )
    ).json()) as HorizonSubmitResponse;
    expect(lap2.isNewRecord).toBe(true);
    expect(lap2.rank).toBe(1);
    expect(lap2.leaderboards.lap_time.map((r) => r.score)).toEqual([38200, 42500]);
  });

  it("validates payload bounds and falls back cleanly to local_only when D1 is unbound", async () => {
    const { env } = createMockHorizonEnv();

    const badCat = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/horizon", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ category: "unknown", score: 200 }),
        }),
        env,
      ),
    );
    expect(badCat.status).toBe(400);

    const badScore = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/horizon", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ category: "speed_trap", score: 9999 }),
        }),
        env,
      ),
    );
    expect(badScore.status).toBe(400);

    const localEnv: Env = {};
    const localResp = await onRequestGet(
      makeCtx(new Request("https://example.com/api/horizon"), localEnv),
    );
    expect(localResp.status).toBe(200);
    const localBody = (await localResp.json()) as HorizonLeaderboardResponse;
    expect(localBody.status).toBe("local_only");
  });
});
