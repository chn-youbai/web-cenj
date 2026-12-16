/**
 * 地平线（Horizon）— 多赛道 × 多实车 Three.js 写实渲染引擎
 *
 * - 支持两张风格迥异的完整赛道动态切换与无泄漏清理：
 *   01 暮光湖环线：黄昏斜阳、晚霞湖面、红叶松林、柱廊隧道、热气球
 *   02 潮汐海岸：清晨侧光与海雾、港口维修棚与龙门吊、层状白色石灰岩壁、渐亮海蚀拱洞、斜拉跨海长桥、红白海角灯塔
 * - 支持五款本地 GLB 车型按需加载、连点防竞态、失败保留旧车回退、闲置几何材质释放
 * - 支持车库低角度透视展台机位（清晰呈现轮辐、通风刹车盘、卡钳与桶椅内饰轮廓）
 */

import type { HorizonModelId, HorizonTrackId } from "@shared/types";
import * as THREE from "three";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { type HorizonVehicleModelSpec, getPaintSwatch, getVehicleModelSpec } from "./cars";
import { prepareConceptCar, prepareToyCar } from "./exhibit-cars";
import type { GhostFrame, VehicleState } from "./physics";
import {
  type PbrAsphaltMaps,
  createAutumnMapleTexture,
  createCarContactShadowTexture,
  createCoastalCliffDetailTexture,
  createCoastalPineTexture,
  createCoastalScrubTexture,
  createMorningCoastSkyTexture,
  createPbrAsphaltMaps,
  createPineTreeTexture,
  createRaceBannerTexture,
  createShrubTexture,
  createTerrainDetailTexture,
  createTwilightSkyTexture,
} from "./textures";
import {
  type HorizonTrackData,
  TWILIGHT_LAKE_TRACK,
  getRoadSampleAt,
  queryClosestRoad,
  queryGround,
  yawFromTangent,
} from "./world-data";

export type CameraMode = "chase" | "close" | "hood";

export interface VehicleLoadResult {
  ok: boolean;
  modelId: HorizonModelId;
  superseded?: boolean;
  keptPrevious?: boolean;
  error?: string;
}

interface ParticleSlot {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  scaleStart: number;
  scaleEnd: number;
}

interface SkidSlot {
  mesh: THREE.Mesh;
}

interface CachedAtmosphere {
  skyTex: THREE.CanvasTexture;
  envRT: THREE.WebGLRenderTarget;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 创建双十字交叉平面几何体（令透明树贴图在任意视角都具备饱满 3D 体积感） */
function createCrossedCardGeometry(width: number, height: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const positions = new Float32Array([
    -hw,
    0,
    0,
    hw,
    0,
    0,
    hw,
    height,
    0,
    -hw,
    height,
    0,
    0,
    0,
    -hw,
    0,
    0,
    hw,
    0,
    height,
    hw,
    0,
    height,
    -hw,
  ]);
  const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1]);
  const normals = new Float32Array([
    0, 0.35, 0.93, 0, 0.35, 0.93, 0, 0.35, 0.93, 0, 0.35, 0.93, 0.93, 0.35, 0, 0.93, 0.35, 0, 0.93,
    0.35, 0, 0.93, 0.35, 0,
  ]);
  const indices = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7];

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geo.setIndex(indices);
  return geo;
}

export class HorizonScene {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly sunTarget = new THREE.Object3D();
  private readonly sunDir = new THREE.Vector3(0.63, 0.44, 0.75).normalize();

  // 共享常驻材质与纹理（切换地图/车型时受保护不被误释放）
  private readonly asphaltMaps: PbrAsphaltMaps;
  private readonly contactShadowTex: THREE.CanvasTexture;
  private readonly protectedMaterials = new Set<THREE.Material>();
  private readonly protectedTextures = new Set<THREE.Texture>();
  private readonly atmosphereCache = new Map<HorizonTrackId, CachedAtmosphere>();

  // 赛道专属节点容器
  private readonly worldGroup = new THREE.Group();
  private track: HorizonTrackData;

  // 玩家实车根节点 & 动态部件
  private readonly carRoot = new THREE.Group();
  private readonly carTiltGroup = new THREE.Group();
  private activeCarObject: THREE.Object3D | null = null;
  private activePlateMesh: THREE.Mesh | null = null;
  private activeGhostObject: THREE.Object3D | null = null;
  private currentModelSpec: HorizonVehicleModelSpec;
  private loadedModelId: HorizonModelId | null = null;
  private loadSeq = 0;

  private bodyMaterial: THREE.MeshPhysicalMaterial;
  private rimMaterial: THREE.MeshStandardMaterial;
  private tailLightMaterial: THREE.MeshStandardMaterial;
  private brakeLightMaterial?: THREE.MeshStandardMaterial;
  private wheelSpinNodes: THREE.Object3D[] = [];
  private frontSteerPivots: THREE.Object3D[] = [];
  private steeringWheelNode: THREE.Object3D | null = null;
  private headlightSpot: THREE.SpotLight;
  private headlightTarget = new THREE.Object3D();

  // 幽灵车（独立材质，绝不污染玩家车辆透明度）
  private readonly ghostRoot = new THREE.Group();
  private ghostModelId: HorizonModelId | null = null;
  private ghostLoadSeq = 0;

  // 胎痕池 + 粒子池 + 赛道动态景物
  private skidPool: SkidSlot[] = [];
  private skidCursor = 0;
  private skidAccum = 0;
  private particles: ParticleSlot[] = [];
  private particleCursor = 0;
  private smokeAccum = 0;
  private balloons: { group: THREE.Group; baseY: number; phase: number }[] = [];
  private lighthouseBeacon: THREE.Object3D | null = null;

  // 相机状态
  private cameraMode: CameraMode = "chase";
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private camInitialized = false;
  private garageBlend = 0;
  private garageStageTime = 0;
  private wasGarageOpen = false;
  private elapsed = 0;
  private readonly sky: THREE.Mesh;
  private readonly skyMat: THREE.MeshBasicMaterial;
  private water: THREE.CanvasTexture | null = null;
  private trees: THREE.InstancedMesh[] = [];
  private tier = 2;

  /** 可选自定义 GLB 加载器钩子（便于单元测试模拟竞态与失败回退） */
  public customGltfLoader?: (path: string) => Promise<THREE.Group>;

  public setQuality(tier: number) {
    this.tier = tier;
    this.renderer.setPixelRatio(
      Math.min(devicePixelRatio || 1, tier === 2 ? 1.65 : tier === 1 ? 1.15 : 0.78),
    );
    const res = tier === 2 ? 2048 : tier === 1 ? 1024 : 512;
    const shadow = this.sunLight.shadow;
    if (shadow.mapSize.x !== res) {
      shadow.mapSize.set(res, res);
      shadow.map?.dispose();
      shadow.map = null;
    }
    for (const inst of this.trees) inst.castShadow = tier > 0;
    if (this.lighthouseBeacon) this.lighthouseBeacon.visible = tier > 0;
    for (const b of this.balloons) b.group.visible = tier > 0;
    this.resize();
  }

  constructor(
    container: HTMLElement,
    initialPaintHex: string,
    initialRimHex: string,
    initialTrack: HorizonTrackData = TWILIGHT_LAKE_TRACK,
    initialModelId: HorizonModelId = "ferrari_458",
  ) {
    this.container = container;
    this.track = initialTrack;
    this.currentModelSpec = getVehicleModelSpec(initialModelId);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || 1280, container.clientHeight || 720);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.03;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.insertBefore(this.renderer.domElement, container.firstChild);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x28334c);
    this.scene.fog = new THREE.FogExp2(0xc3b9b6, 0.00164);

    this.camera = new THREE.PerspectiveCamera(
      58,
      (container.clientWidth || 1280) / Math.max(1, container.clientHeight || 720),
      0.25,
      1950,
    );

    this.skyMat = new THREE.MeshBasicMaterial({
      toneMapped: false,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1480, 96, 48), this.skyMat);
    this.protectedMaterials.add(this.skyMat);
    this.scene.add(this.sky);

    this.hemiLight = new THREE.HemisphereLight(0xfff8ed, 0x59647a, 1.12);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xffd79c, 3.15);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 360;
    const frustum = 46;
    this.sunLight.shadow.camera.left = -frustum;
    this.sunLight.shadow.camera.right = frustum;
    this.sunLight.shadow.camera.top = frustum;
    this.sunLight.shadow.camera.bottom = -frustum;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.04;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunTarget);
    this.sunLight.target = this.sunTarget;

    this.fillLight = new THREE.DirectionalLight(0x92caff, 0.78);
    this.fillLight.position.set(160, 120, -180);
    this.scene.add(this.fillLight);

    this.headlightSpot = new THREE.SpotLight(0xfff1d6, 52, 95, Math.PI * 0.25, 0.55, 1.4);
    this.scene.add(this.headlightSpot);
    this.scene.add(this.headlightTarget);
    this.headlightSpot.target = this.headlightTarget;

    // 共享动态车漆 / 轮毂 / 尾灯材质 & 共享路面贴图
    this.asphaltMaps = createPbrAsphaltMaps();
    this.protectedTextures.add(this.asphaltMaps.map);
    this.protectedTextures.add(this.asphaltMaps.normalMap);
    this.protectedTextures.add(this.asphaltMaps.roughnessMap);

    this.contactShadowTex = createCarContactShadowTexture();
    this.protectedTextures.add(this.contactShadowTex);

    const swatch = getPaintSwatch(initialPaintHex);
    this.bodyMaterial = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(swatch.hex),
      metalness: swatch.metalness,
      roughness: swatch.roughness,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      envMapIntensity: 1.55,
    });
    this.rimMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(initialRimHex),
      metalness: 0.88,
      roughness: 0.24,
      envMapIntensity: 1.3,
    });
    this.tailLightMaterial = new THREE.MeshStandardMaterial({
      color: 0xb81028,
      emissive: 0xff1633,
      emissiveIntensity: 1.35,
      roughness: 0.14,
      metalness: 0.18,
    });
    this.brakeLightMaterial = new THREE.MeshStandardMaterial({
      color: 0x3e060f,
      emissive: 0xff1935,
      emissiveIntensity: 0.08,
      roughness: 0.2,
      metalness: 0.24,
    });
    this.protectedMaterials.add(this.bodyMaterial);
    this.protectedMaterials.add(this.rimMaterial);
    this.protectedMaterials.add(this.tailLightMaterial);
    this.protectedMaterials.add(this.brakeLightMaterial);

    this.scene.add(this.worldGroup);
    this.rebuildTrackWorld(initialTrack);

    // 玩家车辆与幽灵车节点
    this.carRoot.add(this.carTiltGroup);
    const contactShadowMat = new THREE.MeshBasicMaterial({
      map: this.contactShadowTex,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this.protectedMaterials.add(contactShadowMat);
    const contactShadow = new THREE.Mesh(new THREE.PlaneGeometry(2.55, 5.2), contactShadowMat);
    contactShadow.rotation.x = -Math.PI / 2;
    contactShadow.position.y = 0.04;
    this.carTiltGroup.add(contactShadow);
    this.scene.add(this.carRoot);

    this.ghostRoot.visible = false;
    this.scene.add(this.ghostRoot);

    this.initSkidMarks();
    this.initParticlePool();
  }

  public getTrack(): HorizonTrackData {
    return this.track;
  }

  public getLoadedModelId(): HorizonModelId | null {
    return this.loadedModelId;
  }

  /** 安全释放节点子树中的非共享几何、材质与贴图 */
  private disposeObjectTree(root: THREE.Object3D, disposeGeometry = true): void {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();

    root.traverse((obj) => {
      if (
        obj instanceof THREE.Mesh ||
        obj instanceof THREE.InstancedMesh ||
        obj instanceof THREE.LineSegments
      ) {
        if (disposeGeometry && obj.geometry) geometries.add(obj.geometry);
        const mat = obj.material;
        if (Array.isArray(mat)) {
          for (const m of mat) if (m) materials.add(m);
        } else if (mat) {
          materials.add(mat);
        }
      }
    });

    for (const geo of geometries) {
      geo.dispose();
    }

    for (const mat of materials) {
      if (this.protectedMaterials.has(mat)) continue;
      const rec = mat as unknown as Record<string, unknown>;
      for (const key of ["map", "normalMap", "roughnessMap", "emissiveMap", "alphaMap"]) {
        const tex = rec[key];
        if (tex instanceof THREE.Texture && !this.protectedTextures.has(tex)) {
          tex.dispose();
        }
      }
      mat.dispose();
    }
  }

  /** 切换当前赛道场景：清理旧地形/建筑/植被/胎痕，应用新地图天光与海湖地貌 */
  public setTrack(nextTrack: HorizonTrackData): void {
    if (this.track.id === nextTrack.id && this.worldGroup.children.length > 0) {
      return;
    }
    this.clearGhost();
    this.clearWorldGroup();
    this.clearSkidsAndParticles();
    this.track = nextTrack;
    this.rebuildTrackWorld(nextTrack);
    this.setQuality(this.tier);
    this.resetCameraSnap();
  }

  private clearWorldGroup(): void {
    this.trees = [];
    this.balloons = [];
    this.lighthouseBeacon = null;
    if (this.water && !this.protectedTextures.has(this.water)) {
      this.water.dispose();
    }
    this.water = null;

    while (this.worldGroup.children.length > 0) {
      const child = this.worldGroup.children[0];
      if (!child) break;
      this.worldGroup.remove(child);
      this.disposeObjectTree(child);
    }
  }

  private clearSkidsAndParticles(): void {
    for (const slot of this.skidPool) {
      slot.mesh.visible = false;
    }
    for (const p of this.particles) {
      p.life = 0;
      p.mesh.visible = false;
    }
  }

  private applyTrackAtmosphere(track: HorizonTrackData): void {
    let cached = this.atmosphereCache.get(track.id);
    if (!cached) {
      const skyTex =
        track.id === "tidal_coast" ? createMorningCoastSkyTexture() : createTwilightSkyTexture();
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      pmrem.compileEquirectangularShader();
      const envCanvas = document.createElement("canvas");
      envCanvas.width = 1024;
      envCanvas.height = 512;
      envCanvas.getContext("2d")?.drawImage(skyTex.image as CanvasImageSource, 0, 0, 1024, 512);
      const envMap = new THREE.CanvasTexture(envCanvas);
      envMap.colorSpace = THREE.SRGBColorSpace;
      const envRT = pmrem.fromEquirectangular(envMap);
      envMap.dispose();
      pmrem.dispose();

      this.protectedTextures.add(skyTex);
      this.protectedTextures.add(envRT.texture);
      cached = { skyTex, envRT };
      this.atmosphereCache.set(track.id, cached);
    }

    this.skyMat.map = cached.skyTex;
    this.skyMat.needsUpdate = true;
    this.scene.environment = cached.envRT.texture;

    if (track.id === "tidal_coast") {
      // 清晨侧光 + 海雾天青色氛围
      this.scene.background = new THREE.Color(0x88bdd8);
      this.scene.fog = new THREE.FogExp2(0xd7e8f2, 0.00138);
      this.sunDir.set(0.75, 0.39, -0.53).normalize();
      this.sunLight.color.setHex(0xfff2dc);
      this.sunLight.intensity = 3.35;
      this.hemiLight.color.setHex(0xf2faff);
      this.hemiLight.groundColor.setHex(0x5f7486);
      this.hemiLight.intensity = 1.24;
      this.fillLight.color.setHex(0x8be0ff);
      this.fillLight.intensity = 0.88;
      this.headlightSpot.intensity = 28; // 清晨自然光充足，车头灯柔和辅助隧道照明
      this.renderer.toneMappingExposure = 1.05;
    } else {
      // 暮光湖黄昏蓝调氛围
      this.scene.background = new THREE.Color(0x28334c);
      this.scene.fog = new THREE.FogExp2(0xc3b9b6, 0.00164);
      this.sunDir.set(0.63, 0.44, 0.75).normalize();
      this.sunLight.color.setHex(0xffd79c);
      this.sunLight.intensity = 3.15;
      this.hemiLight.color.setHex(0xfff8ed);
      this.hemiLight.groundColor.setHex(0x59647a);
      this.hemiLight.intensity = 1.12;
      this.fillLight.color.setHex(0x92caff);
      this.fillLight.intensity = 0.78;
      this.headlightSpot.intensity = 52;
      this.renderer.toneMappingExposure = 1.03;
    }
  }

  private rebuildTrackWorld(track: HorizonTrackData): void {
    this.applyTrackAtmosphere(track);
    this.buildTerrainAndWater(track);
    this.buildHighwayAndStructures(track);
    this.buildInstancedForest(track);
    if (track.balloons.length > 0) {
      this.buildHotAirBalloons(track);
    }
    if (track.id === "tidal_coast") {
      this.buildTidalCoastLandmarks(track);
    }
  }

  /** 向后兼容旧启动调用 */
  public async loadFlagshipCar(onProgress?: (label: string) => void): Promise<void> {
    await this.loadVehicleModel(this.currentModelSpec.id, onProgress);
  }

  private async loadCarAsset(spec: HorizonVehicleModelSpec): Promise<THREE.Group> {
    if (this.customGltfLoader) return this.customGltfLoader(spec.glbPath);
    const draco = new DRACOLoader();
    draco.setDecoderPath("./horizon/draco/");
    try {
      const loader = new GLTFLoader().setDRACOLoader(draco);
      const model = (await loader.loadAsync(spec.glbPath)).scene;
      try {
        if (spec.id === "car_concept") prepareConceptCar(model);
        if (spec.id === "toy_car") prepareToyCar(model);
      } catch (error) {
        this.disposeObjectTree(model);
        throw error;
      }
      return model;
    } finally {
      draco.dispose();
    }
  }

  /**
   * 按需加载指定实车 GLB 模型（支持快速连点防竞态、加载失败保留旧可驾驶车辆、释放闲置几何材质）
   */
  public async loadVehicleModel(
    modelId: HorizonModelId,
    onProgress?: (label: string) => void,
  ): Promise<VehicleLoadResult> {
    const spec = getVehicleModelSpec(modelId);
    // 点回当前车也算一次新选择，必须先使在途加载失效。
    const seq = ++this.loadSeq;
    if (this.loadedModelId === spec.id && this.activeCarObject) {
      return { ok: true, modelId: spec.id };
    }

    onProgress?.(`正在加载 ${spec.name} 3D 实车模型…`);
    try {
      const rawScene = await this.loadCarAsset(spec);
      // 快速连点防竞态：若已有更新的选车请求，立即释放过期模型并退出
      if (seq !== this.loadSeq) {
        this.disposeObjectTree(rawScene);
        return { ok: false, modelId: spec.id, superseded: true };
      }

      this.mountLoadedVehicle(rawScene, spec);
      this.currentModelSpec = spec;
      this.loadedModelId = spec.id;
      return { ok: true, modelId: spec.id };
    } catch (err) {
      if (seq !== this.loadSeq) {
        return { ok: false, modelId: spec.id, superseded: true };
      }
      const message = err instanceof Error ? err.message : "模型加载失败";
      // 若场景中已有可驾驶旧车，保留旧车不破坏当前驾驶状态，并通知上层展示重试入口
      if (this.activeCarObject) {
        return {
          ok: false,
          modelId: spec.id,
          keptPrevious: true,
          error: message,
        };
      }
      // 仅首次启动且无任何旧车时，挂载精雕应急跑车以保证离线/无 WASM 仍可驾驶
      this.mountFallbackCar(spec);
      this.currentModelSpec = spec;
      this.loadedModelId = null;
      return {
        ok: false,
        modelId: spec.id,
        keptPrevious: false,
        error: message,
      };
    }
  }

  private clearActiveVehicle(): void {
    this.wheelSpinNodes = [];
    this.frontSteerPivots = [];
    this.steeringWheelNode = null;
    this.clearGhost();

    if (this.activeCarObject) {
      this.carTiltGroup.remove(this.activeCarObject);
      this.disposeObjectTree(this.activeCarObject);
      this.activeCarObject = null;
    }
    if (this.activePlateMesh) {
      this.carTiltGroup.remove(this.activePlateMesh);
      this.disposeObjectTree(this.activePlateMesh);
      this.activePlateMesh = null;
    }
  }

  private clearGhost(): void {
    ++this.ghostLoadSeq;
    this.ghostRoot.visible = false;
    if (this.activeGhostObject) {
      this.ghostRoot.remove(this.activeGhostObject);
      // 同款车复用玩家几何，只有幽灵材质需要单独释放。
      this.disposeObjectTree(this.activeGhostObject, this.ghostModelId !== this.loadedModelId);
      this.activeGhostObject = null;
    }
    this.ghostModelId = null;
  }

  /** 仅在开启回放时准备最佳圈记录的车型，异步加载与玩家切车互不干扰。 */
  public async setGhostModel(modelId: HorizonModelId | null): Promise<void> {
    if (this.ghostModelId === modelId) return;
    this.clearGhost();
    if (!modelId) return;

    const seq = this.ghostLoadSeq;
    this.ghostModelId = modelId;
    let model: THREE.Object3D;
    if (modelId === this.loadedModelId && this.activeCarObject) {
      model = this.activeCarObject.clone(true);
    } else {
      const spec = getVehicleModelSpec(modelId);
      try {
        model = await this.loadCarAsset(spec);
      } catch {
        // 下次恢复驾驶时可重试。不能用玩家车型冒充历史车型。
        if (seq === this.ghostLoadSeq) this.ghostModelId = null;
        return;
      }
      if (seq !== this.ghostLoadSeq) {
        this.disposeObjectTree(model);
        return;
      }
      this.alignVehicle(model, spec);
      this.disposeObjectTree(model, false);
    }

    const material = new THREE.MeshBasicMaterial({
      color: 0xc1fc34,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    model.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = false;
        obj.receiveShadow = false;
        obj.material = material;
      }
    });
    this.ghostRoot.add(model);
    this.activeGhostObject = model;
  }

  private alignVehicle(model: THREE.Object3D, spec: HorizonVehicleModelSpec): void {
    model.scale.setScalar(spec.scale);
    model.rotation.y = spec.yawOffset;
    model.position.y = spec.groundOffset;
  }

  private mountLoadedVehicle(carModel: THREE.Group, spec: HorizonVehicleModelSpec): void {
    this.clearActiveVehicle();

    this.alignVehicle(carModel, spec);

    const brakeDiscMat = new THREE.MeshStandardMaterial({
      color: 0x7c8490,
      metalness: 0.72,
      roughness: 0.42,
    });
    const caliperMat = new THREE.MeshStandardMaterial({
      color: 0xd99b26,
      metalness: 0.48,
      roughness: 0.32,
    });
    const tireRubberMat = new THREE.MeshStandardMaterial({
      color: 0x111318,
      metalness: 0.04,
      roughness: 0.86,
    });
    const linerMat = new THREE.MeshStandardMaterial({
      color: 0x101217,
      roughness: 0.8,
    });
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x0b1320,
      metalness: 0.12,
      roughness: 0.05,
      clearcoat: 1.0,
      clearcoatRoughness: 0.035,
      transparent: true,
      opacity: 0.72,
      envMapIntensity: 1.95,
    });
    const lampLensMat = new THREE.MeshPhysicalMaterial({
      color: 0x380c14,
      metalness: 0.06,
      roughness: 0.03,
      clearcoat: 1.0,
      clearcoatRoughness: 0.025,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      envMapIntensity: 2.2,
    });
    const mirrorGlassMat = new THREE.MeshStandardMaterial({
      color: 0xdce7f5,
      metalness: 0.98,
      roughness: 0.03,
      envMapIntensity: 2.1,
    });
    const headlightMat = new THREE.MeshStandardMaterial({
      color: 0xfff8e6,
      emissive: 0xffe4b3,
      emissiveIntensity: 3.6,
      roughness: 0.1,
    });
    const drlMat = new THREE.MeshStandardMaterial({
      color: 0xf0f9ff,
      emissive: 0xd8f3ff,
      emissiveIntensity: 4.0,
      roughness: 0.1,
    });

    // 严格分离车漆、玻璃、灯罩、位置尾灯、局部刹车灯腔、后视镜镜片、轮毂、轮胎、刹车盘与内衬
    carModel.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.castShadow = true;
      obj.receiveShadow = true;
      if (spec.fixedLivery) return;

      const name = obj.name.toLowerCase();
      const matName =
        !Array.isArray(obj.material) && obj.material?.name ? obj.material.name.toLowerCase() : "";

      if (matName === "taillight_brake" || name === "lights_brake") {
        if (this.brakeLightMaterial) obj.material = this.brakeLightMaterial;
      } else if (matName === "taillight_glass" || name === "lights_red") {
        obj.material = this.tailLightMaterial;
      } else if (matName === "taillight_lens" || name === "lamp_lenses") {
        obj.material = lampLensMat;
        obj.castShadow = false;
      } else if (matName === "mirror_glass" || name === "mirror_glass") {
        obj.material = mirrorGlassMat;
      } else if (matName === "tire_rubber" || name.startsWith("tire")) {
        obj.material = tireRubberMat;
      } else if (matName === "brake_caliper" || name.startsWith("caliper")) {
        obj.material = caliperMat;
      } else if (
        matName === "brake_disc" ||
        (name.startsWith("brake") && name !== "brakes") ||
        (matName === "metal_gray" && name.startsWith("wheel"))
      ) {
        obj.material = brakeDiscMat;
      } else if (matName === "rim_alloy" || name.startsWith("rim")) {
        obj.material = this.rimMaterial;
      } else if (matName === "glass_tinted" || matName === "glass_gray" || name === "glass") {
        obj.material = glassMat;
        obj.castShadow = false;
      } else if (matName === "drl_led" || name === "leds") {
        obj.material = drlMat;
      } else if (
        matName === "headlight_lens" ||
        matName === "projector_glass" ||
        name === "lights"
      ) {
        obj.material = headlightMat;
      } else if (
        name === "body" ||
        name === "body_addons" ||
        name === "mirror_caps" ||
        matName === "body_color"
      ) {
        obj.material = this.bodyMaterial;
      } else if (name === "plastic_gray" || name === "interior_light" || name === "wheel_liners") {
        obj.material = linerMat;
      }
    });
    this.garageStageTime = 0;

    // 分层挂载四轮滚动与前轮转向枢轴 + 方向盘联动
    const wheelNames = ["wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr"] as const;
    for (const wName of wheelNames) {
      const wheelObj = carModel.getObjectByName(wName);
      if (!wheelObj) continue;
      if (wName === "wheel_fl" || wName === "wheel_fr") {
        const parent = wheelObj.parent;
        if (parent) {
          const pivot = new THREE.Group();
          pivot.position.copy(wheelObj.position);
          wheelObj.position.set(0, 0, 0);
          parent.add(pivot);
          pivot.add(wheelObj);
          this.frontSteerPivots.push(pivot);
        }
      }
      this.wheelSpinNodes.push(wheelObj);
    }
    this.steeringWheelNode = carModel.getObjectByName("steering_wheel") ?? null;

    // 专属车尾赛事号牌
    const plate = document.createElement("canvas");
    plate.width = 384;
    plate.height = 96;
    const plateCtx = plate.getContext("2d");
    if (plateCtx && spec.plateCode && spec.platePos) {
      plateCtx.fillStyle = "#10161f";
      plateCtx.fillRect(0, 0, 384, 96);
      plateCtx.fillStyle = "#c1fc34";
      plateCtx.fillRect(0, 0, 16, 96);
      plateCtx.fillStyle = "white";
      plateCtx.textAlign = "center";
      plateCtx.font = "italic bold 64px Arial";
      plateCtx.fillText(spec.plateCode, 202, 72);
      const map = new THREE.CanvasTexture(plate);
      map.colorSpace = THREE.SRGBColorSpace;
      const panel = new THREE.Mesh(
        new THREE.PlaneGeometry(0.508, 0.127),
        new THREE.MeshStandardMaterial({ map, roughness: 0.58 }),
      );
      panel.position.set(spec.platePos[0], spec.platePos[1], spec.platePos[2]);
      panel.rotation.x = -0.09;
      this.carTiltGroup.add(panel);
      this.activePlateMesh = panel;
    }

    this.carTiltGroup.add(carModel);
    this.activeCarObject = carModel;
  }

  private mountFallbackCar(spec: HorizonVehicleModelSpec): void {
    this.clearActiveVehicle();
    const group = new THREE.Group();
    const isRally = spec.id === "gravel_rs";
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(1.96, isRally ? 0.64 : 0.54, isRally ? 4.14 : 4.54),
      this.bodyMaterial,
    );
    body.position.set(0, 0.52, 0);
    body.castShadow = true;
    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(1.52, isRally ? 0.54 : 0.42, isRally ? 2.15 : 1.82),
      new THREE.MeshPhysicalMaterial({ color: 0x0f172a, roughness: 0.1, metalness: 0.8 }),
    );
    cabin.position.set(0, isRally ? 1.06 : 0.95, isRally ? -0.18 : 0.12);
    cabin.castShadow = true;
    const tail = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.14, 0.1), this.tailLightMaterial);
    tail.position.set(0, 0.64, isRally ? 2.04 : 2.25);
    group.add(body, cabin, tail);
    this.carTiltGroup.add(group);
    this.activeCarObject = group;
  }

  public updateCarAppearance(paintHex: string, rimHex: string): void {
    const swatch = getPaintSwatch(paintHex);
    this.bodyMaterial.color.set(swatch.hex);
    this.bodyMaterial.metalness = swatch.metalness;
    this.bodyMaterial.roughness = swatch.roughness;
    this.rimMaterial.color.set(rimHex);
  }

  private buildTerrainAndWater(track: HorizonTrackData): void {
    const isCoastal = track.id === "tidal_coast";
    const size = isCoastal ? 1820 : 1650;
    const segs = 268;
    const geo = new THREE.PlaneGeometry(size, size, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const g = queryGround(x, z, undefined, track);
      const isBridge = track.isBridgeZone(g.roadInfo.sample.zone);
      const isTunnel = track.isTunnelZone(g.roadInfo.sample.zone);

      const y =
        isBridge && g.roadInfo.distance < 20
          ? -5.2
          : isTunnel && g.roadInfo.distance < track.guardrailOffset + 2.4
            ? g.roadInfo.roadY - 0.95
            : g.surface === "road"
              ? g.height - 0.75
              : g.surface === "water"
                ? -2.2
                : g.height;
      pos.setY(i, y);

      if (isCoastal) {
        if (y < 0.8) {
          // 潮间带深色湿礁岩与浅滩细沙
          c.setRGB(0.24, 0.29, 0.35);
        } else if (
          g.roadInfo.sample.zone === "cliff_climb" ||
          g.roadInfo.sample.zone === "twin_hairpins" ||
          y > 16
        ) {
          // 标志性白色层状石灰岩峭壁（带微妙沉积岩阶梯明暗与山顶草甸）
          const band = Math.sin(y * 1.15) * 0.045;
          if (y > 44) {
            c.setRGB(0.36 + band, 0.47 + band, 0.38);
          } else {
            c.setRGB(0.84 + band, 0.87 + band, 0.9 + band * 0.5);
          }
        } else if (
          g.roadInfo.sample.zone === "harbor" ||
          g.roadInfo.sample.zone === "harbor_return"
        ) {
          // 港口混凝土护岸与礁石基座
          c.setRGB(0.46, 0.5, 0.55);
        } else {
          // 海角草甸与浅灰海岸岩坡
          c.setRGB(0.56, 0.63, 0.56);
        }
      } else {
        if (y < 0.8) {
          c.setRGB(0.32, 0.3, 0.26);
        } else if (y > 32) {
          c.setRGB(0.36, 0.32, 0.35);
        } else if (g.roadInfo.sample.zone === "maple" || g.roadInfo.sample.zone === "hairpin") {
          c.setRGB(0.45, 0.34, 0.24);
        } else {
          c.setRGB(0.28, 0.36, 0.24);
        }
      }
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }

    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const detailTex = isCoastal ? createCoastalCliffDetailTexture() : createTerrainDetailTexture();
    const terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: detailTex,
      roughness: isCoastal ? 0.84 : 0.92,
      metalness: 0.04,
    });
    const terrain = new THREE.Mesh(geo, terrainMat);
    terrain.receiveShadow = true;
    this.worldGroup.add(terrain);

    // 水面（暮光湖暖青镜面 vs 潮汐海岸深蓝海浪面）
    const waterSize = isCoastal ? 2400 : 1500;
    const lakeGeo = new THREE.PlaneGeometry(waterSize, waterSize);
    lakeGeo.rotateX(-Math.PI / 2);
    const ripples = document.createElement("canvas");
    ripples.width = 256;
    ripples.height = 256;
    const ctx = ripples.getContext("2d");
    const rand = mulberry32(isCoastal ? 91 : 47);
    if (ctx) {
      ctx.fillStyle = "#8080ff";
      ctx.fillRect(0, 0, 256, 256);
      for (let k = 0; k < 5400; k++) {
        ctx.fillStyle = `rgb(128,${100 + Math.floor(rand() * 56)},255)`;
        ctx.fillRect(rand() * 256, rand() * 256, rand() * (isCoastal ? 26 : 21), 1);
      }
    }
    this.water = new THREE.CanvasTexture(ripples);
    this.water.wrapS = this.water.wrapT = THREE.RepeatWrapping;
    this.water.repeat.set(isCoastal ? 34 : 20, isCoastal ? 64 : 44);
    const lakeMat = new THREE.MeshStandardMaterial({
      color: isCoastal ? 0x124e78 : 0x397493,
      normalMap: this.water,
      normalScale: new THREE.Vector2(isCoastal ? 0.28 : 0.19, isCoastal ? 0.28 : 0.19),
      roughness: isCoastal ? 0.14 : 0.1,
      metalness: isCoastal ? 0.54 : 0.48,
      envMapIntensity: isCoastal ? 1.22 : 1.05,
    });
    const lake = new THREE.Mesh(lakeGeo, lakeMat);
    lake.position.y = track.waterLevel;
    lake.receiveShadow = true;
    this.worldGroup.add(lake);
  }

  private buildHighwayAndStructures(track: HorizonTrackData): void {
    const isCoastal = track.id === "tidal_coast";
    const samples = track.samples;
    const n = samples.length;
    const halfW = track.roadHalfWidth;
    const railOff = track.guardrailOffset;

    const roadPos: number[] = [];
    const roadUv: number[] = [];
    const roadIdx: number[] = [];

    const leftRailPos: number[] = [];
    const rightRailPos: number[] = [];
    const railIdx: number[] = [];

    for (let i = 0; i <= n; i++) {
      const s = getRoadSampleAt(i, track);
      const dist = i === n ? track.totalLength : s.dist;
      const v = dist / 16;
      const sinBank = Math.sin(s.bank);

      const lx = s.x - s.nx * halfW;
      const ly = s.y - halfW * sinBank + 0.04;
      const lz = s.z - s.nz * halfW;

      const rx = s.x + s.nx * halfW;
      const ry = s.y + halfW * sinBank + 0.04;
      const rz = s.z + s.nz * halfW;

      roadPos.push(lx, ly, lz, rx, ry, rz);
      roadUv.push(0, v, 1, v);

      const glx = s.x - s.nx * railOff;
      const gly = s.y - railOff * sinBank;
      const glz = s.z - s.nz * railOff;

      const grx = s.x + s.nx * railOff;
      const gry = s.y + railOff * sinBank;
      const grz = s.z + s.nz * railOff;

      for (let fold = 0; fold < 5; fold++) {
        const inset = fold % 2 ? 0.105 : 0;
        const level = 0.44 + 0.108 * fold;
        leftRailPos.push(glx + s.nx * inset, gly + level, glz + s.nz * inset);
        rightRailPos.push(grx - s.nx * inset, gry + level, grz - s.nz * inset);
        if (i < n && fold < 4) {
          const k = i * 5 + fold;
          railIdx.push(k, k + 1, k + 5, k + 1, k + 6, k + 5);
        }
      }

      if (i < n) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        roadIdx.push(a, b, c, b, d, c);
      }
    }

    const roadGeo = new THREE.BufferGeometry();
    roadGeo.setAttribute("position", new THREE.Float32BufferAttribute(roadPos, 3));
    roadGeo.setAttribute("uv", new THREE.Float32BufferAttribute(roadUv, 2));
    roadGeo.setIndex(roadIdx);
    roadGeo.computeVertexNormals();

    const roadMat = new THREE.MeshStandardMaterial({
      map: this.asphaltMaps.map,
      normalMap: this.asphaltMaps.normalMap,
      normalScale: new THREE.Vector2(0.34, 0.34),
      roughnessMap: this.asphaltMaps.roughnessMap,
      roughness: 0.72,
      metalness: 0.14,
      envMapIntensity: 0.9,
    });
    const roadMesh = new THREE.Mesh(roadGeo, roadMat);
    roadMesh.receiveShadow = true;
    this.worldGroup.add(roadMesh);

    // 连续路肩与弯心红白/蓝白路缘石
    const verge: number[] = [];
    const colors: number[] = [];
    const edgePoint = (i: number, offset: number, drop: number) => {
      const s = getRoadSampleAt(i, track);
      return [
        s.x + s.nx * offset,
        s.y + offset * Math.sin(s.bank) + 0.034 - drop,
        s.z + s.nz * offset,
      ];
    };
    const curbPrimary = isCoastal ? 0x0284c7 : 0xc44532;
    const curbSecondary = isCoastal ? 0xf8fafc : 0xebe1c9;
    const shoulderBase = isCoastal ? 0x9aa6b2 : 0x827c6c;
    const outerSlope = isCoastal ? 0xcbd5e1 : 0x6a6747;

    for (let i = 0; i < n; i++) {
      const s = getRoadSampleAt(i, track);
      const curb = track.hasCurbZone(s.zone);
      const isBridge = track.isBridgeZone(s.zone);
      for (const side of [-1, 1]) {
        for (let strip = 0; strip < (isBridge ? 1 : 2); strip++) {
          const inner = strip ? railOff + 0.4 : halfW;
          const outer = strip ? railOff + 3.5 : railOff + 0.4;
          const drop = strip ? 2 : 0;
          const a = edgePoint(i, inner * side, 0);
          const b = edgePoint(i, outer * side, drop);
          const c = edgePoint(i + 1, inner * side, 0);
          const d = edgePoint(i + 1, outer * side, drop);
          verge.push(...a, ...b, ...c, ...b, ...d, ...c);
          const col = new THREE.Color(
            strip ? outerSlope : curb ? (i % 2 ? curbPrimary : curbSecondary) : shoulderBase,
          );
          for (let k = 0; k < 6; k++) colors.push(col.r, col.g, col.b);
        }
      }
    }
    const edgeGeo = new THREE.BufferGeometry();
    edgeGeo.setAttribute("position", new THREE.Float32BufferAttribute(verge, 3));
    edgeGeo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    edgeGeo.computeVertexNormals();
    const edge = new THREE.Mesh(
      edgeGeo,
      new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
    );
    edge.receiveShadow = true;
    this.worldGroup.add(edge);

    // 起跑黑白方格发车线
    const grid = new THREE.Group();
    const start = getRoadSampleAt(2, track);
    grid.position.set(start.x, start.y + 0.049, start.z);
    grid.rotation.set(start.pitch, yawFromTangent(start.tx, start.tz), start.bank, "YXZ");
    const tile = new THREE.PlaneGeometry(halfW / 16, 0.49);
    const line = new THREE.InstancedMesh(tile, new THREE.MeshLambertMaterial(), 96);
    for (let i = 0; i < 96; i++) {
      const row = Math.floor(i / 32);
      line.setMatrixAt(
        i,
        new THREE.Matrix4()
          .makeRotationX(-Math.PI / 2)
          .setPosition((((i % 32) - 15.5) * halfW) / 16, 0, row * 0.49 - 3.3),
      );
      line.setColorAt(i, new THREE.Color((i + row) % 2 ? 0xf4f1e4 : 0x191c23));
    }
    line.receiveShadow = true;
    grid.add(line);
    this.worldGroup.add(grid);

    // 金属防撞护栏带
    const railMat = new THREE.MeshStandardMaterial({
      color: isCoastal ? 0xe2e8f0 : 0xcbd5e1,
      metalness: 0.78,
      roughness: 0.34,
      side: THREE.DoubleSide,
    });
    for (const rPos of [leftRailPos, rightRailPos]) {
      const rGeo = new THREE.BufferGeometry();
      rGeo.setAttribute("position", new THREE.Float32BufferAttribute(rPos, 3));
      rGeo.setIndex(railIdx);
      const folded = rGeo.toNonIndexed();
      folded.computeVertexNormals();
      const railMesh = new THREE.Mesh(folded, railMat);
      railMesh.castShadow = true;
      railMesh.receiveShadow = true;
      this.worldGroup.add(railMesh);
    }

    // 护栏立柱 + 高可见反光片
    const postCount = n * 2;
    const postGeo = new THREE.BoxGeometry(0.14, 0.96, 0.14);
    const postMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      metalness: 0.7,
      roughness: 0.45,
    });
    const postInst = new THREE.InstancedMesh(postGeo, postMat, postCount);
    postInst.castShadow = true;

    const reflectorGeo = new THREE.BoxGeometry(0.18, 0.18, 0.12);
    const reflectorMat = new THREE.MeshStandardMaterial({
      color: isCoastal ? 0x38f2ff : 0xff6b2b,
      emissive: isCoastal ? 0x0ea5e9 : 0xff5a1f,
      emissiveIntensity: 2.2,
    });
    const reflectorInst = new THREE.InstancedMesh(reflectorGeo, reflectorMat, postCount);

    const dummy = new THREE.Object3D();
    let pIdx = 0;
    for (let i = 0; i < n; i++) {
      const s = getRoadSampleAt(i, track);
      const yaw = yawFromTangent(s.tx, s.tz);
      const sinBank = Math.sin(s.bank);
      for (const side of [-1, 1]) {
        const px = s.x + s.nx * side * (railOff + 0.08);
        const py = s.y + side * railOff * sinBank;
        const pz = s.z + s.nz * side * (railOff + 0.08);
        dummy.position.set(px, py + 0.45, pz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        postInst.setMatrixAt(pIdx, dummy.matrix);

        dummy.position.set(
          s.x + s.nx * side * (railOff - 0.06),
          py + 0.76,
          s.z + s.nz * side * (railOff - 0.06),
        );
        dummy.updateMatrix();
        reflectorInst.setMatrixAt(pIdx, dummy.matrix);
        pIdx += 1;
      }
    }
    postInst.count = pIdx;
    reflectorInst.count = pIdx;
    postInst.instanceMatrix.needsUpdate = true;
    reflectorInst.instanceMatrix.needsUpdate = true;
    this.worldGroup.add(postInst, reflectorInst);

    // 赛事刀旗
    const bannerTex = createRaceBannerTexture(isCoastal);
    const bannerMat = new THREE.MeshStandardMaterial({
      map: bannerTex,
      roughness: 0.45,
      side: THREE.DoubleSide,
    });
    const bannerGeo = new THREE.PlaneGeometry(1.35, 4.4);
    const flagPoleGeo = new THREE.CylinderGeometry(0.06, 0.08, 5.1, 6);
    const poleMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      metalness: 0.6,
      roughness: 0.4,
    });

    for (let i = 0; i < n; i += i < 18 ? 2 : 9) {
      const s = getRoadSampleAt(i, track);
      if (track.isTunnelZone(s.zone) || track.isBridgeZone(s.zone)) continue;
      if (isCoastal && i < 14) continue; // 潮汐海岸起点为港口维修棚钢架区
      const yaw = yawFromTangent(s.tx, s.tz);
      const sinBank = Math.sin(s.bank);
      for (const side of i < 18 ? [-1, 1] : [i % 2 ? 1 : -1]) {
        if (i === 2 || i === 0 || (i === 4 && side === 1)) continue;
        const bx = s.x + s.nx * side * (railOff + 1.8);
        const by = s.y + side * railOff * sinBank;
        const bz = s.z + s.nz * side * (railOff + 1.8);

        const pole = new THREE.Mesh(flagPoleGeo, poleMat);
        pole.position.set(bx, by + 2.55, bz);
        pole.castShadow = true;
        this.worldGroup.add(pole);

        const flag = new THREE.Mesh(bannerGeo, bannerMat);
        flag.position.set(bx - s.nx * side * 0.72, by + 2.85, bz - s.nz * side * 0.72);
        flag.rotation.y = yaw + side * 0.2;
        flag.castShadow = true;
        this.worldGroup.add(flag);
      }
    }

    // 沿实际弧长放置 100m / 50m / 弯心方向刹车距离牌（低画质下依然高亮易认）
    const signs = new Map<string, THREE.MeshBasicMaterial>();
    const signGeo = new THREE.PlaneGeometry(2.2, 1.28);
    for (const index of track.brakeSignIndices) {
      const bend = getRoadSampleAt(index, track);
      const side = bend.curvature > 0 ? -1 : 1;
      for (const meters of [100, 50, 0]) {
        const text = meters ? String(meters) : side > 0 ? "❮❮" : "❯❯";
        if (!signs.has(text)) {
          const canvas = document.createElement("canvas");
          canvas.width = 256;
          canvas.height = 144;
          const ctx = canvas.getContext("2d");
          if (!ctx) continue;
          ctx.fillStyle = "#121d28";
          ctx.fillRect(0, 0, 256, 144);
          ctx.strokeStyle = meters ? "rgba(255,255,255,0.35)" : "#c1fc34";
          ctx.lineWidth = 8;
          ctx.strokeRect(4, 4, 248, 136);
          ctx.fillStyle = meters ? "#ffffff" : "#dcff40";
          ctx.font = "italic 900 96px Arial,sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(text, 128, 106);
          const tex = new THREE.CanvasTexture(canvas);
          tex.colorSpace = THREE.SRGBColorSpace;
          signs.set(text, new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
        }
        let j = index;
        while (j > 0 && bend.dist - getRoadSampleAt(j, track).dist < meters) j--;
        const at = getRoadSampleAt(j, track);
        const offset = side * (railOff + 1.05);
        const board = new THREE.Mesh(signGeo, signs.get(text));
        board.position.set(
          at.x + at.nx * offset,
          at.y + 1.51 + offset * Math.sin(at.bank),
          at.z + at.nz * offset,
        );
        board.rotation.y = yawFromTangent(at.tx, at.tz) - side * 0.16;
        this.worldGroup.add(board);
      }
    }

    // 大桥桥墩 & 隧道（暮光湖柱廊隧道 vs 潮汐海岸渐亮海蚀白岩拱洞）
    const concreteMat = new THREE.MeshStandardMaterial({
      color: isCoastal ? 0xdbe3ec : 0x475569,
      roughness: 0.74,
    });
    const tunnelRoofMat = new THREE.MeshStandardMaterial({
      color: isCoastal ? 0x64748b : 0x262e3d,
      roughness: 0.85,
      side: THREE.DoubleSide,
    });
    const warmLampMat = new THREE.MeshStandardMaterial({
      color: 0xffd28a,
      emissive: 0xffa63d,
      emissiveIntensity: 3.5,
    });
    const tunnelEdgeGlowMat = new THREE.MeshBasicMaterial({
      color: isCoastal ? 0x38f2ff : 0xffbe55,
      toneMapped: false,
    });

    const bridgePierGeo = new THREE.BoxGeometry(3.1, 22, 3.1);
    const bridgeDeckSkirtGeo = new THREE.BoxGeometry(halfW * 2 + 3.4, 1.35, 10.5);
    const tunnelColGeo = new THREE.BoxGeometry(1.2, 8.6, 1.4);
    const tunnelSlabGeo = new THREE.BoxGeometry(halfW * 2 + 5.2, 1.3, 11.8);
    const tunnelLightGeo = new THREE.BoxGeometry(5.8, 0.24, 0.6);
    const edgeStripGeo = new THREE.BoxGeometry(0.24, 0.16, 10.2);

    // 预统计隧道区间首尾索引，以在潮汐海岸实现“出口提前渐亮”速度感
    let tunnelFirst = -1;
    let tunnelLast = -1;
    for (let i = 0; i < n; i++) {
      if (track.isTunnelZone(getRoadSampleAt(i, track).zone)) {
        if (tunnelFirst < 0) tunnelFirst = i;
        tunnelLast = i;
      }
    }

    for (let i = 0; i < n; i++) {
      const s = getRoadSampleAt(i, track);
      const yaw = yawFromTangent(s.tx, s.tz);

      if (track.isBridgeZone(s.zone)) {
        if (i % 2 === 0) {
          const deckBeam = new THREE.Mesh(bridgeDeckSkirtGeo, concreteMat);
          deckBeam.position.set(s.x, s.y - 0.78, s.z);
          deckBeam.rotation.set(s.pitch, yaw, s.bank, "YXZ");
          this.worldGroup.add(deckBeam);
        }
        if (i % 6 === 0) {
          const pier = new THREE.Mesh(bridgePierGeo, concreteMat);
          pier.position.set(s.x, s.y - 11.2, s.z);
          pier.rotation.y = yaw;
          pier.castShadow = true;
          this.worldGroup.add(pier);

          for (const side of [-1, 1]) {
            const lx = s.x + s.nx * side * (railOff + 0.5);
            const lz = s.z + s.nz * side * (railOff + 0.5);
            const lampPost = new THREE.Mesh(flagPoleGeo, poleMat);
            lampPost.position.set(lx, s.y + 2.6, lz);
            const bulb = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.22, 0.4), warmLampMat);
            bulb.position.set(
              s.x + s.nx * side * (railOff - 0.1),
              s.y + 5.2,
              s.z + s.nz * side * (railOff - 0.1),
            );
            bulb.rotation.y = yaw;
            this.worldGroup.add(lampPost, bulb);
          }
        }
      }

      if (track.isTunnelZone(s.zone) && i % 2 === 0) {
        const g = new THREE.Group();
        g.position.set(s.x, s.y, s.z);
        g.rotation.set(s.pitch, yaw, 0, "YXZ");

        const span = Math.max(1, tunnelLast - tunnelFirst);
        const tunnelProg = Math.max(0, Math.min(1, (i - tunnelFirst) / span));
        // 出口前最后 32% 提前渐亮（洞口天光涌入感）
        const exitBoost = isCoastal ? Math.max(0, (tunnelProg - 0.68) / 0.32) : 0;

        const leftCol = new THREE.Mesh(tunnelColGeo, concreteMat);
        leftCol.position.set(-(railOff + 1.15), 4.3, 0);
        leftCol.castShadow = true;
        const rightCol = new THREE.Mesh(tunnelColGeo, concreteMat);
        rightCol.position.set(railOff + 1.15, 4.3, 0);
        rightCol.castShadow = true;

        const roof = new THREE.Mesh(tunnelSlabGeo, tunnelRoofMat);
        roof.position.set(0, 8.75, 0);
        roof.castShadow = true;

        const lampMat =
          exitBoost > 0.05
            ? new THREE.MeshStandardMaterial({
                color: 0xfff9eb,
                emissive: 0xffe9b8,
                emissiveIntensity: 3.6 + exitBoost * 4.8,
              })
            : warmLampMat;
        const lamp = new THREE.Mesh(tunnelLightGeo, lampMat);
        lamp.position.set(0, 7.95, 0);

        // 双侧低位导光车道边线（即使在低画质关闭阴影时也能一眼看清隧道弯道边缘）
        const leftGuide = new THREE.Mesh(edgeStripGeo, tunnelEdgeGlowMat);
        leftGuide.position.set(-(halfW + 0.25), 0.18, 0);
        const rightGuide = new THREE.Mesh(edgeStripGeo, tunnelEdgeGlowMat);
        rightGuide.position.set(halfW + 0.25, 0.18, 0);

        g.add(leftCol, rightCol, roof, lamp, leftGuide, rightGuide);

        if (isCoastal) {
          // 海蚀拱洞斜撑岩拱肋条（保证净空 > 8.2m 绝不侵入行车或跟车相机空间）
          const haunchGeo = new THREE.BoxGeometry(2.8, 1.1, 11.4);
          const lh = new THREE.Mesh(haunchGeo, tunnelRoofMat);
          lh.position.set(-(railOff - 0.2), 7.8, 0);
          lh.rotation.z = 0.48;
          const rh = new THREE.Mesh(haunchGeo, tunnelRoofMat);
          rh.position.set(railOff - 0.2, 7.8, 0);
          rh.rotation.z = -0.48;
          g.add(lh, rh);
        }

        this.worldGroup.add(g);
      }
    }

    // 起点/终点赛事龙门架
    const s0 = getRoadSampleAt(0, track);
    const gantry = new THREE.Group();
    gantry.position.set(s0.x, s0.y, s0.z);
    gantry.rotation.y = yawFromTangent(s0.tx, s0.tz);
    const gPostGeo = new THREE.BoxGeometry(1.1, 9.5, 1.1);
    const gLeft = new THREE.Mesh(gPostGeo, poleMat);
    gLeft.position.set(-(railOff + 0.8), 4.75, 0);
    gLeft.castShadow = true;
    const gRight = new THREE.Mesh(gPostGeo, poleMat);
    gRight.position.set(railOff + 0.8, 4.75, 0);
    gRight.castShadow = true;
    const gHeader = new THREE.Mesh(
      new THREE.BoxGeometry(railOff * 2 + 2.8, 1.65, 1.2),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4, metalness: 0.6 }),
    );
    gHeader.position.set(0, 9.1, 0);
    gHeader.castShadow = true;
    const gStripe = new THREE.Mesh(
      new THREE.BoxGeometry(railOff * 2 + 2.2, 0.28, 1.32),
      new THREE.MeshStandardMaterial({
        color: 0xc1fc34,
        emissive: 0xc1fc34,
        emissiveIntensity: 2.0,
      }),
    );
    gStripe.position.set(0, 8.35, 0);
    gantry.add(gLeft, gRight, gHeader, gStripe);
    this.worldGroup.add(gantry);

    // 激光测速门
    const trapBeamMat = new THREE.MeshStandardMaterial({
      color: 0x38f2ff,
      emissive: 0x38f2ff,
      emissiveIntensity: 2.6,
    });
    for (const trap of track.speedTraps) {
      const tg = new THREE.Group();
      tg.position.set(trap.x, trap.y, trap.z);
      tg.rotation.y = yawFromTangent(trap.tx, trap.tz);
      const trapHalfW = trap.width * 0.5;
      const lp = new THREE.Mesh(new THREE.BoxGeometry(0.6, 8.5, 0.6), poleMat);
      lp.position.set(-trapHalfW, 4.25, 0);
      const rp = new THREE.Mesh(new THREE.BoxGeometry(0.6, 8.5, 0.6), poleMat);
      rp.position.set(trapHalfW, 4.25, 0);
      const bar = new THREE.Mesh(new THREE.BoxGeometry(trap.width + 1.2, 0.45, 0.6), trapBeamMat);
      bar.position.set(0, 8.4, 0);
      tg.add(lp, rp, bar);
      this.worldGroup.add(tg);
    }
  }

  /**
   * 02 潮汐海岸专属大型地标建筑群（令高速驾驶时仅凭地标即可提前预判每一个弯角）：
   * 1. 港口起点开放式钢构维修棚 + 码头集装箱堆场 + 双座港口龙门吊
   * 2. 白崖爬坡段内侧层状石灰岩崖壁岩柱
   * 3. 潮汐跨海长桥双座 48m H 型斜拉索主塔与扇形钢索
   * 4. 红白条纹海角灯塔（矗立在跨海长桥正前方岬角，夜间/晨雾旋转灯束指引航向）
   */
  private buildTidalCoastLandmarks(track: HorizonTrackData): void {
    const railOff = track.guardrailOffset;
    const steelDarkMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      metalness: 0.68,
      roughness: 0.38,
    });
    const steelLightMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      metalness: 0.45,
      roughness: 0.42,
    });
    const craneOrangeMat = new THREE.MeshStandardMaterial({
      color: 0xea580c,
      metalness: 0.35,
      roughness: 0.45,
    });
    const pitLightMat = new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      toneMapped: false,
    });

    // 1. 港口起点维修棚（覆盖发车区 samples 1..11，高净空通透钢桁架顶棚）
    for (let idx = 2; idx <= 12; idx += 2) {
      const s = getRoadSampleAt(idx, track);
      const yaw = yawFromTangent(s.tx, s.tz);
      const bay = new THREE.Group();
      bay.position.set(s.x, s.y, s.z);
      bay.rotation.y = yaw;

      const colL = new THREE.Mesh(new THREE.BoxGeometry(0.65, 7.6, 0.65), steelDarkMat);
      colL.position.set(-(railOff + 2.4), 3.8, 0);
      colL.castShadow = true;
      const colR = new THREE.Mesh(new THREE.BoxGeometry(0.65, 7.6, 0.65), steelDarkMat);
      colR.position.set(railOff + 2.4, 3.8, 0);
      colR.castShadow = true;

      const truss = new THREE.Mesh(
        new THREE.BoxGeometry((railOff + 2.8) * 2, 0.65, 9.6),
        steelLightMat,
      );
      truss.position.set(0, 7.75, 0);
      truss.castShadow = true;

      const strip = new THREE.Mesh(new THREE.BoxGeometry(railOff * 1.4, 0.14, 0.45), pitLightMat);
      strip.position.set(0, 7.36, 0);

      bay.add(colL, colR, truss, strip);
      this.worldGroup.add(bay);
    }

    // 港口集装箱堆场点缀 + 双座巨型集装箱岸桥龙门吊
    const containerColors = [0x0284c7, 0xea580c, 0x0d9488, 0x334155];
    const boxGeo = new THREE.BoxGeometry(12.2, 2.7, 2.6);
    for (let cIdx = 0; cIdx < 8; cIdx++) {
      const s = getRoadSampleAt(6 + cIdx * 3, track);
      const cMat = new THREE.MeshStandardMaterial({
        color: containerColors[cIdx % containerColors.length] ?? 0x0284c7,
        roughness: 0.58,
        metalness: 0.3,
      });
      const side = 1; // 码头陆侧堆场
      const off = railOff + 10.5 + (cIdx % 2) * 3.4;
      const box = new THREE.Mesh(boxGeo, cMat);
      box.position.set(s.x + s.nx * side * off, s.y + 1.35, s.z + s.nz * side * off);
      box.rotation.y = yawFromTangent(s.tx, s.tz);
      box.castShadow = true;
      this.worldGroup.add(box);
    }

    for (const cranePos of track.harborCranes ?? []) {
      const crane = new THREE.Group();
      crane.position.set(cranePos.x, cranePos.y, cranePos.z);
      crane.rotation.y = cranePos.yaw;
      const legGeo = new THREE.BoxGeometry(1.4, 28, 1.4);
      for (const lx of [-7, 7]) {
        for (const lz of [-4.5, 4.5]) {
          const leg = new THREE.Mesh(legGeo, craneOrangeMat);
          leg.position.set(lx, 14, lz);
          leg.castShadow = true;
          crane.add(leg);
        }
      }
      const boom = new THREE.Mesh(new THREE.BoxGeometry(18, 2.1, 46), craneOrangeMat);
      boom.position.set(0, 27.5, 10);
      boom.castShadow = true;
      const topMast = new THREE.Mesh(new THREE.BoxGeometry(15, 7.5, 2.2), steelLightMat);
      topMast.position.set(0, 32, 0);
      crane.add(boom, topMast);
      this.worldGroup.add(crane);
    }

    // 2. 白崖爬坡段内侧层状白岩峭壁块（置于内侧护栏 7m 以外，绝不干涉跟车视角）
    const limestoneMat = new THREE.MeshStandardMaterial({
      color: 0xe6ecf2,
      roughness: 0.88,
      metalness: 0.02,
      flatShading: true,
    });
    const cliffRockGeo = new THREE.DodecahedronGeometry(1, 0);
    const rand = mulberry32(20261215);
    for (let i = 0; i < track.samples.length; i += 4) {
      const s = getRoadSampleAt(i, track);
      if (s.zone !== "cliff_climb" && s.zone !== "twin_hairpins") continue;
      const off = railOff + 9.5 + rand() * 8;
      const rx = s.x + s.nx * off;
      const rz = s.z + s.nz * off;
      if (queryClosestRoad(rx, rz, i, track).distance < railOff + 6.5) continue;
      const rock = new THREE.Mesh(cliffRockGeo, limestoneMat);
      const sx = 5.5 + rand() * 5.5;
      const sy = 7.5 + rand() * 11;
      const sz = 5.5 + rand() * 5.5;
      rock.scale.set(sx, sy, sz);
      rock.position.set(rx, s.y + sy * 0.42, rz);
      rock.rotation.set(rand() * 0.25, rand() * Math.PI, rand() * 0.25);
      rock.castShadow = true;
      rock.receiveShadow = true;
      this.worldGroup.add(rock);
    }

    // 3. 潮汐跨海长桥双座 48m H 型斜拉索主塔与扇形斜拉钢索
    const bridgeSamples: number[] = [];
    for (let i = 0; i < track.samples.length; i++) {
      if (track.isBridgeZone(getRoadSampleAt(i, track).zone)) bridgeSamples.push(i);
    }
    if (bridgeSamples.length > 20) {
      const towerIndices = [
        bridgeSamples[Math.floor(bridgeSamples.length * 0.28)] ?? bridgeSamples[0] ?? 0,
        bridgeSamples[Math.floor(bridgeSamples.length * 0.72)] ?? bridgeSamples[0] ?? 0,
      ];
      const pylonMat = new THREE.MeshStandardMaterial({
        color: 0xf1f5f9,
        roughness: 0.45,
        metalness: 0.15,
      });
      const cableMat = new THREE.LineBasicMaterial({
        color: 0xdbeafe,
        transparent: true,
        opacity: 0.78,
      });

      for (const tIdx of towerIndices) {
        const ts = getRoadSampleAt(tIdx, track);
        const yaw = yawFromTangent(ts.tx, ts.tz);
        const tower = new THREE.Group();
        tower.position.set(ts.x, ts.y, ts.z);
        tower.rotation.y = yaw;

        const pylonSpan = railOff + 2.2;
        const pylonGeo = new THREE.BoxGeometry(2.4, 54, 2.8);
        const pL = new THREE.Mesh(pylonGeo, pylonMat);
        pL.position.set(-pylonSpan, 18, 0);
        pL.castShadow = true;
        const pR = new THREE.Mesh(pylonGeo, pylonMat);
        pR.position.set(pylonSpan, 18, 0);
        pR.castShadow = true;

        const crossUpper = new THREE.Mesh(
          new THREE.BoxGeometry(pylonSpan * 2 + 2.4, 2.2, 2.4),
          pylonMat,
        );
        crossUpper.position.set(0, 36, 0);
        crossUpper.castShadow = true;

        const crossMid = new THREE.Mesh(
          new THREE.BoxGeometry(pylonSpan * 2 + 2.4, 1.8, 2.2),
          pylonMat,
        );
        crossMid.position.set(0, 22, 0);

        // 塔顶红色航空障碍警示灯
        const beaconMat = new THREE.MeshBasicMaterial({ color: 0xff3b5c, toneMapped: false });
        for (const side of [-1, 1]) {
          const light = new THREE.Mesh(new THREE.SphereGeometry(0.48, 8, 8), beaconMat);
          light.position.set(side * pylonSpan, 45.4, 0);
          tower.add(light);
        }

        // 双侧扇形斜拉钢索连接桥面与索塔顶端
        const cablePts: number[] = [];
        for (const side of [-1, 1]) {
          for (const dSpan of [-56, -42, -28, -14, 14, 28, 42, 56]) {
            const topY = 39 + (Math.abs(dSpan) / 56) * 4.5;
            cablePts.push(side * pylonSpan, topY, 0, side * (railOff + 0.6), 0.8, dSpan);
          }
        }
        const cableGeo = new THREE.BufferGeometry();
        cableGeo.setAttribute("position", new THREE.Float32BufferAttribute(cablePts, 3));
        const cables = new THREE.LineSegments(cableGeo, cableMat);

        tower.add(pL, pR, crossUpper, crossMid, cables);
        this.worldGroup.add(tower);
      }
    }

    // 4. 海角红白灯塔（位于跨海长桥正前方视觉终点）
    if (track.lighthouseSpot) {
      const lh = new THREE.Group();
      const g = queryGround(track.lighthouseSpot.x, track.lighthouseSpot.z, undefined, track);
      const baseY = Math.max(track.lighthouseSpot.y, g.height - 0.3);
      lh.position.set(track.lighthouseSpot.x, baseY, track.lighthouseSpot.z);

      const redMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.48 });
      const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.45 });

      // 6 层红白相间锥形塔身（总高约 30 米，远在跨海桥入口即可清晰辨认！）
      for (let tierIdx = 0; tierIdx < 6; tierIdx++) {
        const rBottom = 3.9 - tierIdx * 0.34;
        const rTop = 3.9 - (tierIdx + 1) * 0.34;
        const seg = new THREE.Mesh(
          new THREE.CylinderGeometry(rTop, rBottom, 4.4, 20),
          tierIdx % 2 === 0 ? whiteMat : redMat,
        );
        seg.position.y = 2.2 + tierIdx * 4.4;
        seg.castShadow = true;
        lh.add(seg);
      }

      // 观景平台、玻璃灯室与圆锥红顶
      const gallery = new THREE.Mesh(new THREE.CylinderGeometry(2.8, 2.5, 0.7, 20), steelDarkMat);
      gallery.position.y = 26.7;
      const lantern = new THREE.Mesh(
        new THREE.CylinderGeometry(1.85, 1.85, 3.2, 16),
        new THREE.MeshBasicMaterial({ color: 0xfff8d6, toneMapped: false }),
      );
      lantern.position.y = 28.6;
      const dome = new THREE.Mesh(new THREE.ConeGeometry(2.35, 2.4, 20), redMat);
      dome.position.y = 31.3;

      // 守塔人白墙红顶小屋
      const cottage = new THREE.Mesh(new THREE.BoxGeometry(8.5, 4.2, 6.2), whiteMat);
      cottage.position.set(6.5, 2.1, 2.5);
      cottage.castShadow = true;
      const cottageRoof = new THREE.Mesh(new THREE.ConeGeometry(6.2, 2.4, 4), redMat);
      cottageRoof.position.set(6.5, 5.4, 2.5);
      cottageRoof.rotation.y = Math.PI * 0.25;

      // 柔和晨雾旋转航标光束
      const beamPivot = new THREE.Group();
      beamPivot.position.y = 28.6;
      const beamConeGeo = new THREE.ConeGeometry(7.5, 76, 16, 1, true);
      beamConeGeo.translate(0, -38, 0);
      beamConeGeo.rotateX(-Math.PI / 2);
      const beamMat = new THREE.MeshBasicMaterial({
        color: 0xfff4c2,
        transparent: true,
        opacity: 0.16,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const beamA = new THREE.Mesh(beamConeGeo, beamMat);
      const beamB = new THREE.Mesh(beamConeGeo, beamMat);
      beamB.rotation.y = Math.PI;
      beamPivot.add(beamA, beamB);
      this.lighthouseBeacon = beamPivot;

      lh.add(gallery, lantern, dome, cottage, cottageRoof, beamPivot);
      this.worldGroup.add(lh);
    }
  }

  /** 高密度 InstancedMesh 分区植被（暮光湖红叶秋林 vs 潮汐海岸海风翠柏与海崖灌丛） */
  private buildInstancedForest(track: HorizonTrackData): void {
    const isCoastal = track.id === "tidal_coast";
    const rand = mulberry32(isCoastal ? 20261228 : 20261214);
    const primaryTreeTex = isCoastal ? createCoastalPineTexture() : createPineTreeTexture();
    const secondaryTreeTex = isCoastal ? createCoastalScrubTexture() : createAutumnMapleTexture();
    const shrubTex = isCoastal ? createCoastalScrubTexture() : createShrubTexture();

    const makeFoliageMat = (tex: THREE.CanvasTexture) =>
      new THREE.MeshLambertMaterial({
        map: tex,
        alphaTest: 0.34,
        emissiveMap: tex,
        emissive: 0x808080,
        side: THREE.DoubleSide,
      });

    const pineGeo = createCrossedCardGeometry(isCoastal ? 11.5 : 13, isCoastal ? 14.5 : 17);
    const mapleGeo = createCrossedCardGeometry(isCoastal ? 9.5 : 15.5, isCoastal ? 7.5 : 12);
    const shrubGeo = createCrossedCardGeometry(6.4, 2.55);

    const pineMatrices: THREE.Matrix4[] = [];
    const mapleMatrices: THREE.Matrix4[] = [];
    const shrubMatrices: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();
    const railOff = track.guardrailOffset;

    for (let i = 0; i < track.samples.length; i++) {
      const s = getRoadSampleAt(i, track);
      if (track.isBridgeZone(s.zone) || track.isTunnelZone(s.zone)) continue;
      if (isCoastal && s.zone === "harbor" && i < 20) continue;

      for (const side of [-1, 1]) {
        // 留出开阔湖景或海景视野侧
        if (!isCoastal && side === 1 && (s.zone === "lakeside" || s.zone === "peak")) continue;
        if (isCoastal && side === -1 && (s.zone === "cliff_climb" || s.zone === "lighthouse_bay"))
          continue;

        const probeX = s.x + s.nx * side * 24;
        const probeZ = s.z + s.nz * side * 24;
        const gProbe = queryGround(probeX, probeZ, i, track);
        if (gProbe.surface === "water") continue;

        if (rand() < (isCoastal ? 0.65 : 0.72)) {
          const off = railOff + 3.4 + rand() * 5.5;
          const sx = s.x + s.nx * side * off;
          const sz = s.z + s.nz * side * off;
          const g = queryGround(sx, sz, i, track);
          if (g.surface !== "water") {
            dummy.position.set(sx, g.height - 0.15, sz);
            dummy.rotation.set(0, rand() * Math.PI * 2, 0);
            const sc = 0.75 + rand() * 0.65;
            dummy.scale.set(sc, sc, sc);
            dummy.updateMatrix();
            shrubMatrices.push(dummy.matrix.clone());
          }
        }

        const treeCount =
          !isCoastal && (s.zone === "maple" || s.zone === "valley") ? 3 : isCoastal ? 1 : 2;
        for (let t = 0; t < treeCount; t++) {
          if (rand() > (isCoastal ? 0.56 : 0.68)) continue;
          const off = railOff + 7.5 + t * 14 + rand() * 11;
          const tx = s.x + s.nx * side * off + (rand() - 0.5) * 6;
          const tz = s.z + s.nz * side * off + (rand() - 0.5) * 6;
          if (queryClosestRoad(tx, tz, i, track).distance < railOff + 4.8) continue;
          const g = queryGround(tx, tz, i, track);
          if (g.surface === "water") continue;

          dummy.position.set(tx, g.height - 0.25, tz);
          dummy.rotation.set(0, rand() * Math.PI * 2, 0);
          const sc = 0.78 + rand() * 0.65;
          dummy.scale.set(sc, sc, sc);
          dummy.updateMatrix();

          const preferSecondary =
            !isCoastal && (s.zone === "maple" || s.zone === "lakeside" || s.zone === "hairpin");
          if (rand() < (preferSecondary ? 0.45 : 0.24)) {
            mapleMatrices.push(dummy.matrix.clone());
          } else {
            pineMatrices.push(dummy.matrix.clone());
          }
        }
      }
    }

    // 中景山坡/半岛植被群落
    const scatterCount = isCoastal ? 680 : 1150;
    for (let i = 0; i < scatterCount; i++) {
      const x = isCoastal ? rand() * 580 - 240 : rand() * 380 - 238;
      const z = isCoastal ? rand() * 620 - 280 : rand() * 150 - 200;
      const g = queryGround(x, z, undefined, track);
      if (g.surface === "water" || g.height < 2.2 || g.roadInfo.distance < 22) continue;
      dummy.position.set(x, g.height - 0.9, z);
      dummy.rotation.set(0, rand() * Math.PI, 0);
      dummy.scale.setScalar(0.45 + rand() * 0.68);
      dummy.updateMatrix();
      (rand() < 0.22 ? mapleMatrices : pineMatrices).push(dummy.matrix.clone());
    }

    const addInstanced = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      mats: THREE.Matrix4[],
      castShadow: boolean,
    ): void => {
      if (mats.length === 0) return;
      const groups = new Map<string, THREE.Matrix4[]>();
      for (const m of mats) {
        const pos = new THREE.Vector3().setFromMatrixPosition(m);
        const key = `${Math.floor(pos.x / 170)},${Math.floor(pos.z / 170)}`;
        const group = groups.get(key) ?? [];
        group.push(m);
        groups.set(key, group);
      }
      for (const group of groups.values()) {
        const inst = new THREE.InstancedMesh(geo, mat, group.length);
        for (const [i, m] of group.entries()) {
          inst.setMatrixAt(i, m);
          inst.setColorAt(
            i,
            new THREE.Color().setRGB(
              0.68 + rand() * 0.55,
              0.66 + rand() * 0.5,
              0.64 + rand() * 0.42,
            ),
          );
        }
        inst.castShadow = castShadow && this.tier > 0;
        if (castShadow) this.trees.push(inst);
        inst.receiveShadow = true;
        this.worldGroup.add(inst);
      }
    };

    const trunks = new THREE.CylinderGeometry(0.06, 0.24, 6, 6);
    trunks.translate(0, 2.8, 0);
    const treeBodies = isCoastal ? pineMatrices : [...pineMatrices, ...mapleMatrices];
    addInstanced(trunks, new THREE.MeshLambertMaterial({ color: 0x58402c }), treeBodies, false);

    const rocks = new THREE.DodecahedronGeometry(1, 0);
    const boulders = shrubMatrices
      .filter((_, i) => i % (isCoastal ? 2 : 3) === 0)
      .map((m) => m.clone().scale(new THREE.Vector3(1.75, 0.6 + rand() * 1.8, 1.45)));
    addInstanced(
      rocks,
      new THREE.MeshLambertMaterial({ color: isCoastal ? 0xd5dde6 : 0x887666 }),
      boulders,
      false,
    );
    addInstanced(pineGeo, makeFoliageMat(primaryTreeTex), pineMatrices, true);
    addInstanced(mapleGeo, makeFoliageMat(secondaryTreeTex), mapleMatrices, !isCoastal);
    addInstanced(shrubGeo, makeFoliageMat(shrubTex), shrubMatrices, false);
  }

  private buildHotAirBalloons(track: HorizonTrackData): void {
    const envGeo = new THREE.SphereGeometry(10.5, 18, 14);
    envGeo.scale(1, 1.24, 1);
    const basketGeo = new THREE.BoxGeometry(2.6, 2.2, 2.6);
    const basketMat = new THREE.MeshStandardMaterial({ color: 0x3b2a1e, roughness: 0.9 });

    for (const b of track.balloons) {
      const group = new THREE.Group();
      group.position.set(b.x, b.y, b.z);

      const balloonCanvas = document.createElement("canvas");
      balloonCanvas.width = 256;
      balloonCanvas.height = 128;
      const ctx = balloonCanvas.getContext("2d");
      if (ctx) {
        for (let i = 0; i < 8; i++) {
          ctx.fillStyle = i % 2 === 0 ? b.colorA : b.colorB;
          ctx.fillRect(i * 32, 0, 32, 128);
        }
        ctx.fillStyle = "rgba(12, 18, 30, 0.72)";
        ctx.fillRect(0, 48, 256, 26);
        ctx.fillStyle = "#c1fc34";
        ctx.font = "900 italic 18px Arial, sans-serif";
        ctx.fillText("HORIZON  HORIZON  HORIZON", 8, 67);
      }
      const tex = new THREE.CanvasTexture(balloonCanvas);
      tex.colorSpace = THREE.SRGBColorSpace;

      const env = new THREE.Mesh(
        envGeo,
        new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, metalness: 0.05 }),
      );
      const basket = new THREE.Mesh(basketGeo, basketMat);
      basket.position.y = -15.5;
      group.add(env, basket);
      this.worldGroup.add(group);
      this.balloons.push({ group, baseY: b.y, phase: b.phase });
    }
  }

  private initSkidMarks(): void {
    const geo = new THREE.PlaneGeometry(0.42, 1.45);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x0b0e14,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.protectedMaterials.add(mat);
    for (let i = 0; i < 160; i++) {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.skidPool.push({ mesh });
    }
  }

  private placeSkidPair(vehicle: VehicleState): void {
    const fwdX = -Math.sin(vehicle.yaw);
    const fwdZ = -Math.cos(vehicle.yaw);
    const rightX = Math.cos(vehicle.yaw);
    const rightZ = -Math.sin(vehicle.yaw);

    for (const side of [-0.78, 0.78]) {
      const slot = this.skidPool[this.skidCursor];
      this.skidCursor = (this.skidCursor + 1) % this.skidPool.length;
      if (!slot) continue;
      slot.mesh.position.set(
        vehicle.x - fwdX * 1.45 + rightX * side,
        vehicle.y + 0.045,
        vehicle.z - fwdZ * 1.45 + rightZ * side,
      );
      slot.mesh.rotation.set(vehicle.roadPitch, vehicle.yaw, vehicle.roadBank, "YXZ");
      slot.mesh.visible = true;
    }
  }

  private initParticlePool(): void {
    const geom = new THREE.DodecahedronGeometry(0.42, 0);
    for (let i = 0; i < 64; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xe2e8f0,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      this.protectedMaterials.add(mat);
      const mesh = new THREE.Mesh(geom, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.particles.push({
        mesh,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 1,
        scaleStart: 0.35,
        scaleEnd: 1.5,
      });
    }
  }

  private spawnParticle(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    colorHex: number,
    maxLife: number,
    scaleStart: number,
    scaleEnd: number,
  ): void {
    const slot = this.particles[this.particleCursor];
    this.particleCursor = (this.particleCursor + 1) % this.particles.length;
    if (!slot) return;
    slot.mesh.position.set(x, y, z);
    slot.mesh.visible = true;
    slot.mesh.scale.setScalar(scaleStart);
    const mat = slot.mesh.material as THREE.MeshBasicMaterial;
    mat.color.setHex(colorHex);
    mat.opacity = 0.52;
    slot.vx = vx;
    slot.vy = vy;
    slot.vz = vz;
    slot.life = maxLife;
    slot.maxLife = maxLife;
    slot.scaleStart = scaleStart;
    slot.scaleEnd = scaleEnd;
  }

  public cycleCameraMode(): CameraMode {
    const order: CameraMode[] = ["chase", "close", "hood"];
    const next = order[(order.indexOf(this.cameraMode) + 1) % order.length] ?? "chase";
    this.cameraMode = next;
    return next;
  }

  public getCameraMode(): CameraMode {
    return this.cameraMode;
  }

  public resetCameraSnap(): void {
    this.camInitialized = false;
  }

  public render(
    vehicle: VehicleState,
    braking: boolean,
    ghostPose: GhostFrame | null,
    dt: number,
    showcase = 0,
    garageOpen = false,
  ): void {
    this.elapsed += dt;
    if (garageOpen && !this.wasGarageOpen) {
      this.garageStageTime = 0;
    }
    this.wasGarageOpen = garageOpen;
    if (garageOpen) {
      this.garageStageTime += dt;
    }
    this.garageBlend += ((garageOpen ? 1 : 0) - this.garageBlend) * Math.min(1, (dt || 0.016) * 8);

    // 1. 实时阴影相机跟随玩家
    this.sunTarget.position.set(vehicle.x, vehicle.y, vehicle.z);
    this.sunLight.position.set(
      vehicle.x + this.sunDir.x * 135,
      vehicle.y + this.sunDir.y * 135,
      vehicle.z + this.sunDir.z * 135,
    );

    // 2. 玩家实车位姿、前轮转向与逐车校准的轮轴滚动
    this.carRoot.position.set(vehicle.x, vehicle.y, vehicle.z);
    this.carRoot.rotation.y = vehicle.yaw;
    this.carTiltGroup.rotation.order = "YXZ";
    this.carTiltGroup.rotation.x = vehicle.bodyPitch;
    this.carTiltGroup.rotation.z = vehicle.bodyRoll;

    // 车库展台态微打前轮角度，清晰展示锻造轮辐、通风刹车盘与卡钳细节
    const effectiveSteer =
      this.garageBlend > 0.25 && Math.abs(vehicle.speed) < 0.2
        ? THREE.MathUtils.lerp(vehicle.steerVisual, 0.46, this.garageBlend)
        : vehicle.steerVisual;

    for (const pivot of this.frontSteerPivots) {
      pivot.rotation.y = effectiveSteer * 0.42;
    }

    const spinScale = 0.358 / Math.max(0.2, this.currentModelSpec.wheelRadius);
    const { wheelBaseRotX, wheelSpinSign = -1 } = this.currentModelSpec;
    for (const wheel of this.wheelSpinNodes) {
      wheel.rotation.x = wheelBaseRotX + wheelSpinSign * vehicle.wheelSpin * spinScale;
    }
    if (this.steeringWheelNode) {
      this.steeringWheelNode.rotation.z = effectiveSteer * 0.65;
    }

    // 位置尾灯保持清晰红宝石光导，独立刹车灯腔与高位刹车灯平时呈熄灯深红晶块、制动时局部大幅增亮
    this.tailLightMaterial.emissiveIntensity = braking ? 8.2 : vehicle.nitroActive ? 2.4 : 1.3;
    if (this.brakeLightMaterial) {
      this.brakeLightMaterial.emissiveIntensity = braking ? 11.5 : 0.08;
    }

    const fwdX = -Math.sin(vehicle.yaw);
    const fwdZ = -Math.cos(vehicle.yaw);
    const rightX = Math.cos(vehicle.yaw);
    const rightZ = -Math.sin(vehicle.yaw);

    this.headlightSpot.position.set(
      vehicle.x + fwdX * 1.9,
      vehicle.y + 0.95,
      vehicle.z + fwdZ * 1.9,
    );
    this.headlightTarget.position.set(
      vehicle.x + fwdX * 36,
      vehicle.y - 0.5 + Math.sin(vehicle.roadPitch) * 32,
      vehicle.z + fwdZ * 36,
    );

    // 3. 幽灵车同步更新（使用当前所选车型对应的幽灵实车）
    if (this.activeGhostObject && ghostPose && !garageOpen) {
      this.ghostRoot.visible = true;
      this.ghostRoot.position.set(ghostPose.x, ghostPose.y, ghostPose.z);
      this.ghostRoot.rotation.order = "YXZ";
      this.ghostRoot.rotation.set(ghostPose.pitch, ghostPose.yaw, ghostPose.roll);
    } else {
      this.ghostRoot.visible = false;
    }

    // 4. 漂移胎痕、胎烟与护栏摩擦火花
    this.skidAccum += dt;
    if ((vehicle.drifting || (braking && vehicle.speedKmh > 95)) && this.skidAccum > 0.032) {
      this.skidAccum = 0;
      this.placeSkidPair(vehicle);
    }

    this.smokeAccum += dt;
    if (vehicle.drifting && this.smokeAccum > 0.028) {
      this.smokeAccum = 0;
      for (const side of [-0.78, 0.78]) {
        this.spawnParticle(
          vehicle.x - fwdX * 1.48 + rightX * side,
          vehicle.y + 0.18,
          vehicle.z - fwdZ * 1.48 + rightZ * side,
          (Math.random() - 0.5) * 2.0,
          0.9 + Math.random() * 0.9,
          (Math.random() - 0.5) * 2.0,
          0xd8dfe8,
          0.62,
          0.32,
          1.45,
        );
      }
    }
    if (vehicle.nitroActive && this.smokeAccum > 0.02) {
      this.smokeAccum = 0;
      this.spawnParticle(
        vehicle.x - fwdX * 2.25,
        vehicle.y + 0.36,
        vehicle.z - fwdZ * 2.25,
        -fwdX * 14,
        0.2,
        -fwdZ * 14,
        0x38f2ff,
        0.18,
        0.22,
        0.52,
      );
    }
    if (vehicle.wallRubIntensity > 0.25 && this.smokeAccum > 0.025) {
      this.smokeAccum = 0;
      const side = vehicle.roadOffset >= 0 ? 0.95 : -0.95;
      this.spawnParticle(
        vehicle.x + rightX * side,
        vehicle.y + 0.45,
        vehicle.z + rightZ * side,
        (Math.random() - 0.5) * 6,
        2.5 + Math.random() * 2.5,
        (Math.random() - 0.5) * 6,
        0xffbe3b,
        0.26,
        0.14,
        0.28,
      );
    }

    for (const p of this.particles) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.mesh.visible = false;
        continue;
      }
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      const prog = 1 - p.life / p.maxLife;
      p.mesh.scale.setScalar(p.scaleStart + (p.scaleEnd - p.scaleStart) * prog);
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - prog) * 0.48;
    }

    // 5. 动态远景动画（暮光湖热气球 / 潮汐海岸灯塔旋转航标）
    for (const b of this.balloons) {
      b.group.position.y = b.baseY + Math.sin(this.elapsed * 0.45 + b.phase) * 4.5;
      b.group.rotation.y = this.elapsed * 0.06 + b.phase;
    }
    if (this.lighthouseBeacon?.visible) {
      this.lighthouseBeacon.rotation.y = this.elapsed * 0.52;
    }

    // 6. 逐车校准相机机位（驾驶追尾 / 低趴 / 引擎盖 + 开场环绕 + 车库抽屉自适应全景/近景运镜）
    const camCal = this.currentModelSpec.camera;
    const hood = this.cameraMode === "hood";
    const close = this.cameraMode === "close";
    const portrait = this.camera.aspect <= 1;
    const speed = Math.min(1, vehicle.speedKmh / 300);
    const turn = vehicle.angularVel;

    const viewW = this.container.clientWidth || window.innerWidth || 1280;
    const viewH = Math.max(1, this.container.clientHeight || window.innerHeight || 720);
    const compactH = viewH <= 545;
    const drawerPx = portrait
      ? 0
      : Math.min(compactH ? 460 : 476, viewW * (compactH ? 0.55 : 0.47)) + 16;
    const freeFracX = portrait ? 1 : Math.max(0.38, (viewW - drawerPx) / viewW);

    const garageFov = portrait ? 48 : 38;
    const halfTan = Math.tan(THREE.MathUtils.degToRad(garageFov * 0.5));
    const carSpan = camCal.garageDist * 0.72;
    const fittedGarageDist = Math.max(
      camCal.garageDist,
      carSpan / Math.max(0.18, freeFracX * 0.85 * 2 * halfTan * this.camera.aspect),
    );

    const menuShowcase = Math.max(showcase, this.garageBlend);
    const introAngle = showcase * (0.87 + 0.09 * Math.sin(this.elapsed * 0.28));
    // 默认先稳定展示可看清车顶、前后轮与车尾轮廓的全景 3/4 基准角，停留后再平滑摆动并推进近景特写
    const sweepT = Math.max(0, this.garageStageTime - 2.0);
    const zoomWave = 0.5 - 0.5 * Math.cos(sweepT * 0.32);
    const garageAngle = 2.24 - 0.46 * Math.sin(sweepT * 0.42);
    const angle = THREE.MathUtils.lerp(introAngle, garageAngle, this.garageBlend);
    const heading = vehicle.yaw - angle;

    const fx = -Math.sin(heading);
    const fz = -Math.cos(heading);
    const trackDist = (close ? camCal.closeDist : camCal.chaseDist) + speed * 0.36;
    const dynamicGarageDist = fittedGarageDist * (1 - 0.16 * zoomWave);
    const stageDist = THREE.MathUtils.lerp(6.75, dynamicGarageDist, this.garageBlend);
    const dist = THREE.MathUtils.lerp(hood ? camCal.hoodDist : trackDist, stageDist, menuShowcase);

    const driveHeight = hood ? camCal.hoodHeight : close ? camCal.closeHeight : camCal.chaseHeight;
    const garageCamHeight =
      (portrait ? camCal.garageHeight + 0.22 : camCal.garageHeight) * (1 - 0.12 * zoomWave);
    const stageHeight = THREE.MathUtils.lerp(
      portrait ? 1.84 : 1.61,
      garageCamHeight,
      this.garageBlend,
    );
    const height = THREE.MathUtils.lerp(driveHeight, stageHeight, menuShowcase);

    const pitch = Math.sin(vehicle.roadPitch);
    const shake = vehicle.impactIntensity * 0.09 + (vehicle.nitroActive ? 0.009 : 0);
    const side = THREE.MathUtils.clamp(vehicle.driftAngle * 1.3, -1, 1) * (1 - menuShowcase);
    const offset = new THREE.Vector3(
      -fx * dist + rightX * side,
      height - pitch * dist * (1 - menuShowcase),
      -fz * dist + rightZ * side,
    );

    const lookDist = THREE.MathUtils.lerp(hood ? 36 : 10, 0, menuShowcase);
    const lead = THREE.MathUtils.clamp(turn * 2, -2.25, 2.25) * (1 - menuShowcase);
    const stageLookY = THREE.MathUtils.lerp(
      portrait ? 0.87 : 1.04,
      camCal.garageLookY,
      this.garageBlend,
    );
    const look = new THREE.Vector3(
      fx * lookDist - rightX * lead,
      THREE.MathUtils.lerp(hood ? 1.12 : 1.16, stageLookY, menuShowcase) + pitch * lookDist,
      fz * lookDist - rightZ * lead,
    );

    if (!this.camInitialized || menuShowcase > 0 || dt >= 0.14) {
      this.camPos.copy(offset);
      this.camLook.copy(look);
      this.camInitialized = true;
    } else {
      this.camPos.lerp(offset, 1 - Math.exp(-dt * 12));
      this.camLook.lerp(look, 1 - Math.exp(-dt * 17));
    }
    const origin = new THREE.Vector3(vehicle.x, vehicle.y, vehicle.z);
    this.camera.position.copy(origin).add(this.camPos);
    this.camera.position.y += Math.sin(this.elapsed * 88) * shake * (1 - menuShowcase);
    this.camera.lookAt(look.addVectors(origin, this.camLook));

    const drivingFov =
      (hood ? 68 : portrait ? 67 : 47) + speed * 10 + (vehicle.nitroActive ? 4 : 0);
    const menuFov = THREE.MathUtils.radToDeg(
      2 * Math.atan((portrait ? 0.495 : 0.73) / Math.max(0.4, this.camera.aspect)),
    );
    const stageFov = THREE.MathUtils.lerp(menuFov, garageFov, this.garageBlend);
    const desired = THREE.MathUtils.lerp(drivingFov, stageFov, menuShowcase);
    this.camera.fov +=
      (desired - this.camera.fov) * (menuShowcase > 0 || dt >= 0.14 ? 1 : 1 - Math.exp(-8 * dt));
    this.camera.updateProjectionMatrix();

    // 投影构图偏移：按桌面左侧抽屉实际像素宽度精确居中至右侧展台；手机竖屏推至上半屏无遮挡展台
    const desktopStageShift = -(1 - freeFracX);
    const horizShift = portrait
      ? 0
      : THREE.MathUtils.lerp(-0.393 * showcase, desktopStageShift, this.garageBlend);
    const vertShift = THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(hood ? 0 : -0.105, portrait ? -0.04 : 0.108, showcase),
      portrait ? -0.5 : 0.06,
      this.garageBlend,
    );
    this.camera.projectionMatrix.elements[8] = horizShift;
    this.camera.projectionMatrix.elements[9] = vertShift;
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();

    this.sky.position.copy(this.camera.position);
    if (this.water) this.water.offset.y = this.elapsed * 0.014;
    const treeRange = this.tier === 0 ? 185 : 230 + this.tier * 130;
    for (const patch of this.trees) {
      const bounds = patch.boundingSphere;
      if (bounds)
        patch.visible = bounds.center.distanceToSquared(origin) < (bounds.radius + treeRange) ** 2;
    }
    this.renderer.render(this.scene, this.camera);
  }

  public resize(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  public dispose(): void {
    ++this.loadSeq;
    this.clearActiveVehicle();
    this.clearWorldGroup();
    for (const cached of this.atmosphereCache.values()) {
      cached.skyTex.dispose();
      cached.envRT.dispose();
    }
    this.atmosphereCache.clear();
    this.asphaltMaps.map.dispose();
    this.asphaltMaps.normalMap.dispose();
    this.asphaltMaps.roughnessMap.dispose();
    this.contactShadowTex.dispose();
    for (const mat of this.protectedMaterials) {
      mat.dispose();
    }
    this.protectedMaterials.clear();
    this.protectedTextures.clear();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
