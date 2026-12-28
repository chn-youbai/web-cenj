import { describe, expect, it } from "vitest";
import { DEFAULT_VOXEL_WORLD_ID } from "../functions/_lib/db";
import { revisionPage } from "../functions/_lib/revision-page";
import * as sign from "../functions/api/sign";
import * as voxel from "../functions/api/voxel";
import { createTestDatabase } from "./functions-d1";

const worldId = DEFAULT_VOXEL_WORLD_ID;
describe("并发编辑与重置", () => {
  for (const name of ["sign", "voxel"] as const) {
    it(`${name} 同时提交分配不同版本，重置后拒收滞留写入`, async () => {
      const api = name === "sign" ? sign : voxel;
      const { db, sqlite } = createTestDatabase();
      const env = { DB: db, ADMIN_PASSWORD: crypto.randomUUID() };
      const request = (query: string, body?: unknown, admin = false) => {
        const req = new Request(`https://example.com/api/${name}?${query}`, {
          method: body ? "POST" : "GET",
          headers: {
            "Content-Type": "application/json",
            ...(admin ? { "X-Admin-Password": env.ADMIN_PASSWORD } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
        const ctx = { env, request: req } as unknown as Parameters<typeof api.onRequestGet>[0];
        return Promise.resolve(body ? api.onRequestPost(ctx) : api.onRequestGet(ctx));
      };
      const put = (x: number, epoch = 1) =>
        request("action=ops", {
          worldId,
          epoch,
          ops: [
            name === "sign"
              ? {
                  type: "put",
                  stroke: {
                    id: `s_test_${x}`,
                    brush: "marker",
                    color: "ink",
                    size: 5,
                    points: [x, 4, 1],
                    created_at: 1,
                  },
                }
              : { x, y: 2, z: 4, blockId: 2 },
          ],
        });
      try {
        const results = await Promise.all([put(1), put(2)]);
        const acks = await Promise.all(
          results.map((r) => r.json() as Promise<{ revision: number }>),
        );
        expect(acks.map((a) => a.revision).sort()).toEqual([1, 2]);
        const delta = (await (await request(`world=${worldId}&since=1&epoch=1`)).json()) as Record<
          string,
          unknown
        >;
        const field = name === "sign" ? "strokes" : "blocks";
        expect(delta[field]).toHaveLength(1);
        expect(
          (await request(name === "sign" ? "action=clear" : "action=reset", { worldId }, true)).ok,
        ).toBe(true);
        expect((await put(3)).status).toBe(409);
        expect((await put(4, 2)).status).toBe(200);
        const fresh = (await (await request(`world=${worldId}&since=2&epoch=1`)).json()) as Record<
          string,
          unknown
        >;
        expect(fresh).toMatchObject({ epoch: 2, revision: 1, fullSync: true });
        expect(fresh[field]).toHaveLength(1);
      } finally {
        sqlite.close();
      }
    });
  }
  it("分页不切断同一版本的操作，也不越过未读版本", () => {
    const rows = [1, 3, 4, 4].map((rev) => ({ rev }));
    expect(revisionPage(rows, 3, 7)).toEqual({ rows: rows.slice(0, 2), revision: 3 });
    expect(revisionPage(rows.slice(2), 3, 7)).toEqual({ rows: rows.slice(2), revision: 7 });
  });
});
