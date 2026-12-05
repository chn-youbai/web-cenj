import { describe, expect, it } from "vitest";
import type { Env } from "../functions/_lib/env";
import { onRequestGet, onRequestPost } from "../functions/api/takeout";

function createMockTakeoutEnv(initialKvValue?: string) {
  let d1Row: { id: string; revision: number; updated_at: string; payload: string } | null = null;
  const kvStore = new Map<string, string>();
  if (initialKvValue !== undefined) {
    kvStore.set("takeout_backup_data", initialKvValue);
  }

  const db = {
    prepare(sql: string) {
      const s = sql.trim();
      let args: unknown[] = [];
      const stmt = {
        bind(...params: unknown[]) {
          args = params;
          return stmt;
        },
        async first() {
          if (s.startsWith("SELECT id, revision, updated_at, payload FROM takeout_ledger")) {
            return d1Row;
          }
          if (s.startsWith("SELECT revision FROM takeout_ledger")) {
            return d1Row ? { revision: d1Row.revision } : null;
          }
          return null;
        },
        async run() {
          if (s.startsWith("INSERT OR REPLACE INTO takeout_ledger")) {
            d1Row = {
              id: String(args[0]),
              revision: Number(args[1]),
              updated_at: String(args[2]),
              payload: String(args[3]),
            };
          }
          return { success: true, meta: {} };
        },
      };
      return stmt as unknown as D1PreparedStatement;
    },
  } as unknown as D1Database;

  const kv = {
    async get(key: string) {
      return kvStore.get(key) ?? null;
    },
    async put(key: string, val: string) {
      kvStore.set(key, val);
    },
  } as unknown as KVNamespace;

  const env: Env = { DB: db, TAKEOUT_KV: kv };
  return { env, kvStore };
}

function makeCtx(request: Request, env: Env) {
  return {
    request,
    env,
    waitUntil: () => {},
  } as unknown as Parameters<typeof onRequestGet>[0];
}

describe("Cloudflare Pages Function: /api/takeout (D1 + KV migration & revision)", () => {
  it("auto-migrates legacy KV snapshot into D1 on first GET", async () => {
    const legacy = JSON.stringify({
      updateTime: "2026-12-04T08:48:56.461Z",
      people: [{ id: "p-1", name: "自己" }],
      orders: [
        {
          id: "ord-1",
          date: "2026-10-14",
          personId: "p-1",
          personName: "自己",
          dishName: "麦当劳1+1",
          price: 14,
        },
      ],
    });
    const { env } = createMockTakeoutEnv(legacy);

    const resp = await onRequestGet(makeCtx(new Request("https://example.com/api/takeout"), env));
    expect(resp.status).toBe(200);
    const json = (await resp.json()) as { revision?: number; orders?: unknown[] };
    expect(json.revision).toBe(1);
    expect(json.orders).toHaveLength(1);
  });

  it("increments revision monotonically on POST even when order count shrinks (deletes/settlements)", async () => {
    const { env, kvStore } = createMockTakeoutEnv();

    const post1 = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/takeout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ schemaVersion: 2, batches: [{ id: "b1" }, { id: "b2" }] }),
        }),
        env,
      ),
    );
    expect(post1.status).toBe(200);
    const res1 = (await post1.json()) as { revision: number };
    expect(res1.revision).toBe(1);

    // Delete a batch (count shrinks from 2 to 1)
    const post2 = await onRequestPost(
      makeCtx(
        new Request("https://example.com/api/takeout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ schemaVersion: 2, batches: [{ id: "b1" }] }),
        }),
        env,
      ),
    );
    const res2 = (await post2.json()) as { revision: number };
    expect(res2.revision).toBe(2);

    const getResp = await onRequestGet(
      makeCtx(new Request("https://example.com/api/takeout"), env),
    );
    const latest = (await getResp.json()) as { revision: number; batches: { id: string }[] };
    expect(latest.revision).toBe(2);
    expect(latest.batches).toHaveLength(1);
    expect(kvStore.get("takeout_backup_data")).toContain('"revision":2');
  });
});
