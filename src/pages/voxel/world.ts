/**
 * 体素世界分块存储、程序化地形生成（丘陵/湖泊/树木）与云端增量覆盖层
 */

import { BLOCK, type BlockId, isBlockSolid } from "./blocks";
import { fbm2D, hash2D } from "./noise";

export const CHUNK_SIZE = 16;
export const WORLD_HEIGHT = 64;
export const WATER_LEVEL = 18;
export const MAX_WORLD_COORD = 512;

export function chunkKey(cx: number, cz: number): string {
  return `${cx},${cz}`;
}

export function blockKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

export function worldToChunkCoord(v: number): number {
  return Math.floor(v / CHUNK_SIZE);
}

export function worldToLocalCoord(v: number): number {
  const m = v % CHUNK_SIZE;
  return m < 0 ? m + CHUNK_SIZE : m;
}

export function chunkIndex(lx: number, y: number, lz: number): number {
  return (y * CHUNK_SIZE + lz) * CHUNK_SIZE + lx;
}

export interface ChunkColumnData {
  cx: number;
  cz: number;
  blocks: Uint8Array;
  dirty: boolean;
}

export interface TreeSpec {
  x: number;
  y: number;
  z: number;
  trunkHeight: number;
}

export class VoxelWorld {
  seed: number;
  readonly chunks = new Map<string, ChunkColumnData>();
  /** 玩家与云端修改的方块增量覆盖层（key: "x,y,z" -> blockId） */
  readonly deltas = new Map<string, BlockId>();
  readonly dirtyChunks = new Set<string>();

  constructor(seed: number) {
    this.seed = seed;
  }

  reset(newSeed?: number): void {
    if (newSeed !== undefined) {
      this.seed = newSeed;
    }
    this.chunks.clear();
    this.deltas.clear();
    this.dirtyChunks.clear();
  }

  /** 计算 (x, z) 处的程序化地表高度（不含树木与玩家修改） */
  getSurfaceHeight(x: number, z: number): number {
    const continent = fbm2D(this.seed, x * 0.009, z * 0.009, 3);
    const hills = fbm2D(this.seed + 4099, x * 0.028, z * 0.028, 3);
    const detail = fbm2D(this.seed + 9001, x * 0.075, z * 0.075, 2);

    // 让出生点 (0,0) 附近保持温和可建的缓坡草地
    const distFromOrigin = Math.hypot(x, z);
    const spawnFlatten = Math.max(0, 1 - distFromOrigin / 26);

    const rawHeight = 22 + continent * 11 + hills * 6.5 + detail * 1.8;
    const blended = rawHeight * (1 - spawnFlatten * 0.55) + 23 * (spawnFlatten * 0.55);
    return Math.max(6, Math.min(WORLD_HEIGHT - 14, Math.round(blended)));
  }

  /** 判断 (x, z) 是否确定性生成一棵橡树（使用 5×5 局部极大值避免树木重叠） */
  getTreeAt(x: number, z: number): TreeSpec | null {
    // 出生点半径 6 格内留白，防止出生卡在树里
    if (x * x + z * z < 36) return null;

    const score = hash2D(this.seed + 7717, x, z);
    if (score < 0.968) return null;

    // 确认在周围 5×5 范围内是最高点，保证树冠间距舒朗
    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++) {
        if (dx === 0 && dz === 0) continue;
        if (hash2D(this.seed + 7717, x + dx, z + dz) >= score) {
          return null;
        }
      }
    }

    const h = this.getSurfaceHeight(x, z);
    // 仅在高于水面的草地上长树
    if (h <= WATER_LEVEL + 1 || h >= WORLD_HEIGHT - 12) return null;

    const trunkHeight = 4 + Math.floor(hash2D(this.seed + 8821, x, z) * 3); // 4..6
    return { x, y: h + 1, z, trunkHeight };
  }

  /** 获取或生成指定区块 */
  ensureChunk(cx: number, cz: number): ChunkColumnData {
    const key = chunkKey(cx, cz);
    const existing = this.chunks.get(key);
    if (existing) return existing;

    const blocks = new Uint8Array(CHUNK_SIZE * WORLD_HEIGHT * CHUNK_SIZE);
    const baseX = cx * CHUNK_SIZE;
    const baseZ = cz * CHUNK_SIZE;

    // 1. 生成基础地形（基岩 / 石头 / 泥土 / 沙 / 草地 / 湖泊）
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      const wz = baseZ + lz;
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const wx = baseX + lx;
        const surfaceY = this.getSurfaceHeight(wx, wz);

        for (let y = 0; y < WORLD_HEIGHT; y++) {
          let id: BlockId = BLOCK.AIR;
          if (y === 0) {
            id = BLOCK.BEDROCK;
          } else if (y < surfaceY - 3) {
            id = BLOCK.STONE;
          } else if (y < surfaceY) {
            id = surfaceY <= WATER_LEVEL + 1 ? BLOCK.SAND : BLOCK.DIRT;
          } else if (y === surfaceY) {
            if (surfaceY <= WATER_LEVEL + 1) {
              id = BLOCK.SAND;
            } else if (surfaceY >= 34) {
              id = BLOCK.SNOW;
            } else {
              id = BLOCK.GRASS;
            }
          } else if (y <= WATER_LEVEL) {
            id = BLOCK.WATER;
          }
          blocks[chunkIndex(lx, y, lz)] = id;
        }
      }
    }

    // 2. 跨区块无缝生成树木（扫描外扩 ±2 格确保边缘树冠不被切断）
    for (let wz = baseZ - 2; wz < baseZ + CHUNK_SIZE + 2; wz++) {
      for (let wx = baseX - 2; wx < baseX + CHUNK_SIZE + 2; wx++) {
        const tree = this.getTreeAt(wx, wz);
        if (!tree) continue;

        const topY = tree.y + tree.trunkHeight;
        // 树冠（3 层圆润像素树冠）
        for (let dy = -2; dy <= 1; dy++) {
          const ly = topY + dy;
          if (ly <= 1 || ly >= WORLD_HEIGHT - 1) continue;
          const radius = dy === 1 ? 1 : dy === 0 ? 2 : 2;
          for (let dz = -radius; dz <= radius; dz++) {
            for (let dx = -radius; dx <= radius; dx++) {
              // 切掉四角使树冠更自然
              if (
                radius === 2 &&
                Math.abs(dx) === 2 &&
                Math.abs(dz) === 2 &&
                (dy === 0 || (dx + dz) % 2 === 0)
              ) {
                continue;
              }
              if (dy === 1 && Math.abs(dx) === 1 && Math.abs(dz) === 1) continue;
              const tx = tree.x + dx;
              const tz = tree.z + dz;
              if (
                tx < baseX ||
                tx >= baseX + CHUNK_SIZE ||
                tz < baseZ ||
                tz >= baseZ + CHUNK_SIZE
              ) {
                continue;
              }
              const idx = chunkIndex(tx - baseX, ly, tz - baseZ);
              if (blocks[idx] === BLOCK.AIR) {
                blocks[idx] = BLOCK.OAK_LEAVES;
              }
            }
          }
        }

        // 树干
        if (
          tree.x >= baseX &&
          tree.x < baseX + CHUNK_SIZE &&
          tree.z >= baseZ &&
          tree.z < baseZ + CHUNK_SIZE
        ) {
          const lx = tree.x - baseX;
          const lz = tree.z - baseZ;
          for (let i = 0; i < tree.trunkHeight; i++) {
            const ty = tree.y + i;
            if (ty > 0 && ty < WORLD_HEIGHT) {
              blocks[chunkIndex(lx, ty, lz)] = BLOCK.OAK_LOG;
            }
          }
        }
      }
    }

    // 3. 叠加当前区块的增量方块修改（Deltas）
    for (const [k, deltaBlockId] of this.deltas) {
      const parts = k.split(",");
      const dx = Number(parts[0]);
      const dy = Number(parts[1]);
      const dz = Number(parts[2]);
      if (
        dx >= baseX &&
        dx < baseX + CHUNK_SIZE &&
        dz >= baseZ &&
        dz < baseZ + CHUNK_SIZE &&
        dy >= 0 &&
        dy < WORLD_HEIGHT
      ) {
        blocks[chunkIndex(dx - baseX, dy, dz - baseZ)] = deltaBlockId;
      }
    }

    const chunk: ChunkColumnData = { cx, cz, blocks, dirty: true };
    this.chunks.set(key, chunk);
    this.dirtyChunks.add(key);
    return chunk;
  }

  /** 读取任意世界坐标的方块 ID */
  getBlock(x: number, y: number, z: number): BlockId {
    if (y < 0) return BLOCK.BEDROCK;
    if (y >= WORLD_HEIGHT) return BLOCK.AIR;
    const cx = worldToChunkCoord(x);
    const cz = worldToChunkCoord(z);
    const chunk = this.chunks.get(chunkKey(cx, cz));
    if (chunk) {
      return (chunk.blocks[chunkIndex(worldToLocalCoord(x), y, worldToLocalCoord(z))] ??
        BLOCK.AIR) as BlockId;
    }
    const delta = this.deltas.get(blockKey(x, y, z));
    if (delta !== undefined) return delta;
    // 未加载区块回退到高度估算（仅用于边缘裁剪）
    if (y === 0) return BLOCK.BEDROCK;
    const h = this.getSurfaceHeight(x, z);
    if (y <= h) return y === h ? BLOCK.GRASS : BLOCK.DIRT;
    if (y <= WATER_LEVEL) return BLOCK.WATER;
    return BLOCK.AIR;
  }

  /** 修改方块并标记所在区块与相邻边缘区块重绘 */
  setBlock(x: number, y: number, z: number, blockId: BlockId, recordDelta = true): boolean {
    if (y <= 0 || y >= WORLD_HEIGHT) return false;
    if (Math.abs(x) > MAX_WORLD_COORD || Math.abs(z) > MAX_WORLD_COORD) return false;

    const cx = worldToChunkCoord(x);
    const cz = worldToChunkCoord(z);
    const lx = worldToLocalCoord(x);
    const lz = worldToLocalCoord(z);

    if (recordDelta) {
      this.deltas.set(blockKey(x, y, z), blockId);
    }

    const key = chunkKey(cx, cz);
    const chunk = this.chunks.get(key);
    if (chunk) {
      chunk.blocks[chunkIndex(lx, y, lz)] = blockId;
      chunk.dirty = true;
      this.dirtyChunks.add(key);
    }

    // 如果改动在区块边界，同时通知相邻区块重新计算剔除面和 AO
    if (lx === 0) this.markChunkDirty(cx - 1, cz);
    if (lx === CHUNK_SIZE - 1) this.markChunkDirty(cx + 1, cz);
    if (lz === 0) this.markChunkDirty(cx, cz - 1);
    if (lz === CHUNK_SIZE - 1) this.markChunkDirty(cx, cz + 1);

    return true;
  }

  markChunkDirty(cx: number, cz: number): void {
    const key = chunkKey(cx, cz);
    const chunk = this.chunks.get(key);
    if (chunk) {
      chunk.dirty = true;
      this.dirtyChunks.add(key);
    }
  }

  /** 卸载远离视距的区块，释放内存 */
  pruneChunks(centerCx: number, centerCz: number, maxRadius: number): string[] {
    const removed: string[] = [];
    for (const [key, chunk] of this.chunks) {
      if (Math.abs(chunk.cx - centerCx) > maxRadius || Math.abs(chunk.cz - centerCz) > maxRadius) {
        this.chunks.delete(key);
        this.dirtyChunks.delete(key);
        removed.push(key);
      }
    }
    return removed;
  }

  /** 为玩家在 (0, 0) 附近寻找安全的陆地出生坐标 */
  findSafeSpawn(targetX = 0, targetZ = 0): { x: number; y: number; z: number } {
    this.ensureChunk(worldToChunkCoord(targetX), worldToChunkCoord(targetZ));
    for (let r = 0; r <= 12; r++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (r > 0 && Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
          const x = targetX + dx;
          const z = targetZ + dz;
          this.ensureChunk(worldToChunkCoord(x), worldToChunkCoord(z));
          for (let y = WORLD_HEIGHT - 4; y >= WATER_LEVEL + 1; y--) {
            const below = this.getBlock(x, y - 1, z);
            const feet = this.getBlock(x, y, z);
            const head = this.getBlock(x, y + 1, z);
            if (isBlockSolid(below) && !isBlockSolid(feet) && !isBlockSolid(head)) {
              return { x: x + 0.5, y: y + 0.05, z: z + 0.5 };
            }
          }
        }
      }
    }
    return { x: targetX + 0.5, y: WATER_LEVEL + 12, z: targetZ + 0.5 };
  }
}
