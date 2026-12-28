import type { SignOp } from "@shared/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignCloudSync } from "../src/pages/sign/sync";
import { VoxelCloudSync } from "../src/pages/voxel/sync";

function snapshot(revision: number, epoch = 1) {
  return {
    status: "ok",
    board: { revision, epoch },
    epoch,
    revision,
    isAdmin: false,
    strokes: revision ? [{ id: "s_other" }] : [],
    deletedIds: [],
  };
}
describe("客户端增量同步", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  function board() {
    const onFullLoad = vi.fn();
    const onRemoteDelta = vi.fn();
    const sync = new SignCloudSync({ onStatusChange: vi.fn(), onFullLoad, onRemoteDelta });
    return { sync, onFullLoad, onRemoteDelta };
  }
  it("展板从已读版本拉取他人的笔迹，远端清空后替换本地画布", async () => {
    const { sync, onFullLoad, onRemoteDelta } = board();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json(snapshot(1)))
      .mockResolvedValueOnce(Response.json({ status: "ok", revision: 3, epoch: 1, activeCount: 1 }))
      .mockResolvedValueOnce(Response.json({ ...snapshot(3), deletedIds: ["s_mine"] }))
      .mockResolvedValueOnce(Response.json(snapshot(0, 2)));
    vi.stubGlobal("fetch", fetcher);
    try {
      await sync.loadBoard();
      sync.queueOp({ type: "delete", id: "s_mine" });
      await sync.flushNow();
      expect(sync.getBoard()?.revision).toBe(3);
      await vi.advanceTimersByTimeAsync(3500);
      expect(fetcher.mock.calls[2]?.[0]).toBe("/api/sign?since=1&epoch=1");
      expect(onRemoteDelta).toHaveBeenCalledWith(
        { revision: 3, epoch: 1 },
        [{ id: "s_other" }],
        ["s_mine"],
        false,
      );
      await vi.advanceTimersByTimeAsync(3500);
      expect(onFullLoad).toHaveBeenLastCalledWith({ revision: 0, epoch: 2 }, [], false);
    } finally {
      sync.destroy();
    }
  });
  it("新编辑后丢弃旧轮询响应，切后台只移出正在发送的一批", async () => {
    const { sync, onRemoteDelta } = board();
    let resolve!: (r: Response) => void;
    const delayed = new Promise<Response>((r) => {
      resolve = r;
    });
    const batches: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.includes("since")) return delayed;
        if (url.includes("ops")) {
          const payload = JSON.parse(String(init.body));
          batches.push(payload.ops.length);
          return Response.json({ status: "ok", revision: 2, epoch: 1, activeCount: 0 });
        }
        return Response.json(snapshot(1));
      }),
    );
    try {
      await sync.loadBoard();
      await vi.advanceTimersByTimeAsync(3500);
      for (let i = 0; i < 51; i++) sync.queueOp({ type: "delete", id: `s_mine_${i}` });
      window.dispatchEvent(new Event("pagehide"));
      resolve(Response.json(snapshot(1)));
      await vi.advanceTimersByTimeAsync(1400);
      expect(onRemoteDelta).not.toHaveBeenCalled();
      expect(batches).toEqual([50, 1]);
    } finally {
      sync.destroy();
    }
  });
  it("短暂断网后重试保留最新编辑，并从原版本补读", async () => {
    const { sync, onRemoteDelta } = board();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json(snapshot(1)))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(Response.json({ status: "ok", epoch: 1, revision: 3, activeCount: 2 }))
      .mockResolvedValueOnce(Response.json(snapshot(3)));
    vi.stubGlobal("fetch", fetcher);
    try {
      await sync.loadBoard();
      sync.queueOp({ type: "delete", id: "s_mine" });
      await sync.flushNow();
      const restore: SignOp = {
        type: "put",
        stroke: {
          id: "s_mine",
          brush: "marker",
          color: "ink",
          size: 3,
          points: [3, 5, 1],
          created_at: 1,
        },
      };
      sync.queueOp(restore);
      await vi.advanceTimersByTimeAsync(3500);
      expect(JSON.parse(fetcher.mock.calls[2]?.[1].body)).toEqual({ epoch: 1, ops: [restore] });
      expect(fetcher.mock.calls[3]?.[0]).toBe("/api/sign?since=1&epoch=1");
      expect(onRemoteDelta).toHaveBeenCalledTimes(1);
    } finally {
      sync.destroy();
    }
  });
  it("旧世界迟到的加载回复不会覆盖新世界", async () => {
    let release!: () => void;
    let started!: () => void;
    const fetching = new Promise<void>((r) => {
      started = r;
    });
    const slow = new Promise<void>((r) => {
      release = r;
    });
    vi.stubGlobal("fetch", async (url: string) => {
      const id = url.split("world=")[1];
      if (id === "slow") {
        started();
        await slow;
      }
      return Response.json({
        status: "ok",
        world: { id },
        worlds: [],
        revision: 0,
        epoch: 1,
        blocks: [],
      });
    });
    const onWorldLoaded = vi.fn();
    const sync = new VoxelCloudSync({
      onWorldLoaded,
      onStatusChange: vi.fn(),
      onRemoteDeltas: vi.fn(),
      onWorldListChange: vi.fn(),
    });
    try {
      const first = sync.loadWorld("slow");
      await fetching;
      await sync.loadWorld("new");
      release();
      await first;
      expect(sync.getWorld()?.id).toBe("new");
      expect(onWorldLoaded).toHaveBeenCalledTimes(1);
    } finally {
      sync.destroy();
    }
  });
});
