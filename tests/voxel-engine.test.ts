import { BLOCK } from "@/pages/voxel/blocks";
import { buildChunkGeometry } from "@/pages/voxel/mesher";
import { fbm2D } from "@/pages/voxel/noise";
import { blockOverlapsPlayer, createPlayerState, stepPlayerPhysics } from "@/pages/voxel/physics";
import { raycastVoxel } from "@/pages/voxel/raycast";
import { CHUNK_SIZE, VoxelWorld, chunkKey } from "@/pages/voxel/world";
import { describe, expect, it } from "vitest";

describe("Voxel Sandbox Engine (terrain, meshing, DDA raycast, AABB physics)", () => {
  it("generates deterministic terrain with bedrock floor and safe spawn", () => {
    const w1 = new VoxelWorld(20260412);
    const w2 = new VoxelWorld(20260412);

    expect(fbm2D(20260412, 1.25, -2.5)).toBe(fbm2D(20260412, 1.25, -2.5));
    expect(w1.getSurfaceHeight(10, -8)).toBe(w2.getSurfaceHeight(10, -8));

    w1.ensureChunk(0, 0);
    expect(w1.getBlock(3, 0, 5)).toBe(BLOCK.BEDROCK);

    const spawn = w1.findSafeSpawn(0, 0);
    expect(spawn.y).toBeGreaterThan(18);
    expect(w1.getBlock(Math.floor(spawn.x), Math.floor(spawn.y), Math.floor(spawn.z))).toBe(
      BLOCK.AIR,
    );
  });

  it("marks adjacent chunk dirty when editing blocks on chunk borders", () => {
    const world = new VoxelWorld(42);
    world.ensureChunk(0, 0);
    world.ensureChunk(-1, 0);
    world.dirtyChunks.clear();

    // x = 0 位于 chunk (0,0) 的西边缘 (lx = 0)，应同步标记 (-1, 0) 脏
    world.setBlock(0, 30, 5, BLOCK.BRICKS);
    expect(world.dirtyChunks.has(chunkKey(0, 0))).toBe(true);
    expect(world.dirtyChunks.has(chunkKey(-1, 0))).toBe(true);
    // y = 0 基岩不可被修改
    expect(world.setBlock(0, 0, 5, BLOCK.AIR)).toBe(false);
  });

  it("culls hidden interior faces when two solid blocks touch", () => {
    const world = new VoxelWorld(99);
    const chunk = world.ensureChunk(0, 0);
    chunk.blocks.fill(BLOCK.AIR);

    // 单块方块应有 6 个面 = 6 * 6 = 36 个三角形顶点索引
    world.setBlock(4, 20, 4, BLOCK.STONE);
    const singleMesh = buildChunkGeometry(world, 0, 0);
    expect(singleMesh.opaque?.getIndex()?.count).toBe(36);

    // 紧挨着放第 2 块，共享的 2 个面应被剔除 -> 10 个可见面 = 60 个索引
    world.setBlock(5, 20, 4, BLOCK.STONE);
    const pairMesh = buildChunkGeometry(world, 0, 0);
    expect(pairMesh.opaque?.getIndex()?.count).toBe(60);

    // 两块相邻玻璃也应消除内部公共面
    world.setBlock(8, 20, 8, BLOCK.GLASS);
    world.setBlock(9, 20, 8, BLOCK.GLASS);
    const glassMesh = buildChunkGeometry(world, 0, 0);
    expect(glassMesh.transparent?.getIndex()?.count).toBe(60);
  });

  it("picks exact voxel coordinates and hit normal via 3D DDA while ignoring water", () => {
    const map = new Map<string, number>();
    map.set("0,10,-2", BLOCK.WATER);
    map.set("0,10,-4", BLOCK.TERRACOTTA);
    const getter = (x: number, y: number, z: number) =>
      (map.get(`${x},${y},${z}`) ?? BLOCK.AIR) as (typeof BLOCK)[keyof typeof BLOCK];

    const hit = raycastVoxel(0.5, 10.5, 0.5, 0, 0, -1, 6.5, getter);
    expect(hit).not.toBeNull();
    expect(hit?.x).toBe(0);
    expect(hit?.y).toBe(10);
    expect(hit?.z).toBe(-4);
    expect(hit?.normalX).toBe(0);
    expect(hit?.normalY).toBe(0);
    expect(hit?.normalZ).toBe(1);
    expect(hit?.blockId).toBe(BLOCK.TERRACOTTA);
  });

  it("resolves AABB gravity, ground landing, creative flight, and self-overlap guard", () => {
    const floorGetter = (_x: number, y: number, _z: number) => (y <= 10 ? BLOCK.GRASS : BLOCK.AIR);

    const player = createPlayerState(0.5, 12, 0.5);
    for (let i = 0; i < 40; i++) {
      stepPlayerPhysics(
        player,
        { forward: 0, strafe: 0, jump: false, descend: false, sprint: false },
        0.025,
        floorGetter,
      );
    }
    expect(player.onGround).toBe(true);
    expect(player.y).toBeCloseTo(11, 2);

    // 防止在玩家身体所在格放置实体方块
    expect(blockOverlapsPlayer(0, 11, 0, player)).toBe(true);
    expect(blockOverlapsPlayer(0, 12, 0, player)).toBe(true);
    expect(blockOverlapsPlayer(2, 11, 0, player)).toBe(false);

    // 开启飞行后应上升而不受重力下坠
    player.flying = true;
    const startY = player.y;
    for (let i = 0; i < 10; i++) {
      stepPlayerPhysics(
        player,
        { forward: 0, strafe: 0, jump: true, descend: false, sprint: false },
        0.03,
        floorGetter,
      );
    }
    expect(player.y).toBeGreaterThan(startY + 0.5);
    expect(CHUNK_SIZE).toBe(16);
  });
});
