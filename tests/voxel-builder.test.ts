import { BLOCK, DEFAULT_HOTBAR } from "@/pages/voxel/blocks";
import { BuildHistory, canBuildAt, canPlaceAt, readHotbar } from "@/pages/voxel/builder";
import { HeldBlockView } from "@/pages/voxel/hand";
import { createPlayerState } from "@/pages/voxel/physics";
import { VoxelCloudSync } from "@/pages/voxel/sync";
import { MAX_WORLD_COORD, WORLD_HEIGHT } from "@/pages/voxel/world";
import { Texture, Vector3 } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("方块世界建造与操控", () => {
  const edit = { x: 1, y: 15, z: 3, before: BLOCK.WATER, after: BLOCK.BRICKS };
  it("快捷栏只读取有效的九个可建造方块", () => {
    const bar = [...DEFAULT_HOTBAR].reverse();
    expect(readHotbar(bar)).toEqual(bar);
    for (const value of [null, [], Array(9).fill(BLOCK.BEDROCK), Array(9).fill("1")])
      expect(readHotbar(value)).toEqual(DEFAULT_HOTBAR);
  });
  it("阻止越界和把玩家封进实体方块", () => {
    const player = createPlayerState(0.5, 20, 0.5);
    expect(canBuildAt(0, 21, 0, BLOCK.STONE, player)).toBe(false);
    expect(canBuildAt(0, 21, 0, BLOCK.WATER, player)).toBe(true);
    expect(canBuildAt(0, 19, 0, BLOCK.STONE, player)).toBe(true);
    expect(canPlaceAt(0, 19, 0, BLOCK.STONE, player, BLOCK.WATER)).toBe(true);
    expect(canPlaceAt(0, 19, 0, BLOCK.STONE, player, BLOCK.GRASS)).toBe(false);
    expect(canBuildAt(0, 0, 0, BLOCK.AIR, player)).toBe(false);
    expect(canBuildAt(0, WORLD_HEIGHT, 0, BLOCK.DIRT, player)).toBe(false);
    expect(canBuildAt(-MAX_WORLD_COORD - 1, 20, 0, BLOCK.GLASS, player)).toBe(false);
  });
  it("撤销失败后可重试，撤销放置时恢复原水块", () => {
    const h = new BuildHistory();
    h.record(edit);
    const write = vi.fn(() => true);
    expect(h.apply(false, () => false)).toBe("blocked");
    expect(h.apply(false, write)).toBe("ok");
    expect(write).toHaveBeenCalledWith({ ...edit, before: edit.after, after: edit.before });
    expect(h.apply(true, write)).toBe("ok");
    expect(write).toHaveBeenLastCalledWith(edit);
  });
  it("远端修改只使冲突位置的撤销和重做失效", () => {
    const h = new BuildHistory();
    h.record({ ...edit, x: 7 });
    h.record(edit);
    h.record({ ...edit, before: edit.after, after: BLOCK.AIR });
    h.apply(false, () => true);
    h.invalidate(edit.x, edit.y, edit.z);
    expect(h.apply(true, () => true)).toBe("empty");
    expect(h.apply(false, (op) => op.x === 7)).toBe("ok");
    h.record(edit);
    expect(h.apply(true, () => true)).toBe("empty");
    h.clear();
    expect(h.apply(false, () => true)).toBe("empty");
  });
  it("个人建造历史上限为 64 步", () => {
    const h = new BuildHistory();
    for (let x = 0; x < 65; x++) h.record({ ...edit, x });
    for (let x = 64; x >= 1; x--) expect(h.apply(false, (op) => op.x === x)).toBe("ok");
    expect(h.apply(false, () => true)).toBe("empty");
  });
  it("横竖屏的手持方块中心都投影在右下方", () => {
    const texture = new Texture();
    const hand = new HeldBlockView(texture);
    for (const aspect of [390 / 844, 844 / 390, 16 / 9]) {
      hand.resize(aspect);
      hand.update(1 / 60, 0, false);
      const mesh = hand.scene.getObjectByProperty("isMesh", true);
      const pos = mesh?.getWorldPosition(new Vector3()).project(hand.camera);
      expect(pos?.x).toBeGreaterThan(0.4);
      expect(pos?.x).toBeLessThan(1);
      expect(pos?.y).toBeGreaterThan(-1);
      expect(pos?.y).toBeLessThan(0);
    }
    hand.dispose();
    texture.dispose();
  });
});

describe("公共沙盒轮询", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  it("提交自己的改动后从上一次读取的版本拉取，保留同时发生的他人改动", async () => {
    vi.useFakeTimers();
    const world = {
      id: "test",
      name: "测试",
      seed: 1,
      is_locked: false,
      revision: 1,
      epoch: 1,
      block_count: 0,
      created_at: 0,
      updated_at: 0,
    };
    const other = { x: 4, y: 20, z: 1, blockId: 1, rev: 2 };
    const fetcher = vi.fn(async (url: string) => {
      if (url.includes("action=worlds"))
        return Response.json({ status: "ok", worlds: [world], isAdmin: false });
      if (url.includes("action=ops")) return Response.json({ status: "ok", revision: 3 });
      const poll = url.includes("since=");
      return Response.json({
        status: "ok",
        world,
        revision: poll ? 3 : 1,
        epoch: 1,
        blocks: poll ? [other] : [],
        isAdmin: false,
      });
    });
    vi.stubGlobal("fetch", fetcher);
    const onRemoteDeltas = vi.fn();
    const sync = new VoxelCloudSync({
      onRemoteDeltas,
      onWorldLoaded: vi.fn(),
      onWorldListChange: vi.fn(),
      onStatusChange: vi.fn(),
    });
    try {
      await sync.loadWorld(world.id);
      sync.queueBlockOp({ x: 0, y: 21, z: 1, blockId: 2 });
      await sync.flushNow();
      await vi.advanceTimersByTimeAsync(3500);
      expect(fetcher.mock.calls.map(([url]) => url)).toContain(
        "/api/voxel?world=test&since=1&epoch=1",
      );
      expect(onRemoteDeltas).toHaveBeenCalledWith(world, [other], false);
    } finally {
      sync.destroy();
    }
  });
});
