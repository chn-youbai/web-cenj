import type { HorizonLeaderboardResponse, HorizonSubmitResponse } from "@shared/types";
import { describe, expect, it } from "vitest";
import type { Env } from "../functions/_lib/env";
import { onRequestGet, onRequestPost } from "../functions/api/horizon";

interface MockHorizonRow {
  id: string;
  track_id: string;
  category: string;
  nickname: string;
  car_id: string;
  model_id: string | null;
  score: number;
  created_at: number;
}

function createMockHorizonEnv(
  seedLegacyRows: Omit<MockHorizonRow, "track_id" | "model_id">[] = [],
) {
  const rows: MockHorizonRow[] = seedLegacyRows.map((r) => ({
    ...r,
    // 模拟旧表 ALTER TABLE ADD COLUMN track_id DEFAULT 'twilight_lake', model_id NULL 后的真实状态
    track_id: "twilight_lake",
    model_id: null,
  }));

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
          if (s.includes("FROM horizon_scores WHERE track_id = ? AND category = ?")) {
            const trackId = String(args[0]);
            const cat = String(args[1]);
            const limit = Number(args[2]) || 10;
            const desc = s.includes("ORDER BY score DESC");
            const filtered = rows
              .filter((r) => r.track_id === trackId && r.category === cat)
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
              track_id: String(args[1]),
              category: String(args[2]),
              nickname: String(args[3]),
              car_id: String(args[4]),
              model_id: args[5] === null || args[5] === undefined ? null : String(args[5]),
              score: Number(args[6]),
              created_at: Number(args[7]),
            });
          } else if (
            s.startsWith("DELETE FROM horizon_scores WHERE track_id = ? AND category = ?")
          ) {
            const trackId = String(args[0]);
            const cat = String(args[1]);
            const keep = Number(args[4]) || 50;
            const desc = s.includes("ORDER BY score DESC");
            const groupRows = rows
              .filter((r) => r.track_id === trackId && r.category === cat)
              .sort((a, b) =>
                desc
                  ? b.score - a.score || a.created_at - b.created_at
                  : a.score - b.score || a.created_at - b.created_at,
              );
            const keepIds = new Set(groupRows.slice(0, keep).map((r) => r.id));
            for (let i = rows.length - 1; i >= 0; i--) {
              const row = rows[i];
              if (row && row.track_id === trackId && row.category === cat && !keepIds.has(row.id)) {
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

describe("Cloudflare Pages Function: /api/horizon (Multi-Track Horizon Leaderboards)", () => {
  it("sorts speed_trap & drift_score descending and lap_time ascending, defaulting legacy payloads to twilight_lake", async () => {
    const { env } = createMockHorizonEnv();

    const initResp = await onRequestGet(
      makeCtx(new Request("https://example.com/api/horizon"), env),
    );
    expect(initResp.status).toBe(200);
    const initBody = (await initResp.json()) as HorizonLeaderboardResponse;
    expect(initBody.status).toBe("ok");
    expect(initBody.trackId).toBe("twilight_lake");
    expect(initBody.leaderboards.lap_time).toEqual([]);

    // 旧客户端未传 trackId / modelId：自动归入暮光湖环线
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
    expect(s1.trackId).toBe("twilight_lake");
    expect(s1.entry?.track_id).toBe("twilight_lake");
    expect(s1.entry?.model_id).toBeUndefined();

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
              modelId: "cape_gt",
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
    expect(s2.entry?.model_id).toBe("cape_gt");
    expect(s2.leaderboards.speed_trap.map((r) => r.score)).toEqual([326, 280]);

    // 环道计时赛（用时越短越好）：42500ms -> 38200ms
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
              modelId: "gravel_rs",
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

  it("isolates twilight_lake and tidal_coast leaderboards and prunes Top 50 per (track_id, category)", async () => {
    const { env, rows } = createMockHorizonEnv([
      {
        id: "legacy_twilight_1",
        category: "lap_time",
        nickname: "老玩家",
        car_id: "apex_gtr",
        score: 63500,
        created_at: 1000,
      },
    ]);

    // 向新地图 tidal_coast 连续写入 55 条圈速成绩，触发前 50 名裁剪
    for (let i = 0; i < 55; i++) {
      const resp = await onRequestPost(
        makeCtx(
          new Request("https://example.com/api/horizon", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              trackId: "tidal_coast",
              category: "lap_time",
              score: 65000 + i * 250,
              carId: "spectre_v12",
              modelId: i % 2 ? "toy_car" : "car_concept",
              nickname: `Coast_${i}`,
            }),
          }),
          env,
        ),
      );
      expect(resp.status).toBe(200);
    }

    // 1. 新图 tidal_coast 被精确裁剪为最快的前 50 条（65000 .. 77250）
    const tidalRows = rows.filter((r) => r.track_id === "tidal_coast" && r.category === "lap_time");
    expect(tidalRows).toHaveLength(50);
    expect(new Set(tidalRows.map((r) => r.model_id))).toEqual(new Set(["car_concept", "toy_car"]));
    expect(Math.min(...tidalRows.map((r) => r.score))).toBe(65000);
    expect(Math.max(...tidalRows.map((r) => r.score))).toBe(65000 + 49 * 250);

    // 2. 原图 twilight_lake 历史记录完好无损，绝不被新图成绩挤掉
    const twilightResp = (await (
      await onRequestGet(makeCtx(new Request("https://example.com/api/horizon"), env))
    ).json()) as HorizonLeaderboardResponse;
    expect(twilightResp.leaderboards.lap_time).toHaveLength(1);
    expect(twilightResp.leaderboards.lap_time[0]?.id).toBe("legacy_twilight_1");

    // 3. 查询 ?track=tidal_coast 返回新图前 10
    const tidalResp = (await (
      await onRequestGet(
        makeCtx(new Request("https://example.com/api/horizon?track=tidal_coast"), env),
      )
    ).json()) as HorizonLeaderboardResponse;
    expect(tidalResp.trackId).toBe("tidal_coast");
    expect(tidalResp.leaderboards.lap_time).toHaveLength(10);
    expect(tidalResp.leaderboards.lap_time[0]?.score).toBe(65000);
    expect(tidalResp.leaderboards.lap_time[0]?.model_id).toBe("car_concept");
  });

  it("validates payload bounds, rejects unknown trackId, and falls back to local_only when D1 is unbound", async () => {
    const { env } = createMockHorizonEnv();

    const badTrackGet = await onRequestGet(
      makeCtx(new Request("https://example.com/api/horizon?track=mars_loop"), env),
    );
    expect(badTrackGet.status).toBe(400);

    const badTrackPost = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/horizon", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ trackId: "mars_loop", category: "speed_trap", score: 240 }),
        }),
        env,
      ),
    );
    expect(badTrackPost.status).toBe(400);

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
      makeCtx(new Request("https://example.com/api/horizon?track=tidal_coast"), localEnv),
    );
    expect(localResp.status).toBe(200);
    const localBody = (await localResp.json()) as HorizonLeaderboardResponse;
    expect(localBody.status).toBe("local_only");
    expect(localBody.trackId).toBe("tidal_coast");
  });
});
