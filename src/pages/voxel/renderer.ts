/**
 * Three.js 体素渲染核心引擎：
 * - 渐进式区块流式加载/卸载（每帧最多重建 3 块防止掉帧）
 * - 三通道材质（不透明 / 镂空树叶 / 半透明玻璃与水）
 * - 准星目标方块 3D 线框高亮、破坏粒子与帧率遥测
 */

import * as THREE from "three";

import { type VoxelAtlasBundle, createVoxelAtlas } from "./atlas";
import { BLOCK, type BlockId, getBlockDef } from "./blocks";
import { BuildHistory, canBuildAt, canPlaceAt } from "./builder";
import { HeldBlockView } from "./hand";
import { buildChunkGeometry } from "./mesher";
import { BreakParticleSystem } from "./particles";
import {
  type MoveInput,
  PLAYER_EYE_HEIGHT,
  type PlayerState,
  createPlayerState,
  stepPlayerPhysics,
} from "./physics";
import { type VoxelHit, raycastVoxel } from "./raycast";
import { type SkySystem, createSkySystem } from "./sky";
import { CHUNK_SIZE, VoxelWorld, chunkKey, worldToChunkCoord } from "./world";

interface ChunkVisuals {
  opaque: THREE.Mesh | null;
  cutout: THREE.Mesh | null;
  transparent: THREE.Mesh | null;
}

export interface EngineTelemetry {
  x: number;
  y: number;
  z: number;
  fps: number;
  flying: boolean;
  inWater: boolean;
  facing: string;
  timeLabel: string;
  loadedChunks: number;
  targetName: string | null;
}

export interface VoxelEngineOptions {
  container: HTMLElement;
  seed: number;
  renderRadius?: number;
  getMoveInput: () => MoveInput;
  onTelemetry: (t: EngineTelemetry) => void;
}

const REACH_DISTANCE = 6.5;

function getCompassFacing(yaw: number): string {
  // yaw=0 朝向 -Z（正北）
  const deg = ((((-yaw * 180) / Math.PI) % 360) + 360) % 360;
  if (deg >= 315 || deg < 45) return "北 (-Z)";
  if (deg < 135) return "东 (+X)";
  if (deg < 225) return "南 (+Z)";
  return "西 (-X)";
}

export class VoxelEngine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly world: VoxelWorld;
  readonly atlas: VoxelAtlasBundle;
  readonly sky: SkySystem;
  readonly player: PlayerState;

  private readonly container: HTMLElement;
  private readonly getMoveInput: () => MoveInput;
  private readonly onTelemetry: (t: EngineTelemetry) => void;

  private readonly opaqueMat: THREE.MeshLambertMaterial;
  private readonly cutoutMat: THREE.MeshLambertMaterial;
  private readonly transparentMat: THREE.MeshLambertMaterial;

  private readonly chunkMeshes = new Map<string, ChunkVisuals>();
  private readonly highlightBox: THREE.LineSegments;
  private readonly particles: BreakParticleSystem;
  private readonly handView: HeldBlockView;
  private readonly resizeObserver: ResizeObserver;
  private resizePending = true;
  private readonly renderSize = new THREE.Vector2();

  private renderRadius: number;
  private currentHit: VoxelHit | null = null;
  private rafId: number | null = null;
  private lastFrameAt = 0;
  private fpsFrames = 0;
  private fpsAccum = 0;
  private currentFps = 60;
  private telemetryTimer = 0;
  private disposed = false;

  private panoramaYaw = 0;
  private panoramaTime = 0;
  private readonly reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  private readonly history = new BuildHistory();
  private readonly preview = new THREE.Mesh(
    new THREE.BoxGeometry(0.993, 0.993, 0.993),
    new THREE.MeshBasicMaterial({
      color: 0x56ffd9,
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
    }),
  );
  private held: BlockId = BLOCK.GRASS;
  private mode: "panorama" | "paused" | "playing" = "panorama";
  private shadowTimer = 0;
  private scale = 1;
  private automatic = true;
  private sensitivity = 1;
  private framesSinceTune = 0;
  previewEnabled = true;

  rotatePanorama(delta: number) {
    this.panoramaYaw += delta * 0.003;
  }
  setMode(mode: typeof this.mode) {
    this.mode = mode;
    this.camera.fov = mode === "panorama" ? 60 : 72;
    this.camera.updateProjectionMatrix();
    this.lastFrameAt = performance.now();
    this.renderer.shadowMap.needsUpdate = true;
  }
  setSensitivity(value: number) {
    this.sensitivity = value;
  }
  setAutoQuality(value: boolean) {
    this.automatic = value;
    this.scale = value
      ? Math.min(1.4, window.devicePixelRatio)
      : Math.min(2, window.devicePixelRatio);
    this.adjustResolution();
  }
  private adjustResolution() {
    this.renderer.setPixelRatio(this.scale);
    this.renderer.shadowMap.enabled = this.scale > 0.71;
    this.renderer.shadowMap.needsUpdate = true;
    this.resize();
  }
  private readonly lookDir = new THREE.Vector3();

  constructor(opts: VoxelEngineOptions) {
    this.container = opts.container;
    this.getMoveInput = opts.getMoveInput;
    this.onTelemetry = opts.onTelemetry;
    this.renderRadius = opts.renderRadius ?? 4;

    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: "high-performance",
    });
    this.renderer.autoClear = false;
    this.renderer.setClearColor(0, 0);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.className = "voxel-canvas";
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(72, 16 / 9, 0.08, 220);
    this.camera.rotation.order = "YXZ";

    this.world = new VoxelWorld(opts.seed);
    this.atlas = createVoxelAtlas();
    this.sky = createSkySystem(this.scene);
    this.particles = new BreakParticleSystem(this.scene);
    this.handView = new HeldBlockView(this.atlas.texture, BLOCK.GRASS);

    this.opaqueMat = new THREE.MeshLambertMaterial({
      map: this.atlas.texture,
      vertexColors: true,
    });
    this.cutoutMat = new THREE.MeshLambertMaterial({
      map: this.atlas.texture,
      vertexColors: true,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
    });
    this.transparentMat = new THREE.MeshLambertMaterial({
      map: this.atlas.texture,
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    // 目标方块高亮线框（经典 MC 细黑描边）
    const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.005, 1.005, 1.005));
    const lineMat = new THREE.LineBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.62,
    });
    this.highlightBox = new THREE.LineSegments(edges, lineMat);
    this.highlightBox.visible = false;
    this.preview.visible = false;
    this.scene.add(this.highlightBox, this.preview);

    const spawn = this.world.findSafeSpawn(0, 0);
    this.player = createPlayerState(spawn.x, spawn.y, spawn.z);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);
    this.resize();
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  setRenderRadius(radius: number): void {
    this.renderRadius = Math.max(2, Math.min(7, Math.round(radius)));
  }

  getRenderRadius(): number {
    return this.renderRadius;
  }

  getCurrentHit(): VoxelHit | null {
    return this.currentHit;
  }

  applyLookDelta(dx: number, dy: number): void {
    const sensitivity = 0.0022 * this.sensitivity;
    this.player.yaw -= dx * sensitivity;
    this.player.pitch -= dy * sensitivity;
    const maxPitch = Math.PI / 2 - 0.01;
    this.player.pitch = Math.max(-maxPitch, Math.min(maxPitch, this.player.pitch));
  }

  toggleFlight(): boolean {
    this.player.flying = !this.player.flying;
    if (this.player.flying) {
      this.player.vy = Math.max(this.player.vy, 1.8);
    }
    return this.player.flying;
  }

  respawnAtOrigin(): void {
    const spawn = this.world.findSafeSpawn(0, 0);
    this.player.x = spawn.x;
    this.player.y = spawn.y;
    this.player.z = spawn.z;
    this.player.vx = 0;
    this.player.vy = 0;
    this.player.vz = 0;
    this.player.flying = false;
  }

  /** 重新载入整个世界（换世界或管理员重置时调用） */
  reloadWorld(
    seed: number,
    deltas: ReadonlyArray<{ x: number; y: number; z: number; blockId: number }>,
    respawn = true,
  ): void {
    this.clearAllChunkMeshes();
    this.history.clear();
    this.currentHit = null;
    this.world.reset(seed);
    for (const d of deltas) {
      this.world.deltas.set(`${d.x},${d.y},${d.z}`, d.blockId as BlockId);
    }
    if (respawn) {
      this.respawnAtOrigin();
    }
    // 立即预构玩家脚下核心 3×3 区块，避免重开瞬间白屏下坠
    const pcx = worldToChunkCoord(this.player.x);
    const pcz = worldToChunkCoord(this.player.z);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        this.world.ensureChunk(pcx + dx, pcz + dz);
      }
    }
    this.rebuildDirtyChunks(9);
  }

  /** 应用远端多人增量方块变更 */
  applyRemoteBlocks(
    deltas: ReadonlyArray<{ x: number; y: number; z: number; blockId: number }>,
  ): void {
    for (const d of deltas) {
      if (this.world.deltas.get(`${d.x},${d.y},${d.z}`) === d.blockId) continue;
      this.history.invalidate(d.x, d.y, d.z);
      this.currentHit = null;
      this.world.setBlock(d.x, d.y, d.z, d.blockId as BlockId, true);
    }
  }

  setHeldBlock(blockId: BlockId): void {
    this.held = blockId;
    this.handView.setBlock(blockId, true);
  }

  /** 破坏当前准星指向方块 */
  tryBreakTargetedBlock(): { x: number; y: number; z: number; blockId: BlockId } | null {
    this.handView.triggerSwing();
    const hit = this.currentHit;
    if (!hit) return null;
    if (hit.y <= 0) return null;
    const def = getBlockDef(hit.blockId);
    if (!def.breakable) return null;

    if (this.world.getBlock(hit.x, hit.y, hit.z) !== hit.blockId) return null;
    const changed = this.world.setBlock(hit.x, hit.y, hit.z, BLOCK.AIR, true);
    if (!changed) return null;
    this.history.record({ x: hit.x, y: hit.y, z: hit.z, before: hit.blockId, after: BLOCK.AIR });
    this.currentHit = null;
    this.particles.spawn(hit.x, hit.y, hit.z, def.particleColor);
    this.rebuildDirtyChunks(4);
    return { x: hit.x, y: hit.y, z: hit.z, blockId: BLOCK.AIR };
  }

  /** 在当前准星命中的相邻面放置方块 */
  tryPlaceBlock(blockId: BlockId): { x: number; y: number; z: number; blockId: BlockId } | null {
    const hit = this.currentHit;
    if (!hit) return null;

    const tx = hit.x + hit.normalX;
    const ty = hit.y + hit.normalY;
    const tz = hit.z + hit.normalZ;

    const before = this.world.getBlock(tx, ty, tz);
    if (!canPlaceAt(tx, ty, tz, blockId, this.player, before)) return null;
    const changed = this.world.setBlock(tx, ty, tz, blockId, true);
    if (!changed) return null;
    this.history.record({ x: tx, y: ty, z: tz, before, after: blockId });
    this.currentHit = null;
    this.handView.triggerSwing();
    this.rebuildDirtyChunks(4);
    return { x: tx, y: ty, z: tz, blockId };
  }

  replay(
    redo: boolean,
    commit: (edit: { x: number; y: number; z: number; blockId: BlockId }) => void,
  ) {
    return this.history.apply(redo, ({ x, y, z, before, after }) => {
      if (!canBuildAt(x, y, z, after, this.player)) return false;
      this.world.ensureChunk(worldToChunkCoord(x), worldToChunkCoord(z));
      if (this.world.getBlock(x, y, z) !== before || !this.world.setBlock(x, y, z, after, true))
        return false;
      this.currentHit = null;
      this.rebuildDirtyChunks(4);
      commit({ x, y, z, blockId: after });
      return true;
    });
  }

  start(): void {
    if (this.rafId !== null) return;
    this.lastFrameAt = performance.now();
    const tick = (now: number): void => {
      if (this.disposed) return;
      this.rafId = window.requestAnimationFrame(tick);

      const realSeconds = Math.max(0.001, (now - this.lastFrameAt) / 1000);
      if (this.mode !== "playing" && realSeconds < 1 / 30) return;
      if (this.resizePending) this.fitViewport();
      const dt = Math.min(0.05, realSeconds);
      this.lastFrameAt = now;
      if (this.mode === "panorama") {
        this.renderer.clear();
        this.drawPanorama(dt);
        return;
      }
      this.step(this.mode === "playing" ? dt : 0, realSeconds);
      this.renderer.clear();
      this.renderer.render(this.scene, this.camera);
      this.renderer.clearDepth();
      this.renderer.render(this.handView.scene, this.handView.camera);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  // 从当前地图的出生点上方看向落日。菜单相机不改变玩家朝向、游戏时间或地形。
  private drawPanorama(dt: number) {
    if (!this.reducedMotion) this.panoramaTime += dt;
    this.streamChunksAroundPlayer();
    this.rebuildDirtyChunks(2);
    const { x, y, z } = this.player;
    this.camera.position.set(x, y + 9.5, z);
    this.camera.rotation.set(
      -0.175,
      1.35 +
        Math.min(0.52, this.camera.aspect * 0.34) +
        this.panoramaYaw +
        Math.sin(this.panoramaTime * 0.11) * 0.135,
      0,
      "YXZ",
    );
    const far = this.renderRadius * CHUNK_SIZE * 0.98;
    const time = this.sky.timeOfDay;
    this.sky.timeOfDay = 0.724;
    this.sky.update(0, x, z, far * 0.3, far, this.camera.position.y);
    this.sky.timeOfDay = time;
    this.renderer.render(this.scene, this.camera);
  }

  private step(dt: number, realSeconds: number): void {
    const input = this.getMoveInput();
    const getBlock = (x: number, y: number, z: number): BlockId => this.world.getBlock(x, y, z);
    if (dt > 0) stepPlayerPhysics(this.player, input, dt, getBlock);

    // 同步相机位置与欧拉角
    this.camera.position.set(this.player.x, this.player.y + PLAYER_EYE_HEIGHT, this.player.z);
    this.camera.rotation.y = this.player.yaw;
    this.camera.rotation.x = this.player.pitch;

    // 更新第一人称右下角手持方块动画
    const horizSpeed = Math.hypot(this.player.vx, this.player.vz);
    this.handView.update(dt, horizSpeed, this.player.onGround && !this.player.flying);

    // 3D DDA 射线检测准星指向方块
    this.camera.getWorldDirection(this.lookDir);
    this.currentHit = raycastVoxel(
      this.camera.position.x,
      this.camera.position.y,
      this.camera.position.z,
      this.lookDir.x,
      this.lookDir.y,
      this.lookDir.z,
      REACH_DISTANCE,
      getBlock,
    );

    this.preview.visible = false;
    if (this.currentHit) {
      const hit = this.currentHit;
      const x = hit.x + hit.normalX;
      const y = hit.y + hit.normalY;
      const z = hit.z + hit.normalZ;
      if (this.previewEnabled) {
        this.preview.visible = true;
        this.preview.position.set(x + 0.5, y + 0.5, z + 0.5);
        this.preview.material.color.setHex(
          canPlaceAt(x, y, z, this.held, this.player, this.world.getBlock(x, y, z))
            ? 0x67ffda
            : 0xff6749,
        );
      }
      this.highlightBox.visible = true;
      this.highlightBox.position.set(
        this.currentHit.x + 0.5,
        this.currentHit.y + 0.5,
        this.currentHit.z + 0.5,
      );
    } else {
      this.highlightBox.visible = false;
    }

    // 渐进式区块流式加载与卸载
    this.streamChunksAroundPlayer();
    this.rebuildDirtyChunks(3);

    // 昼夜天空与雾距（根据视距动态贴合）
    const fogFar = this.renderRadius * CHUNK_SIZE * 0.94;
    const fogNear = fogFar * 0.45;
    this.sky.update(dt, this.player.x, this.player.z, fogNear, fogFar, this.camera.position.y);
    this.shadowTimer += dt;
    if (this.shadowTimer > 0.18) {
      this.renderer.shadowMap.needsUpdate = true;
      this.shadowTimer = 0;
    }
    this.particles.update(dt);

    // 遥测节流（每 120ms 更新一次 HUD 文本，避免 DOM 抖动）
    this.fpsFrames += 1;
    this.fpsAccum += realSeconds;
    if (this.fpsAccum >= 0.5) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsAccum);
      if (this.automatic && dt > 0 && ++this.framesSinceTune >= 4) {
        this.framesSinceTune = 0;
        const next =
          this.currentFps < 28
            ? Math.max(0.7, this.scale - 0.18)
            : this.currentFps > 54
              ? Math.min(window.devicePixelRatio, 1.6, this.scale + 0.1)
              : this.scale;
        if (next !== this.scale) {
          this.scale = next;
          this.adjustResolution();
        }
      }
      this.fpsFrames = 0;
      this.fpsAccum = 0;
    }
    this.telemetryTimer += dt;
    if (this.telemetryTimer >= 0.12) {
      this.telemetryTimer = 0;
      this.onTelemetry({
        x: Math.floor(this.player.x),
        y: Math.floor(this.player.y),
        z: Math.floor(this.player.z),
        fps: this.currentFps,
        flying: this.player.flying,
        inWater: this.player.inWater,
        facing: getCompassFacing(this.player.yaw),
        timeLabel: this.sky.getTimeLabel(),
        loadedChunks: this.chunkMeshes.size,
        targetName: this.currentHit ? getBlockDef(this.currentHit.blockId).name : null,
      });
    }
  }

  private streamChunksAroundPlayer(): void {
    const pcx = worldToChunkCoord(this.player.x);
    const pcz = worldToChunkCoord(this.player.z);
    const r = this.renderRadius;

    // 卸载超距区块
    const removed = this.world.pruneChunks(pcx, pcz, r + 1);
    for (const key of removed) {
      this.disposeChunkVisual(key);
    }

    // 按距离由近到远，每帧最多新生成 2 个区块保证丝滑无卡顿
    let generated = 0;
    for (let ring = 0; ring <= r && generated < 2; ring++) {
      for (let dz = -ring; dz <= ring && generated < 2; dz++) {
        for (let dx = -ring; dx <= ring && generated < 2; dx++) {
          if (ring > 0 && Math.abs(dx) !== ring && Math.abs(dz) !== ring) continue;
          const cx = pcx + dx;
          const cz = pcz + dz;
          const key = chunkKey(cx, cz);
          if (!this.world.chunks.has(key)) {
            this.world.ensureChunk(cx, cz);
            generated += 1;
          }
        }
      }
    }
  }

  private rebuildDirtyChunks(budget: number): void {
    if (this.world.dirtyChunks.size === 0) return;

    const pcx = worldToChunkCoord(this.player.x);
    const pcz = worldToChunkCoord(this.player.z);

    // 优先重绘离玩家最近的脏区块（放/敲方块立刻零延迟反馈）
    const sorted = Array.from(this.world.dirtyChunks)
      .map((key) => {
        const parts = key.split(",");
        const cx = Number(parts[0]);
        const cz = Number(parts[1]);
        return { key, cx, cz, distSq: (cx - pcx) ** 2 + (cz - pcz) ** 2 };
      })
      .sort((a, b) => a.distSq - b.distSq);

    let built = 0;
    for (const item of sorted) {
      if (built >= budget) break;
      this.world.dirtyChunks.delete(item.key);
      if (!this.world.chunks.has(item.key)) continue;

      const builtMesh = buildChunkGeometry(this.world, item.cx, item.cz);
      this.disposeChunkVisual(item.key);

      const visuals: ChunkVisuals = {
        opaque: null,
        cutout: null,
        transparent: null,
      };
      if (builtMesh.opaque) {
        visuals.opaque = new THREE.Mesh(builtMesh.opaque, this.opaqueMat);
        visuals.opaque.frustumCulled = true;
        this.scene.add(visuals.opaque);
      }
      if (builtMesh.cutout) {
        visuals.cutout = new THREE.Mesh(builtMesh.cutout, this.cutoutMat);
        visuals.cutout.frustumCulled = true;
        this.scene.add(visuals.cutout);
      }
      if (builtMesh.transparent) {
        visuals.transparent = new THREE.Mesh(builtMesh.transparent, this.transparentMat);
        visuals.transparent.renderOrder = 2;
        visuals.transparent.frustumCulled = true;
        this.scene.add(visuals.transparent);
      }
      for (const mesh of [visuals.opaque, visuals.cutout])
        if (mesh) {
          mesh.castShadow = true;
          mesh.receiveShadow = true;
        }
      this.renderer.shadowMap.needsUpdate = true;
      this.chunkMeshes.set(item.key, visuals);
      built += 1;
    }
  }

  private disposeChunkVisual(key: string): void {
    const visuals = this.chunkMeshes.get(key);
    if (!visuals) return;
    if (visuals.opaque) {
      this.scene.remove(visuals.opaque);
      visuals.opaque.geometry.dispose();
    }
    if (visuals.cutout) {
      this.scene.remove(visuals.cutout);
      visuals.cutout.geometry.dispose();
    }
    if (visuals.transparent) {
      this.scene.remove(visuals.transparent);
      visuals.transparent.geometry.dispose();
    }
    this.chunkMeshes.delete(key);
  }

  private clearAllChunkMeshes(): void {
    for (const key of Array.from(this.chunkMeshes.keys())) {
      this.disposeChunkVisual(key);
    }
  }

  // setSize 会清空画布。合并转屏和工具栏变化，等下一次绘制时再更新。
  resize(): void {
    this.resizePending = true;
  }

  private fitViewport(): void {
    this.resizePending = false;
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    const aspect = w / h;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.handView.resize(aspect);
    const size = this.renderer.getSize(this.renderSize);
    if (size.x !== w || size.y !== h) this.renderer.setSize(w, h, false);
  }

  dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver.disconnect();
    this.clearAllChunkMeshes();
    this.particles.dispose();
    this.handView.dispose();
    this.sky.dispose();
    this.preview.geometry.dispose();
    this.preview.material.dispose();
    this.atlas.texture.dispose();
    this.opaqueMat.dispose();
    this.cutoutMat.dispose();
    this.transparentMat.dispose();
    this.highlightBox.geometry.dispose();
    (this.highlightBox.material as THREE.Material).dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
