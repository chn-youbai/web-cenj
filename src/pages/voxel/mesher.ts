/**
 * 高性能区块网格构建器（Face Culling 邻面剔除 + Per-Vertex AO 角落光影 + 三渲染通道）
 */

import * as THREE from "three";
import { getTileUV } from "./atlas";
import { BLOCK, type RenderPass, getBlockDef, isBlockOccluding } from "./blocks";
import { CHUNK_SIZE, type VoxelWorld, WORLD_HEIGHT, chunkIndex } from "./world";

interface MeshBuffers {
  positions: number[];
  normals: number[];
  uvs: number[];
  colors: number[];
  indices: number[];
}

function createBuffers(): MeshBuffers {
  return { positions: [], normals: [], uvs: [], colors: [], indices: [] };
}

function buildGeometry(buf: MeshBuffers): THREE.BufferGeometry | null {
  if (buf.indices.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(buf.positions, 3));
  geom.setAttribute("normal", new THREE.Float32BufferAttribute(buf.normals, 3));
  geom.setAttribute("uv", new THREE.Float32BufferAttribute(buf.uvs, 2));
  geom.setAttribute("color", new THREE.Float32BufferAttribute(buf.colors, 3));
  geom.setIndex(buf.indices);
  geom.computeBoundingSphere();
  return geom;
}

interface FaceDef {
  dir: readonly [number, number, number];
  /** 逆时针（从方块外侧看）的 4 个角点坐标 [x, y, z] */
  corners: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  faceSlot: "top" | "side" | "bottom";
  /** 方向基础明暗（模拟太阳与天空漫反射立体感） */
  dirShade: number;
  /** 法线所在轴索引：0=X, 1=Y, 2=Z */
  normalAxis: 0 | 1 | 2;
}

const FACES: readonly FaceDef[] = [
  {
    // +Y 顶面
    dir: [0, 1, 0],
    corners: [
      [0, 1, 1],
      [1, 1, 1],
      [1, 1, 0],
      [0, 1, 0],
    ],
    faceSlot: "top",
    dirShade: 1.0,
    normalAxis: 1,
  },
  {
    // -Y 底面
    dir: [0, -1, 0],
    corners: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 0, 1],
      [0, 0, 1],
    ],
    faceSlot: "bottom",
    dirShade: 0.62,
    normalAxis: 1,
  },
  {
    // +Z 正面
    dir: [0, 0, 1],
    corners: [
      [0, 0, 1],
      [1, 0, 1],
      [1, 1, 1],
      [0, 1, 1],
    ],
    faceSlot: "side",
    dirShade: 0.86,
    normalAxis: 2,
  },
  {
    // -Z 背面
    dir: [0, 0, -1],
    corners: [
      [1, 0, 0],
      [0, 0, 0],
      [0, 1, 0],
      [1, 1, 0],
    ],
    faceSlot: "side",
    dirShade: 0.78,
    normalAxis: 2,
  },
  {
    // +X 右面
    dir: [1, 0, 0],
    corners: [
      [1, 0, 1],
      [1, 0, 0],
      [1, 1, 0],
      [1, 1, 1],
    ],
    faceSlot: "side",
    dirShade: 0.9,
    normalAxis: 0,
  },
  {
    // -X 左面
    dir: [-1, 0, 0],
    corners: [
      [0, 0, 0],
      [0, 0, 1],
      [0, 1, 1],
      [0, 1, 0],
    ],
    faceSlot: "side",
    dirShade: 0.74,
    normalAxis: 0,
  },
];

const AO_CURVE: readonly [number, number, number, number] = [0.54, 0.72, 0.86, 1.0];

function computeVertexAO(
  world: VoxelWorld,
  wx: number,
  wy: number,
  wz: number,
  face: FaceDef,
  corner: readonly [number, number, number],
): number {
  const nx = face.dir[0];
  const ny = face.dir[1];
  const nz = face.dir[2];

  const baseX = wx + nx;
  const baseY = wy + ny;
  const baseZ = wz + nz;

  const sx = corner[0] === 1 ? 1 : -1;
  const sy = corner[1] === 1 ? 1 : -1;
  const sz = corner[2] === 1 ? 1 : -1;

  let side1 = 0;
  let side2 = 0;
  let diag = 0;

  if (face.normalAxis === 1) {
    side1 = isBlockOccluding(world.getBlock(baseX + sx, baseY, baseZ)) ? 1 : 0;
    side2 = isBlockOccluding(world.getBlock(baseX, baseY, baseZ + sz)) ? 1 : 0;
    diag = isBlockOccluding(world.getBlock(baseX + sx, baseY, baseZ + sz)) ? 1 : 0;
  } else if (face.normalAxis === 0) {
    side1 = isBlockOccluding(world.getBlock(baseX, baseY + sy, baseZ)) ? 1 : 0;
    side2 = isBlockOccluding(world.getBlock(baseX, baseY, baseZ + sz)) ? 1 : 0;
    diag = isBlockOccluding(world.getBlock(baseX, baseY + sy, baseZ + sz)) ? 1 : 0;
  } else {
    side1 = isBlockOccluding(world.getBlock(baseX + sx, baseY, baseZ)) ? 1 : 0;
    side2 = isBlockOccluding(world.getBlock(baseX, baseY + sy, baseZ)) ? 1 : 0;
    diag = isBlockOccluding(world.getBlock(baseX + sx, baseY + sy, baseZ)) ? 1 : 0;
  }

  const aoLevel = side1 && side2 ? 0 : 3 - (side1 + side2 + diag);
  return AO_CURVE[aoLevel as 0 | 1 | 2 | 3];
}

function shouldRenderFace(blockId: number, blockPass: RenderPass, neighborId: number): boolean {
  if (neighborId === BLOCK.AIR) return true;
  if (blockPass === "opaque") {
    return !isBlockOccluding(neighborId);
  }
  if (blockPass === "cutout") {
    // 树叶之间适度保留外表面层次，紧挨不透明块则剔除
    return !isBlockOccluding(neighborId);
  }
  // transparent（玻璃 / 水）：紧挨同类方块时无缝合并，不画内壁；紧挨不透明块时剔除
  if (neighborId === blockId) return false;
  if (isBlockOccluding(neighborId)) return false;
  return true;
}

export interface ChunkMeshResult {
  opaque: THREE.BufferGeometry | null;
  cutout: THREE.BufferGeometry | null;
  transparent: THREE.BufferGeometry | null;
}

export function buildChunkGeometry(world: VoxelWorld, cx: number, cz: number): ChunkMeshResult {
  const chunk = world.ensureChunk(cx, cz);
  const opaqueBuf = createBuffers();
  const cutoutBuf = createBuffers();
  const transparentBuf = createBuffers();

  const baseX = cx * CHUNK_SIZE;
  const baseZ = cz * CHUNK_SIZE;

  for (let y = 0; y < WORLD_HEIGHT; y++) {
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      const wz = baseZ + lz;
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const blockId = chunk.blocks[chunkIndex(lx, y, lz)] ?? BLOCK.AIR;
        if (blockId === BLOCK.AIR) continue;

        const def = getBlockDef(blockId);
        if (def.renderPass === "none") continue;

        const wx = baseX + lx;
        const target =
          def.renderPass === "opaque"
            ? opaqueBuf
            : def.renderPass === "cutout"
              ? cutoutBuf
              : transparentBuf;

        const isWater = blockId === BLOCK.WATER;
        const waterLowered = isWater && world.getBlock(wx, y + 1, wz) !== BLOCK.WATER;

        for (const face of FACES) {
          const nx = wx + face.dir[0];
          const ny = y + face.dir[1];
          const nz = wz + face.dir[2];

          // 跳过世界最底部 -Y 面
          if (ny < 0) continue;

          const neighborId = world.getBlock(nx, ny, nz);
          if (!shouldRenderFace(blockId, def.renderPass, neighborId)) {
            continue;
          }

          const tileKey = def.tiles[face.faceSlot];
          const uv = getTileUV(tileKey);
          const vStart = target.positions.length / 3;

          const aoVals: [number, number, number, number] = [1, 1, 1, 1];
          const baseDirShade = def.emissive ? 1.05 : face.dirShade;

          for (let ci = 0; ci < 4; ci++) {
            const c = face.corners[ci]!;
            let cy = y + c[1];
            if (waterLowered && c[1] === 1) {
              cy -= 0.12;
            }
            target.positions.push(wx + c[0], cy, wz + c[2]);
            target.normals.push(face.dir[0], face.dir[1], face.dir[2]);

            const ao =
              def.renderPass === "opaque" && !def.emissive
                ? computeVertexAO(world, wx, y, wz, face, c)
                : 1.0;
            aoVals[ci] = ao;

            const shadeVal = Math.min(1.08, baseDirShade * ao);
            // 暖光灯叠加微微暖金色调
            if (def.emissive) {
              target.colors.push(1.06, 1.02, 0.92);
            } else {
              target.colors.push(shadeVal, shadeVal, shadeVal);
            }
          }

          target.uvs.push(uv.u0, uv.v0, uv.u1, uv.v0, uv.u1, uv.v1, uv.u0, uv.v1);

          // 按 AO 对角线各向异性翻转三角形剖分，消除平滑插值锯齿
          if (aoVals[0] + aoVals[2] > aoVals[1] + aoVals[3]) {
            target.indices.push(vStart, vStart + 1, vStart + 2, vStart, vStart + 2, vStart + 3);
          } else {
            target.indices.push(vStart + 1, vStart + 2, vStart + 3, vStart + 1, vStart + 3, vStart);
          }
        }
      }
    }
  }

  chunk.dirty = false;
  return {
    opaque: buildGeometry(opaqueBuf),
    cutout: buildGeometry(cutoutBuf),
    transparent: buildGeometry(transparentBuf),
  };
}
