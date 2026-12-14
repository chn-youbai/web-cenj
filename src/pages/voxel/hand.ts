/**
 * 第一人称右下角手持方块（经典 Minecraft 视角手持块 + 走路晃动 + 切块下沉 + 敲/放挥手动画）
 */

import * as THREE from "three";
import { getTileUV } from "./atlas";
import { BLOCK, type BlockId, getBlockDef } from "./blocks";

interface HandFaceSpec {
  dir: readonly [number, number, number];
  corners: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  slot: "top" | "side" | "bottom";
  shade: number;
}

const HAND_FACES: readonly HandFaceSpec[] = [
  {
    dir: [0, 1, 0],
    corners: [
      [-0.5, 0.5, 0.5],
      [0.5, 0.5, 0.5],
      [0.5, 0.5, -0.5],
      [-0.5, 0.5, -0.5],
    ],
    slot: "top",
    shade: 1.0,
  },
  {
    dir: [0, -1, 0],
    corners: [
      [-0.5, -0.5, -0.5],
      [0.5, -0.5, -0.5],
      [0.5, -0.5, 0.5],
      [-0.5, -0.5, 0.5],
    ],
    slot: "bottom",
    shade: 0.62,
  },
  {
    dir: [0, 0, 1],
    corners: [
      [-0.5, -0.5, 0.5],
      [0.5, -0.5, 0.5],
      [0.5, 0.5, 0.5],
      [-0.5, 0.5, 0.5],
    ],
    slot: "side",
    shade: 0.88,
  },
  {
    dir: [0, 0, -1],
    corners: [
      [0.5, -0.5, -0.5],
      [-0.5, -0.5, -0.5],
      [-0.5, 0.5, -0.5],
      [0.5, 0.5, -0.5],
    ],
    slot: "side",
    shade: 0.78,
  },
  {
    dir: [1, 0, 0],
    corners: [
      [0.5, -0.5, 0.5],
      [0.5, -0.5, -0.5],
      [0.5, 0.5, -0.5],
      [0.5, 0.5, 0.5],
    ],
    slot: "side",
    shade: 0.92,
  },
  {
    dir: [-1, 0, 0],
    corners: [
      [-0.5, -0.5, -0.5],
      [-0.5, -0.5, 0.5],
      [-0.5, 0.5, 0.5],
      [-0.5, 0.5, -0.5],
    ],
    slot: "side",
    shade: 0.74,
  },
];

function createSingleBlockGeometry(blockId: BlockId): THREE.BufferGeometry {
  const def = getBlockDef(blockId);
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  for (const f of HAND_FACES) {
    const vStart = positions.length / 3;
    const uv = getTileUV(def.tiles[f.slot]);
    for (const c of f.corners) {
      positions.push(c[0], c[1], c[2]);
      normals.push(f.dir[0], f.dir[1], f.dir[2]);
      const s = def.emissive ? 1.05 : f.shade;
      colors.push(s, s, s);
    }
    uvs.push(uv.u0, uv.v0, uv.u1, uv.v0, uv.u1, uv.v1, uv.u0, uv.v1);
    indices.push(vStart, vStart + 1, vStart + 2, vStart, vStart + 2, vStart + 3);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geom.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geom.setIndex(indices);
  return geom;
}

export class HeldBlockView {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;

  private readonly pivot: THREE.Group;
  private readonly material: THREE.MeshLambertMaterial;
  private mesh: THREE.Mesh | null = null;
  private currentBlockId: BlockId = BLOCK.GRASS;

  private bobPhase = 0;
  private bobStrength = 0;
  private swingProgress = 1; // 1 = idle, 0..1 = swinging
  private equipDrop = 0; // 1 -> 0 on block switch

  constructor(atlasTexture: THREE.Texture, initialBlock: BlockId = BLOCK.GRASS) {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.05, 10);

    const hemi = new THREE.HemisphereLight(0xffffff, 0x777777, 1.05);
    this.scene.add(hemi);
    const dir = new THREE.DirectionalLight(0xfff8eb, 0.72);
    dir.position.set(2, 4, 3);
    this.scene.add(dir);

    this.pivot = new THREE.Group();
    this.scene.add(this.pivot);

    this.material = new THREE.MeshLambertMaterial({
      map: atlasTexture,
      vertexColors: true,
      transparent: true,
      alphaTest: 0.1,
    });

    this.setBlock(initialBlock, false);
  }

  setBlock(blockId: BlockId, animate = true): void {
    if (this.mesh && this.currentBlockId === blockId) return;
    this.currentBlockId = blockId;

    if (this.mesh) {
      this.pivot.remove(this.mesh);
      this.mesh.geometry.dispose();
    }

    const def = getBlockDef(blockId);
    this.material.opacity = def.renderPass === "transparent" ? 0.84 : 1.0;

    const geom = createSingleBlockGeometry(blockId);
    this.mesh = new THREE.Mesh(geom, this.material);
    this.mesh.scale.setScalar(0.56);
    this.mesh.rotation.set(0.18, -0.68, -0.06);
    this.pivot.add(this.mesh);

    if (animate) {
      this.equipDrop = 1;
    }
  }

  triggerSwing(): void {
    this.swingProgress = 0;
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  update(dt: number, horizontalSpeed: number, onGround: boolean): void {
    const moving = onGround && horizontalSpeed > 0.35;
    const targetBob = moving ? Math.min(1, horizontalSpeed / 6.5) : 0;
    this.bobStrength += (targetBob - this.bobStrength) * Math.min(1, dt * 10);
    if (this.bobStrength > 0.01) {
      this.bobPhase += dt * (7.5 + this.bobStrength * 3.5);
    }

    if (this.swingProgress < 1) {
      this.swingProgress = Math.min(1, this.swingProgress + dt * 5.2);
    }
    if (this.equipDrop > 0) {
      this.equipDrop = Math.max(0, this.equipDrop - dt * 5.8);
    }

    const bobX = Math.cos(this.bobPhase) * 0.042 * this.bobStrength;
    const bobY = Math.abs(Math.sin(this.bobPhase)) * 0.046 * this.bobStrength;

    const swingSin = Math.sin(this.swingProgress * Math.PI);
    const swingSqrt = Math.sin(Math.sqrt(this.swingProgress) * Math.PI);

    // 保持手持方块落在屏幕右下方，窄屏时缩小并给触摸按钮留空。
    const aspect = this.camera.aspect;
    const scale = Math.min(1, aspect * 0.69);
    this.pivot.scale.setScalar(scale);
    const baseX = aspect * 0.455;
    const baseY = aspect < 0.9 ? -0.26 : -0.59;
    const baseZ = -1.25;

    this.pivot.position.set(
      baseX + (bobX - swingSqrt * 0.22) * scale,
      baseY - bobY + swingSin * 0.14 - this.equipDrop * 0.38,
      baseZ - swingSin * 0.26,
    );
    this.pivot.rotation.set(
      -swingSin * 0.78 - this.equipDrop * 0.35,
      swingSqrt * 0.45,
      swingSin * 0.28,
    );
  }

  dispose(): void {
    if (this.mesh) {
      this.pivot.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh = null;
    }
    this.material.dispose();
  }
}
