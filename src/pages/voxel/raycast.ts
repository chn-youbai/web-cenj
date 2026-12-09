/**
 * 3D DDA（Amanatides & Woo）体素射线步进算法
 * 无需遍历任何三角形，O(距离) 瞬时精确定位准星瞄准的方块及命中法线
 */

import { BLOCK, type BlockId } from "./blocks";

export interface VoxelHit {
  x: number;
  y: number;
  z: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  blockId: BlockId;
  distance: number;
}

export type BlockGetter = (x: number, y: number, z: number) => BlockId;

export function raycastVoxel(
  originX: number,
  originY: number,
  originZ: number,
  dirX: number,
  dirY: number,
  dirZ: number,
  maxDistance: number,
  getBlock: BlockGetter,
): VoxelHit | null {
  const len = Math.hypot(dirX, dirY, dirZ);
  if (len < 1e-8) return null;
  const dx = dirX / len;
  const dy = dirY / len;
  const dz = dirZ / len;

  let vx = Math.floor(originX);
  let vy = Math.floor(originY);
  let vz = Math.floor(originZ);

  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;

  const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Number.POSITIVE_INFINITY;
  const tDeltaY = dy !== 0 ? Math.abs(1 / dy) : Number.POSITIVE_INFINITY;
  const tDeltaZ = dz !== 0 ? Math.abs(1 / dz) : Number.POSITIVE_INFINITY;

  let tMaxX =
    dx > 0
      ? (vx + 1 - originX) * tDeltaX
      : dx < 0
        ? (originX - vx) * tDeltaX
        : Number.POSITIVE_INFINITY;
  let tMaxY =
    dy > 0
      ? (vy + 1 - originY) * tDeltaY
      : dy < 0
        ? (originY - vy) * tDeltaY
        : Number.POSITIVE_INFINITY;
  let tMaxZ =
    dz > 0
      ? (vz + 1 - originZ) * tDeltaZ
      : dz < 0
        ? (originZ - vz) * tDeltaZ
        : Number.POSITIVE_INFINITY;

  let normalX = 0;
  let normalY = 0;
  let normalZ = 0;
  let dist = 0;

  const maxSteps = Math.ceil(maxDistance * 3) + 4;
  for (let step = 0; step < maxSteps; step++) {
    const id = getBlock(vx, vy, vz);
    if (id !== BLOCK.AIR && id !== BLOCK.WATER && dist > 0) {
      return {
        x: vx,
        y: vy,
        z: vz,
        normalX,
        normalY,
        normalZ,
        blockId: id,
        distance: dist,
      };
    }

    if (tMaxX < tMaxY && tMaxX < tMaxZ) {
      dist = tMaxX;
      if (dist > maxDistance) break;
      vx += stepX;
      tMaxX += tDeltaX;
      normalX = -stepX;
      normalY = 0;
      normalZ = 0;
    } else if (tMaxY < tMaxZ) {
      dist = tMaxY;
      if (dist > maxDistance) break;
      vy += stepY;
      tMaxY += tDeltaY;
      normalX = 0;
      normalY = -stepY;
      normalZ = 0;
    } else {
      dist = tMaxZ;
      if (dist > maxDistance) break;
      vz += stepZ;
      tMaxZ += tDeltaZ;
      normalX = 0;
      normalY = 0;
      normalZ = -stepZ;
    }
  }

  return null;
}
