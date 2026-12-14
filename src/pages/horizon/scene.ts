/**
 * 地平线 · 暮光湖环线 — 电影感黄昏 / 蓝调时刻 Three.js 写实渲染引擎
 *
 * 核心美术与渲染管线升级：
 * - PMREM 天空环境反射烘焙（MeshPhysicalMaterial 清漆车漆实时倒映晚霞与太阳）
 * - 动态跟随车辆的 2048×2048 PCFSoftShadowMap 实时斜阳长投影（车身、护栏、树木、刀旗投射到沥青路面）
 * - 本地打包开源旗舰超跑 ./horizon/ferrari.glb（Draco 解码 + 真实前轮转向 + 方向盘联动 + 刹车高亮尾灯）
 * - 3.67 km 倾角起伏 PBR 沥青公路（漫反射 + 法线 + 粗糙度）+ 双侧金属 W 型防撞护栏 + 赛事荧光刀旗
 * - 1,400+ InstancedMesh 立体交叉松树 / 金红秋叶枫树 / 路边灌木 + 山湖盆地 + 倒影暮光湖 + 飘浮热气球
 * - 实时沥青漂移胎痕（Skid Marks）+ 胎烟粒子 + 最佳圈速幽灵超跑（Ghost Ferrari）
 */

import * as THREE from "three";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { getPaintSwatch } from "./cars";
import type { GhostFrame, VehicleState } from "./physics";
import {
  createAutumnMapleTexture,
  createCarContactShadowTexture,
  createPbrAsphaltMaps,
  createPineTreeTexture,
  createRaceBannerTexture,
  createShrubTexture,
  createTerrainDetailTexture,
  createTwilightSkyTexture,
} from "./textures";
import {
  GUARDRAIL_OFFSET,
  HOT_AIR_BALLOONS,
  ROAD_HALF_WIDTH,
  ROAD_SAMPLES,
  ROAD_TOTAL_LENGTH,
  SPEED_TRAPS,
  WATER_LEVEL,
  getRoadSampleAt,
  queryClosestRoad,
  queryGround,
  yawFromTangent,
} from "./world-data";

export type CameraMode = "chase" | "close" | "hood";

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
    // Plane 1 (XY)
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
    // Plane 2 (ZY)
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
  private readonly sunLight: THREE.DirectionalLight;
  private readonly sunTarget = new THREE.Object3D();
  private readonly sunDir = new THREE.Vector3(0.63, 0.44, 0.75).normalize();

  // 玩家超跑根节点 & 动态部件
  private readonly carRoot = new THREE.Group();
  private readonly carTiltGroup = new THREE.Group();
  private bodyMaterial: THREE.MeshPhysicalMaterial;
  private rimMaterial: THREE.MeshStandardMaterial;
  private tailLightMaterial: THREE.MeshStandardMaterial;
  private wheelSpinNodes: THREE.Object3D[] = [];
  private frontSteerPivots: THREE.Object3D[] = [];
  private steeringWheelNode: THREE.Object3D | null = null;
  private headlightSpot: THREE.SpotLight;
  private headlightTarget = new THREE.Object3D();

  // 幽灵超跑（最佳圈速同屏追逐）
  private readonly ghostRoot = new THREE.Group();
  private ghostReady = false;

  // 实时漂移胎痕池 + 胎烟/火花粒子池 + 热气球动画引用
  private skidPool: SkidSlot[] = [];
  private skidCursor = 0;
  private skidAccum = 0;
  private particles: ParticleSlot[] = [];
  private particleCursor = 0;
  private smokeAccum = 0;
  private balloons: { group: THREE.Group; baseY: number; phase: number }[] = [];

  // 相机状态
  private cameraMode: CameraMode = "chase";
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private camInitialized = false;
  private elapsed = 0;
  private readonly sky: THREE.Mesh;
  private water: THREE.CanvasTexture | null = null;
  private readonly trees: THREE.InstancedMesh[] = [];
  private tier = 2;

  public setQuality(tier: number) {
    this.tier = tier;
    this.renderer.setPixelRatio(
      Math.min(devicePixelRatio, tier === 2 ? 1.65 : tier === 1 ? 1.15 : 0.78),
    );
    const res = tier === 2 ? 2048 : tier === 1 ? 1024 : 512;
    const shadow = this.sunLight.shadow;
    if (shadow.mapSize.x !== res) {
      shadow.mapSize.set(res, res);
      shadow.map?.dispose();
      shadow.map = null;
    }
    for (const inst of this.trees) inst.castShadow = tier > 0;
    this.resize();
  }

  constructor(container: HTMLElement, initialPaintHex: string, initialRimHex: string) {
    this.container = container;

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
      1900,
    );

    // 电影感黄昏天空 + PMREM 环境反射贴图（令车漆/玻璃/湖面拥有真实反射！）
    const skyTex = createTwilightSkyTexture();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();
    // 天幕保留远山细节，反射用较小的副本以限制移动端烘焙显存。
    const envCanvas = document.createElement("canvas");
    envCanvas.width = 1024;
    envCanvas.height = 512;
    envCanvas.getContext("2d")?.drawImage(skyTex.image, 0, 0, 1024, 512);
    const envMap = new THREE.CanvasTexture(envCanvas);
    envMap.colorSpace = THREE.SRGBColorSpace;
    const envRT = pmrem.fromEquirectangular(envMap);
    envMap.dispose();
    this.scene.environment = envRT.texture;
    pmrem.dispose();

    const skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(1450, 96, 48),
      new THREE.MeshBasicMaterial({
        map: skyTex,
        toneMapped: false,
        side: THREE.BackSide,
        fog: false,
        depthWrite: false,
      }),
    );
    this.sky = skyDome;
    this.scene.add(skyDome);

    // 蓝调天光 + 低角度金色斜阳平行光（开启 2048×2048 实时软阴影）
    const hemi = new THREE.HemisphereLight(0xfff8ed, 0x59647a, 1.12);
    this.scene.add(hemi);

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

    // 蓝调补光（让背阴面呈柔和蓝紫色，增强电影感）
    const fillLight = new THREE.DirectionalLight(0x92caff, 0.78);
    fillLight.position.set(160, 120, -180);
    this.scene.add(fillLight);

    // 暖白氙气车头聚光灯
    this.headlightSpot = new THREE.SpotLight(0xfff1d6, 52, 95, Math.PI * 0.25, 0.55, 1.4);
    this.scene.add(this.headlightSpot);
    this.scene.add(this.headlightTarget);
    this.headlightSpot.target = this.headlightTarget;

    // 共享动态车漆 / 轮毂 / 尾灯材质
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
      color: 0xff1f3d,
      emissive: 0xff1736,
      emissiveIntensity: 3.2,
      roughness: 0.15,
      metalness: 0.2,
    });

    // 构建山湖盆地、3.67km 公路、护栏、刀旗、森林与热气球
    this.buildTerrainAndLake();
    this.buildHighwayAndStructures();
    this.buildInstancedForest();
    this.buildHotAirBalloons();

    // 车辆与幽灵车节点
    this.carRoot.add(this.carTiltGroup);
    const contactShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(2.55, 5.2),
      new THREE.MeshBasicMaterial({
        map: createCarContactShadowTexture(),
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      }),
    );
    contactShadow.rotation.x = -Math.PI / 2;
    contactShadow.position.y = 0.04;
    this.carTiltGroup.add(contactShadow);
    this.scene.add(this.carRoot);

    this.ghostRoot.visible = false;
    this.scene.add(this.ghostRoot);

    this.initSkidMarks();
    this.initParticlePool();
  }

  /** 异步加载本地打包的旗舰超跑 ./horizon/ferrari.glb，并同步构建幽灵超跑 */
  public async loadFlagshipCar(onProgress?: (label: string) => void): Promise<void> {
    onProgress?.("正在加载旗舰超跑 3D 模型…");

    const loader = new GLTFLoader();
    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath("./horizon/draco/");
    loader.setDRACOLoader(dracoLoader);

    try {
      const gltf = await loader.loadAsync("./horizon/ferrari.glb");
      const carModel = gltf.scene;

      const brakeDisc = new THREE.MeshStandardMaterial({
        color: 0x777e88,
        metalness: 0.65,
        roughness: 0.48,
      });
      const liner = new THREE.MeshStandardMaterial({ color: 0x101217, roughness: 0.8 });
      // 应用清漆金属车漆、反射玻璃、可调轮毂与高亮尾灯，开启投射阴影
      carModel.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        obj.castShadow = true;
        obj.receiveShadow = true;

        const name = obj.name.toLowerCase();
        const matName =
          !Array.isArray(obj.material) && obj.material?.name ? obj.material.name.toLowerCase() : "";

        // 模型中的 brakes 是后灯组，只有轮下的 brake 才是制动盘。
        if (matName === "taillight_glass" || name === "lights_red")
          obj.material = this.tailLightMaterial;
        else if (name.startsWith("brake") || (matName === "metal_gray" && name.startsWith("wheel")))
          obj.material = brakeDisc;
        else if (name === "plastic_gray" || name === "interior_light") obj.material = liner;
        else if (name === "body" || matName === "body_color") {
          obj.material = this.bodyMaterial;
        } else if (name.startsWith("rim") || matName === "metal_chrome") {
          if (name.startsWith("rim")) {
            obj.material = this.rimMaterial;
          }
        } else if (name === "glass" || matName === "glass_gray") {
          obj.material = new THREE.MeshPhysicalMaterial({
            color: 0x0d1522,
            metalness: 0.1,
            roughness: 0.06,

            transparent: true,
            opacity: 0.82,
            envMapIntensity: 1.8,
          });
        } else if (name === "lights" || name === "leds" || matName === "projector_glass") {
          obj.material = new THREE.MeshStandardMaterial({
            color: 0xfff8e6,
            emissive: 0xffe4b3,
            emissiveIntensity: 3.4,
            roughness: 0.1,
          });
        }
      });

      // 挂载 4 轮旋转与前轮转向枢轴 + 驾驶舱方向盘联动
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

      // 车尾赛事号牌与车身一起倾斜，避免贴在 HUD 上。
      const plate = document.createElement("canvas");
      plate.width = 384;
      plate.height = 96;
      const plateCtx = plate.getContext("2d");
      if (plateCtx) {
        plateCtx.fillStyle = "#10161f";
        plateCtx.fillRect(0, 0, 384, 96);
        plateCtx.fillStyle = "#c1fc34";
        plateCtx.fillRect(0, 0, 16, 96);
        plateCtx.fillStyle = "white";
        plateCtx.textAlign = "center";
        plateCtx.font = "italic bold 67px Arial";
        plateCtx.fillText("HZ  0458", 202, 73);
        const map = new THREE.CanvasTexture(plate);
        map.colorSpace = THREE.SRGBColorSpace;
        const panel = new THREE.Mesh(
          new THREE.PlaneGeometry(0.508, 0.127),
          new THREE.MeshStandardMaterial({ map, roughness: 0.58 }),
        );
        panel.position.set(0, 0.624, 2.254);
        panel.rotation.x = -0.09;
        this.carTiltGroup.add(panel);
      }
      // 构造同款半透明荧光幽灵超跑用于最佳圈速追逐
      const ghostClone = carModel.clone(true);
      const ghostMat = new THREE.MeshBasicMaterial({
        color: 0xc1fc34,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      ghostClone.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = false;
          obj.receiveShadow = false;
          obj.material = ghostMat;
        }
      });
      this.ghostRoot.add(ghostClone);
      this.ghostReady = true;

      this.carTiltGroup.add(carModel);
    } catch {
      // 若浏览器不支持 WASM，优雅降级到精雕程序化跑车
      this.buildFallbackCar();
    } finally {
      dracoLoader.dispose();
    }
  }

  private buildFallbackCar(): void {
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.96, 0.56, 4.48), this.bodyMaterial);
    body.position.set(0, 0.52, 0);
    body.castShadow = true;
    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(1.52, 0.44, 1.85),
      new THREE.MeshPhysicalMaterial({ color: 0x0f172a, roughness: 0.1, metalness: 0.8 }),
    );
    cabin.position.set(0, 0.96, 0.12);
    cabin.castShadow = true;
    const tail = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.14, 0.1), this.tailLightMaterial);
    tail.position.set(0, 0.62, 2.25);
    this.carTiltGroup.add(body, cabin, tail);
  }

  public updateCarAppearance(paintHex: string, rimHex: string): void {
    const swatch = getPaintSwatch(paintHex);
    this.bodyMaterial.color.set(swatch.hex);
    this.bodyMaterial.metalness = swatch.metalness;
    this.bodyMaterial.roughness = swatch.roughness;
    this.rimMaterial.color.set(rimHex);
  }

  private buildTerrainAndLake(): void {
    const size = 1650;
    const segs = 268;
    const geo = new THREE.PlaneGeometry(size, size, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const g = queryGround(x, z);
      // 公路下方略微下沉 0.24m，彻底杜绝 Z-fighting
      const y =
        g.roadInfo.sample.zone === "bridge" && g.roadInfo.distance < 16
          ? -4.5
          : g.surface === "road"
            ? g.height - 0.75
            : g.surface === "water"
              ? -1.8
              : g.height;
      pos.setY(i, y);

      if (y < 0.8) {
        // 湖岸暗砂石滩
        c.setRGB(0.32, 0.3, 0.26);
      } else if (y > 32) {
        // 高山暮光紫灰岩峰
        c.setRGB(0.36, 0.32, 0.35);
      } else if (g.roadInfo.sample.zone === "maple" || g.roadInfo.sample.zone === "hairpin") {
        // 秋叶暖褐山坡
        c.setRGB(0.45, 0.34, 0.24);
      } else {
        // 翠谷苔草山坡
        c.setRGB(0.28, 0.36, 0.24);
      }
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }

    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: createTerrainDetailTexture(),
      roughness: 0.92,
      metalness: 0.04,
    });
    const terrain = new THREE.Mesh(geo, terrainMat);
    terrain.receiveShadow = true;
    this.scene.add(terrain);

    // 暮光湖泊反光水面（借 PMREM 环境贴图倒映夕阳晚霞与山谷）
    const lakeGeo = new THREE.PlaneGeometry(1500, 1500);
    lakeGeo.rotateX(-Math.PI / 2);
    const ripples = document.createElement("canvas");
    ripples.width = 256;
    ripples.height = 256;
    const ctx = ripples.getContext("2d");
    const rand = mulberry32(47);
    if (ctx) {
      ctx.fillStyle = "#8080ff";
      ctx.fillRect(0, 0, 256, 256);
      for (let k = 0; k < 5400; k++) {
        ctx.fillStyle = `rgb(128,${100 + Math.floor(rand() * 56)},255)`;
        ctx.fillRect(rand() * 256, rand() * 256, rand() * 21, 1);
      }
    }
    this.water = new THREE.CanvasTexture(ripples);
    this.water.wrapS = this.water.wrapT = THREE.RepeatWrapping;
    this.water.repeat.set(20, 44);
    const lakeMat = new THREE.MeshStandardMaterial({
      color: 0x397493,
      normalMap: this.water,
      normalScale: new THREE.Vector2(0.19, 0.19),
      roughness: 0.1,
      metalness: 0.48,
      envMapIntensity: 1.05,
    });
    const lake = new THREE.Mesh(lakeGeo, lakeMat);
    lake.position.y = WATER_LEVEL;
    lake.receiveShadow = true;
    this.scene.add(lake);
  }

  private buildHighwayAndStructures(): void {
    const n = ROAD_SAMPLES.length;
    const roadPos: number[] = [];
    const roadUv: number[] = [];
    const roadIdx: number[] = [];

    // 双侧连续 W 型金属防撞护栏网格
    const leftRailPos: number[] = [];
    const rightRailPos: number[] = [];
    const railIdx: number[] = [];

    for (let i = 0; i <= n; i++) {
      const s = getRoadSampleAt(i);
      const dist = i === n ? ROAD_TOTAL_LENGTH : s.dist;
      const v = dist / 16;
      const sinBank = Math.sin(s.bank);

      const lx = s.x - s.nx * ROAD_HALF_WIDTH;
      const ly = s.y - ROAD_HALF_WIDTH * sinBank + 0.04;
      const lz = s.z - s.nz * ROAD_HALF_WIDTH;

      const rx = s.x + s.nx * ROAD_HALF_WIDTH;
      const ry = s.y + ROAD_HALF_WIDTH * sinBank + 0.04;
      const rz = s.z + s.nz * ROAD_HALF_WIDTH;

      roadPos.push(lx, ly, lz, rx, ry, rz);
      roadUv.push(0, v, 1, v);

      // 左右护栏钢带（高度 0.42m ~ 0.92m）
      const glx = s.x - s.nx * GUARDRAIL_OFFSET;
      const gly = s.y - GUARDRAIL_OFFSET * sinBank;
      const glz = s.z - s.nz * GUARDRAIL_OFFSET;

      const grx = s.x + s.nx * GUARDRAIL_OFFSET;
      const gry = s.y + GUARDRAIL_OFFSET * sinBank;
      const grz = s.z + s.nz * GUARDRAIL_OFFSET;
      // W 型波纹钢板的折面分别反射天空和地面。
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

    const asphaltMaps = createPbrAsphaltMaps();
    const roadMat = new THREE.MeshStandardMaterial({
      map: asphaltMaps.map,
      normalMap: asphaltMaps.normalMap,
      normalScale: new THREE.Vector2(0.34, 0.34),
      roughnessMap: asphaltMaps.roughnessMap,
      roughness: 0.72,
      metalness: 0.14,
      envMapIntensity: 0.9,
    });
    const roadMesh = new THREE.Mesh(roadGeo, roadMat);
    roadMesh.receiveShadow = true;
    this.scene.add(roadMesh);
    // 连续路肩衔接防撞栏与地形；发卡弯与终弯增加红白路缘石。
    const verge: number[] = [];
    const colors: number[] = [];
    const edgePoint = (i: number, offset: number, drop: number) => {
      const s = getRoadSampleAt(i);
      return [
        s.x + s.nx * offset,
        s.y + offset * Math.sin(s.bank) + 0.034 - drop,
        s.z + s.nz * offset,
      ];
    };
    for (let i = 0; i < n; i++) {
      const s = getRoadSampleAt(i);
      const curb = s.zone === "hairpin" || s.zone === "final" || s.zone === "maple";
      for (const side of [-1, 1]) {
        for (let strip = 0; strip < 2; strip++) {
          const inner = strip ? GUARDRAIL_OFFSET + 0.4 : ROAD_HALF_WIDTH;
          const outer = strip ? GUARDRAIL_OFFSET + 3.5 : GUARDRAIL_OFFSET + 0.4;
          const drop = strip ? 2 : 0;
          const a = edgePoint(i, inner * side, 0);
          const b = edgePoint(i, outer * side, drop);
          const c = edgePoint(i + 1, inner * side, 0);
          const d = edgePoint(i + 1, outer * side, drop);
          verge.push(...a, ...b, ...c, ...b, ...d, ...c);
          const col = new THREE.Color(
            strip ? 0x6a6747 : curb ? (i % 2 ? 0xc44532 : 0xebe1c9) : 0x827c6c,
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
    this.scene.add(edge);
    const grid = new THREE.Group();
    const start = getRoadSampleAt(2);
    grid.position.set(start.x, start.y + 0.049, start.z);
    grid.rotation.set(start.pitch, yawFromTangent(start.tx, start.tz), start.bank, "YXZ");
    const tile = new THREE.PlaneGeometry(ROAD_HALF_WIDTH / 16, 0.49);
    const line = new THREE.InstancedMesh(tile, new THREE.MeshLambertMaterial(), 96);
    for (let i = 0; i < 96; i++) {
      const row = Math.floor(i / 32);
      line.setMatrixAt(
        i,
        new THREE.Matrix4()
          .makeRotationX(-Math.PI / 2)
          .setPosition((((i % 32) - 15.5) * ROAD_HALF_WIDTH) / 16, 0, row * 0.49 - 3.3),
      );
      line.setColorAt(i, new THREE.Color((i + row) % 2 ? 0xf4f1e4 : 0x191c23));
    }
    line.receiveShadow = true;
    grid.add(line);
    this.scene.add(grid);

    // 金属防撞护栏带
    const railMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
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
      this.scene.add(railMesh);
    }

    // InstancedMesh 护栏立柱 + 橙红反光片（极大提升速度感与写实细节）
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
      color: 0xff6b2b,
      emissive: 0xff5a1f,
      emissiveIntensity: 2.2,
    });
    const reflectorInst = new THREE.InstancedMesh(reflectorGeo, reflectorMat, postCount);

    const dummy = new THREE.Object3D();
    let pIdx = 0;
    for (let i = 0; i < n; i++) {
      const s = getRoadSampleAt(i);
      const yaw = yawFromTangent(s.tx, s.tz);
      const sinBank = Math.sin(s.bank);
      for (const side of [-1, 1]) {
        const px = s.x + s.nx * side * (GUARDRAIL_OFFSET + 0.08);
        const py = s.y + side * GUARDRAIL_OFFSET * sinBank;
        const pz = s.z + s.nz * side * (GUARDRAIL_OFFSET + 0.08);
        dummy.position.set(px, py + 0.45, pz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        postInst.setMatrixAt(pIdx, dummy.matrix);

        dummy.position.set(
          s.x + s.nx * side * (GUARDRAIL_OFFSET - 0.06),
          py + 0.76,
          s.z + s.nz * side * (GUARDRAIL_OFFSET - 0.06),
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
    this.scene.add(postInst, reflectorInst);

    // 赛事荧光黄绿刀旗（参考 APEX 的明快赛事视觉节奏）
    const bannerTex = createRaceBannerTexture();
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
      const s = getRoadSampleAt(i);
      if (s.zone === "tunnel" || s.zone === "bridge") continue;
      const yaw = yawFromTangent(s.tx, s.tz);
      const sinBank = Math.sin(s.bank);
      for (const side of i < 18 ? [-1, 1] : [i % 2 ? 1 : -1]) {
        if (i === 2 || i === 0 || (i === 4 && side === 1)) continue;
        const bx = s.x + s.nx * side * (GUARDRAIL_OFFSET + 1.8);
        const by = s.y + side * GUARDRAIL_OFFSET * sinBank;
        const bz = s.z + s.nz * side * (GUARDRAIL_OFFSET + 1.8);

        const pole = new THREE.Mesh(flagPoleGeo, poleMat);
        pole.position.set(bx, by + 2.55, bz);
        pole.castShadow = true;
        this.scene.add(pole);

        const flag = new THREE.Mesh(bannerGeo, bannerMat);
        flag.position.set(bx - s.nx * side * 0.72, by + 2.85, bz - s.nz * side * 0.72);
        flag.rotation.y = yaw + side * 0.2;
        flag.castShadow = true;
        this.scene.add(flag);
      }
    }

    // 沿实际弧长放置刹车提示。
    const signs = new Map<string, THREE.MeshBasicMaterial>();
    const signGeo = new THREE.PlaneGeometry(2.2, 1.28);
    for (const index of [88, 105, 208, 235, 251, 269, 287, 322, 360, 378]) {
      const bend = getRoadSampleAt(index);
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
          ctx.fillStyle = meters ? "#ffffff" : "#dcff40";
          ctx.font = "italic 900 99px Arial,sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(text, 128, 107);
          const tex = new THREE.CanvasTexture(canvas);
          tex.colorSpace = THREE.SRGBColorSpace;
          signs.set(text, new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
        }
        let j = index;
        while (j > 0 && bend.dist - getRoadSampleAt(j).dist < meters) j--;
        const at = getRoadSampleAt(j);
        const offset = side * (GUARDRAIL_OFFSET + 1);
        const board = new THREE.Mesh(signGeo, signs.get(text));
        board.position.set(
          at.x + at.nx * offset,
          at.y + 1.51 + offset * Math.sin(at.bank),
          at.z + at.nz * offset,
        );
        board.rotation.y = yawFromTangent(at.tx, at.tz) - side * 0.16;
        this.scene.add(board);
      }
    }

    // 跨湖大桥桥墩 & 光影柱廊隧道顶棚 + 暖光灯带
    const concreteMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.78 });
    const tunnelRoofMat = new THREE.MeshStandardMaterial({ color: 0x262e3d, roughness: 0.85 });
    const warmLampMat = new THREE.MeshStandardMaterial({
      color: 0xffd28a,
      emissive: 0xffa63d,
      emissiveIntensity: 3.5,
    });
    const bridgePierGeo = new THREE.BoxGeometry(2.8, 18, 2.8);
    const tunnelColGeo = new THREE.BoxGeometry(1.1, 8.2, 1.1);
    const tunnelSlabGeo = new THREE.BoxGeometry(ROAD_HALF_WIDTH * 2 + 4.8, 1.2, 11.5);
    const tunnelLightGeo = new THREE.BoxGeometry(5.6, 0.22, 0.55);

    for (let i = 0; i < n; i++) {
      const s = getRoadSampleAt(i);
      const yaw = yawFromTangent(s.tx, s.tz);

      if (s.zone === "bridge" && i % 5 === 0) {
        const pier = new THREE.Mesh(bridgePierGeo, concreteMat);
        pier.position.set(s.x, s.y - 9.2, s.z);
        pier.rotation.y = yaw;
        pier.castShadow = true;
        this.scene.add(pier);

        // 桥侧暖光路灯柱
        for (const side of [-1, 1]) {
          const lx = s.x + s.nx * side * (GUARDRAIL_OFFSET + 0.5);
          const lz = s.z + s.nz * side * (GUARDRAIL_OFFSET + 0.5);
          const lampPost = new THREE.Mesh(flagPoleGeo, poleMat);
          lampPost.position.set(lx, s.y + 2.6, lz);
          const bulb = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.22, 0.4), warmLampMat);
          bulb.position.set(
            s.x + s.nx * side * (GUARDRAIL_OFFSET - 0.1),
            s.y + 5.2,
            s.z + s.nz * side * (GUARDRAIL_OFFSET - 0.1),
          );
          bulb.rotation.y = yaw;
          this.scene.add(lampPost, bulb);
        }
      }

      if (s.zone === "tunnel" && i % 2 === 0) {
        const g = new THREE.Group();
        g.position.set(s.x, s.y, s.z);
        g.rotation.y = yaw;
        const leftCol = new THREE.Mesh(tunnelColGeo, concreteMat);
        leftCol.position.set(-(GUARDRAIL_OFFSET + 0.9), 4.1, 0);
        leftCol.castShadow = true;
        const rightCol = new THREE.Mesh(tunnelColGeo, concreteMat);
        rightCol.position.set(GUARDRAIL_OFFSET + 0.9, 4.1, 0);
        rightCol.castShadow = true;
        const roof = new THREE.Mesh(tunnelSlabGeo, tunnelRoofMat);
        roof.position.set(0, 8.4, 0);
        roof.castShadow = true;
        const lamp = new THREE.Mesh(tunnelLightGeo, warmLampMat);
        lamp.position.set(0, 7.65, 0);
        g.add(leftCol, rightCol, roof, lamp);
        this.scene.add(g);
      }
    }

    // 起点/终点赛事龙门架
    const s0 = getRoadSampleAt(0);
    const gantry = new THREE.Group();
    gantry.position.set(s0.x, s0.y, s0.z);
    gantry.rotation.y = yawFromTangent(s0.tx, s0.tz);
    const gPostGeo = new THREE.BoxGeometry(1.1, 9.5, 1.1);
    const gLeft = new THREE.Mesh(gPostGeo, poleMat);
    gLeft.position.set(-(GUARDRAIL_OFFSET + 0.8), 4.75, 0);
    gLeft.castShadow = true;
    const gRight = new THREE.Mesh(gPostGeo, poleMat);
    gRight.position.set(GUARDRAIL_OFFSET + 0.8, 4.75, 0);
    gRight.castShadow = true;
    const gHeader = new THREE.Mesh(
      new THREE.BoxGeometry(GUARDRAIL_OFFSET * 2 + 2.8, 1.65, 1.2),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4, metalness: 0.6 }),
    );
    gHeader.position.set(0, 9.1, 0);
    gHeader.castShadow = true;
    const gStripe = new THREE.Mesh(
      new THREE.BoxGeometry(GUARDRAIL_OFFSET * 2 + 2.2, 0.28, 1.32),
      new THREE.MeshStandardMaterial({
        color: 0xc1fc34,
        emissive: 0xc1fc34,
        emissiveIntensity: 2.0,
      }),
    );
    gStripe.position.set(0, 8.35, 0);
    gantry.add(gLeft, gRight, gHeader, gStripe);
    this.scene.add(gantry);

    // 2 道激光测速门
    const trapBeamMat = new THREE.MeshStandardMaterial({
      color: 0x38f2ff,
      emissive: 0x38f2ff,
      emissiveIntensity: 2.6,
    });
    for (const trap of SPEED_TRAPS) {
      const tg = new THREE.Group();
      tg.position.set(trap.x, trap.y, trap.z);
      tg.rotation.y = yawFromTangent(trap.tx, trap.tz);
      const halfW = trap.width * 0.5;
      const lp = new THREE.Mesh(new THREE.BoxGeometry(0.6, 8.5, 0.6), poleMat);
      lp.position.set(-halfW, 4.25, 0);
      const rp = new THREE.Mesh(new THREE.BoxGeometry(0.6, 8.5, 0.6), poleMat);
      rp.position.set(halfW, 4.25, 0);
      const bar = new THREE.Mesh(new THREE.BoxGeometry(trap.width + 1.2, 0.45, 0.6), trapBeamMat);
      bar.position.set(0, 8.4, 0);
      tg.add(lp, rp, bar);
      this.scene.add(tg);
    }
  }

  /** 高密度 InstancedMesh 沿路松树、金红秋叶枫树与路边灌木（1,400+ 株） */
  private buildInstancedForest(): void {
    const rand = mulberry32(20261214);
    const pineTex = createPineTreeTexture();
    const mapleTex = createAutumnMapleTexture();
    const shrubTex = createShrubTexture();

    const makeFoliageMat = (tex: THREE.CanvasTexture) =>
      new THREE.MeshLambertMaterial({
        map: tex,
        alphaTest: 0.34,
        emissiveMap: tex,
        emissive: 0x808080,
        side: THREE.DoubleSide,
      });

    const pineGeo = createCrossedCardGeometry(13, 17);
    const mapleGeo = createCrossedCardGeometry(15.5, 12);
    const shrubGeo = createCrossedCardGeometry(6.4, 2.55);

    const pineMatrices: THREE.Matrix4[] = [];
    const mapleMatrices: THREE.Matrix4[] = [];
    const shrubMatrices: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();

    // 1. 沿公路两侧密植前景松树、秋叶枫树与灌木（让树影直接投射在公路上！）
    for (let i = 0; i < ROAD_SAMPLES.length; i++) {
      const s = getRoadSampleAt(i);
      if (s.zone === "bridge" || s.zone === "tunnel") continue;

      for (const side of [-1, 1]) {
        // 靠湖一侧留出开阔湖景视野，只放低矮灌木和稀疏秋树
        if (side === 1 && (s.zone === "lakeside" || s.zone === "peak")) continue;
        const probeX = s.x + s.nx * side * 24;
        const probeZ = s.z + s.nz * side * 24;
        const gProbe = queryGround(probeX, probeZ, i);
        if (gProbe.surface === "water") continue;

        // 紧邻护栏外侧灌木
        if (rand() < 0.72) {
          const off = GUARDRAIL_OFFSET + 3.2 + rand() * 5.5;
          const sx = s.x + s.nx * side * off;
          const sz = s.z + s.nz * side * off;
          const g = queryGround(sx, sz, i);
          if (g.surface !== "water") {
            dummy.position.set(sx, g.height - 0.15, sz);
            dummy.rotation.set(0, rand() * Math.PI * 2, 0);
            const sc = 0.75 + rand() * 0.65;
            dummy.scale.set(sc, sc, sc);
            dummy.updateMatrix();
            shrubMatrices.push(dummy.matrix.clone());
          }
        }

        // 前景乔木（2~3 排错落林带）
        const treeCount = s.zone === "maple" || s.zone === "valley" ? 3 : 2;
        for (let t = 0; t < treeCount; t++) {
          if (rand() > 0.68) continue;
          const off = GUARDRAIL_OFFSET + 6.5 + t * 14 + rand() * 11;
          const tx = s.x + s.nx * side * off + (rand() - 0.5) * 6;
          const tz = s.z + s.nz * side * off + (rand() - 0.5) * 6;
          if (queryClosestRoad(tx, tz, i).distance < GUARDRAIL_OFFSET + 4.5) continue;
          const g = queryGround(tx, tz, i);
          if (g.surface === "water") continue;

          dummy.position.set(tx, g.height - 0.25, tz);
          dummy.rotation.set(0, rand() * Math.PI * 2, 0);
          const sc = 0.78 + rand() * 0.65;
          dummy.scale.set(sc, sc, sc);
          dummy.updateMatrix();

          const preferMaple = s.zone === "maple" || s.zone === "lakeside" || s.zone === "hairpin";
          if (rand() < (preferMaple ? 0.45 : 0.22)) {
            mapleMatrices.push(dummy.matrix.clone());
          } else {
            pineMatrices.push(dummy.matrix.clone());
          }
        }
      }
    }

    // 对岸密林沿等高线分布，留出湖面、赛道、桥梁净空。
    for (let i = 0; i < 1150; i++) {
      const x = rand() * 380 - 238;
      const z = rand() * 150 - 200;
      const g = queryGround(x, z);
      if (g.height < 0.5 || g.roadInfo.distance < 18) continue;
      dummy.position.set(x, g.height - 1, z);
      dummy.rotation.set(0, rand() * Math.PI, 0);
      dummy.scale.setScalar(0.42 + rand() * 0.7);
      dummy.updateMatrix();
      (rand() < 0.18 ? mapleMatrices : pineMatrices).push(dummy.matrix.clone());
    }
    const addInstanced = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      mats: THREE.Matrix4[],
      castShadow: boolean,
    ): void => {
      // 按空间分区，让视锥剔除能跳过背后的整片森林。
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
              0.65 + rand() * 0.65,
              0.62 + rand() * 0.55,
              0.6 + rand() * 0.4,
            ),
          );
        }
        inst.castShadow = castShadow;
        if (castShadow) this.trees.push(inst);
        inst.receiveShadow = true;
        this.scene.add(inst);
      }
    };

    const trunks = new THREE.CylinderGeometry(0.06, 0.24, 6, 6);
    trunks.translate(0, 2.8, 0);
    addInstanced(
      trunks,
      new THREE.MeshLambertMaterial({ color: 0x58402c }),
      [...pineMatrices, ...mapleMatrices],
      false,
    );
    const rocks = new THREE.DodecahedronGeometry(1, 0);
    const boulders = shrubMatrices
      .filter((_, i) => i % 3 === 0)
      .map((m) => m.clone().scale(new THREE.Vector3(1.6, 0.5 + rand() * 1.7, 1.35)));
    addInstanced(rocks, new THREE.MeshLambertMaterial({ color: 0x887666 }), boulders, false);
    addInstanced(pineGeo, makeFoliageMat(pineTex), pineMatrices, true);
    addInstanced(mapleGeo, makeFoliageMat(mapleTex), mapleMatrices, true);
    addInstanced(shrubGeo, makeFoliageMat(shrubTex), shrubMatrices, false);
  }

  /** 湖谷远空飘浮热气球（参考 APEX 远景纵深点缀） */
  private buildHotAirBalloons(): void {
    const envGeo = new THREE.SphereGeometry(10.5, 18, 14);
    envGeo.scale(1, 1.24, 1);
    const basketGeo = new THREE.BoxGeometry(2.6, 2.2, 2.6);
    const basketMat = new THREE.MeshStandardMaterial({ color: 0x3b2a1e, roughness: 0.9 });

    for (const b of HOT_AIR_BALLOONS) {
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
      this.scene.add(group);
      this.balloons.push({ group, baseY: b.y, phase: b.phase });
    }
  }

  /** 实时路面胎痕池（漂移或重刹时印在沥青路面） */
  private initSkidMarks(): void {
    const geo = new THREE.PlaneGeometry(0.42, 1.45);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x0b0e14,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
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

  public resetCameraSnap(): void {
    this.camInitialized = false;
  }

  public render(
    vehicle: VehicleState,
    braking: boolean,
    ghostPose: GhostFrame | null,
    dt: number,
    showcase = 0,
  ): void {
    this.elapsed += dt;

    // 1. 实时斜阳阴影相机跟随玩家（保证车身、路边树木、护栏的夕阳长影永远清晰锐利！）
    this.sunTarget.position.set(vehicle.x, vehicle.y, vehicle.z);
    this.sunLight.position.set(
      vehicle.x + this.sunDir.x * 135,
      vehicle.y + this.sunDir.y * 135,
      vehicle.z + this.sunDir.z * 135,
    );

    // 2. 玩家超跑位姿、悬架俯仰侧倾、前轮转向与车轮旋转
    this.carRoot.position.set(vehicle.x, vehicle.y, vehicle.z);
    this.carRoot.rotation.y = vehicle.yaw;
    this.carTiltGroup.rotation.order = "YXZ";
    this.carTiltGroup.rotation.x = vehicle.bodyPitch;
    this.carTiltGroup.rotation.z = vehicle.bodyRoll;

    for (const pivot of this.frontSteerPivots) {
      pivot.rotation.y = vehicle.steerVisual * 0.42;
    }
    for (const wheel of this.wheelSpinNodes) {
      // ferrari.glb 轮轴初始 X=-PI/2，递增旋转令车轮向前自然滚动
      wheel.rotation.x = -Math.PI / 2 - vehicle.wheelSpin;
    }
    if (this.steeringWheelNode) {
      this.steeringWheelNode.rotation.z = vehicle.steerVisual * 0.65;
    }

    // 刹车灯爆亮反馈
    this.tailLightMaterial.emissiveIntensity = braking ? 9.5 : vehicle.nitroActive ? 2.5 : 0.9;

    // 氙气前大灯照明跟随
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

    // 3. 幽灵超跑同步更新
    if (this.ghostReady && ghostPose) {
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

    // 5. 热气球柔和上下起伏
    for (const b of this.balloons) {
      b.group.position.y = b.baseY + Math.sin(this.elapsed * 0.45 + b.phase) * 4.5;
      b.group.rotation.y = this.elapsed * 0.06 + b.phase;
    }

    // 相机绕车体旋转而非滞后跟踪世界坐标，高速时也保持车身尺寸。
    const hood = this.cameraMode === "hood";
    const close = this.cameraMode === "close";
    const portrait = this.camera.aspect <= 1;
    const speed = Math.min(1, vehicle.speedKmh / 300);
    const turn = vehicle.angularVel;
    const angle = showcase * (0.87 + 0.09 * Math.sin(this.elapsed * 0.28));
    const heading = vehicle.yaw - angle;
    const fx = -Math.sin(heading);
    const fz = -Math.cos(heading);
    const trackDist = (close ? 5.55 : 6.35) + speed * 0.36;
    const dist = THREE.MathUtils.lerp(hood ? -0.42 : trackDist, 6.75, showcase);
    const height = THREE.MathUtils.lerp(
      hood ? 1.25 : close ? 1.53 : 2.12,
      portrait ? 1.84 : 1.61,
      showcase,
    );
    const pitch = Math.sin(vehicle.roadPitch);
    const shake = vehicle.impactIntensity * 0.09 + (vehicle.nitroActive ? 0.009 : 0);
    const side = THREE.MathUtils.clamp(vehicle.driftAngle * 1.3, -1, 1) * (1 - showcase);
    const offset = new THREE.Vector3(
      -fx * dist + rightX * side,
      height - pitch * dist * (1 - showcase),
      -fz * dist + rightZ * side,
    );
    const lookDist = THREE.MathUtils.lerp(hood ? 36 : 10, 0, showcase);
    const lead = THREE.MathUtils.clamp(turn * 2, -2.25, 2.25) * (1 - showcase);
    const look = new THREE.Vector3(
      fx * lookDist - rightX * lead,
      THREE.MathUtils.lerp(hood ? 1.12 : 1.16, portrait ? 0.87 : 1.04, showcase) + pitch * lookDist,
      fz * lookDist - rightZ * lead,
    );
    if (!this.camInitialized || showcase > 0 || dt >= 0.14) {
      this.camPos.copy(offset);
      this.camLook.copy(look);
      this.camInitialized = true;
    } else {
      this.camPos.lerp(offset, 1 - Math.exp(-dt * 12));
      this.camLook.lerp(look, 1 - Math.exp(-dt * 17));
    }
    const origin = new THREE.Vector3(vehicle.x, vehicle.y, vehicle.z);
    this.camera.position.copy(origin).add(this.camPos);
    this.camera.position.y += Math.sin(this.elapsed * 88) * shake;
    this.camera.lookAt(look.addVectors(origin, this.camLook));
    const drivingFov =
      (hood ? 68 : portrait ? 67 : 47) + speed * 10 + (vehicle.nitroActive ? 4 : 0);
    const menuFov = THREE.MathUtils.radToDeg(
      2 * Math.atan((portrait ? 0.495 : 0.73) / this.camera.aspect),
    );
    const desired = THREE.MathUtils.lerp(drivingFov, menuFov, showcase);
    this.camera.fov +=
      (desired - this.camera.fov) * (showcase > 0 || dt >= 0.14 ? 1 : 1 - Math.exp(-8 * dt));
    this.camera.updateProjectionMatrix();
    this.camera.projectionMatrix.elements[8] = portrait ? 0 : -0.393 * showcase;
    this.camera.projectionMatrix.elements[9] = THREE.MathUtils.lerp(
      hood ? 0 : -0.105,
      portrait ? -0.04 : 0.108,
      showcase,
    );
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
    this.sky.position.copy(this.camera.position);
    if (this.water) this.water.offset.y = this.elapsed * 0.014;
    for (const patch of this.trees) {
      const bounds = patch.boundingSphere;
      if (bounds)
        patch.visible =
          bounds.center.distanceToSquared(origin) < (bounds.radius + 230 + this.tier * 130) ** 2;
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
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
