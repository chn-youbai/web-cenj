/**
 * 霓虹地平线 — Three.js 写实霓虹夜景 3D 开放世界渲染器
 *
 * 视觉特色：
 * - 高对比度湿滑反光沥青公路（程序化雨夜路面贴图 + 发光双侧霓虹边界灯带）
 * - 霓虹摩天大楼夜景窗格 + 跨海霓虹悬索大桥 + 脉冲光环隧道 + 红岩沙丘
 * - 多部件 3D 跑车建模（真实车灯 SpotLight、刹车高亮尾灯条、可转向旋转车轮、底盘霓虹氛围灯）
 * - 双条 3D 尾灯拖尾光带（随速度/刹车/氮气动态拉伸增亮）
 * - 漂移胎烟与氮气火焰粒子池 + 动态速度感 FOV 与三视角切换
 */

import * as THREE from "three";
import type { HorizonCarSpec } from "./cars";
import type { VehicleState } from "./physics";
import {
  LANDMARKS,
  ROAD_HALF_WIDTH,
  ROAD_SAMPLES,
  ROAD_TOTAL_LENGTH,
  SPEED_TRAPS,
  STUNT_RAMPS,
  WATER_LEVEL,
  WORLD_OBSTACLES,
  getCheckpointAt,
  getRoadSampleAt,
  queryGround,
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

interface TrailSample {
  x: number;
  y: number;
  z: number;
  rx: number;
  rz: number;
  alpha: number;
}

function createWetRoadTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    // 湿润深色反光沥青基底
    ctx.fillStyle = "#101522";
    ctx.fillRect(0, 0, 512, 512);

    // 细腻沥青颗粒与反光水渍条纹
    for (let i = 0; i < 4800; i++) {
      const x = (i * 97) % 512;
      const y = (i * 193) % 512;
      const bright = i % 7 === 0 ? 44 : 24;
      ctx.fillStyle = `rgba(${bright}, ${bright + 10}, ${bright + 28}, 0.25)`;
      ctx.fillRect(x, y, 2, 6);
    }

    // 两侧湿润反光车辙带
    const sheen1 = ctx.createLinearGradient(0, 0, 512, 0);
    sheen1.addColorStop(0, "rgba(0, 229, 255, 0.14)");
    sheen1.addColorStop(0.18, "rgba(255, 255, 255, 0.04)");
    sheen1.addColorStop(0.5, "rgba(0, 0, 0, 0.0)");
    sheen1.addColorStop(0.82, "rgba(255, 255, 255, 0.04)");
    sheen1.addColorStop(1, "rgba(255, 42, 133, 0.14)");
    ctx.fillStyle = sheen1;
    ctx.fillRect(0, 0, 512, 512);

    // 两侧霓虹实线边缘
    ctx.fillStyle = "#00f0ff";
    ctx.fillRect(14, 0, 8, 512);
    ctx.fillStyle = "#ff2a85";
    ctx.fillRect(490, 0, 8, 512);

    // 双黄/琥珀中心实线 + 虚线车道线
    ctx.fillStyle = "rgba(255, 196, 61, 0.78)";
    ctx.fillRect(250, 0, 4, 512);
    ctx.fillRect(258, 0, 4, 512);

    ctx.fillStyle = "rgba(215, 232, 255, 0.55)";
    for (let y = 16; y < 512; y += 96) {
      ctx.fillRect(132, y, 5, 46);
      ctx.fillRect(375, y, 5, 46);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBuildingTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#090d19";
    ctx.fillRect(0, 0, 256, 512);

    const palette = ["#00e5ff", "#ff3b9a", "#ffd166", "#7dd3fc", "#c084fc"];
    const cols = 8;
    const rows = 28;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const hash = (r * 31 + c * 17 + r * c * 7) % 19;
        if (hash < 7) {
          ctx.fillStyle = palette[hash % palette.length] ?? "#00e5ff";
          ctx.globalAlpha = 0.45 + (hash % 4) * 0.14;
          ctx.fillRect(10 + c * 30, 8 + r * 18, 18, 9);
        } else {
          ctx.fillStyle = "#162038";
          ctx.globalAlpha = 0.55;
          ctx.fillRect(10 + c * 30, 8 + r * 18, 18, 9);
        }
      }
    }
    ctx.globalAlpha = 1;
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createRampTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#141a2e";
    ctx.fillRect(0, 0, 256, 512);
    ctx.strokeStyle = "#00f0ff";
    ctx.lineWidth = 10;
    ctx.strokeRect(8, 8, 240, 496);

    // 发光箭头指示条
    ctx.strokeStyle = "#ff9e1b";
    ctx.lineWidth = 14;
    for (let y = 80; y < 480; y += 96) {
      ctx.beginPath();
      ctx.moveTo(46, y + 36);
      ctx.lineTo(128, y - 24);
      ctx.lineTo(210, y + 36);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSkyTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0.0, "#02040c");
    grad.addColorStop(0.32, "#070b1f");
    grad.addColorStop(0.47, "#16113b");
    grad.addColorStop(0.51, "#411552");
    grad.addColorStop(0.54, "#0d2948");
    grad.addColorStop(0.65, "#050914");
    grad.addColorStop(1.0, "#02040a");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 512);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class HorizonScene {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;

  private readonly carRoot = new THREE.Group();
  private readonly carBodyGroup = new THREE.Group();
  private wheelMeshes: THREE.Object3D[] = [];
  private frontWheelPivots: THREE.Object3D[] = [];
  private tailLightMat: THREE.MeshStandardMaterial | null = null;
  private underglowMat: THREE.MeshBasicMaterial | null = null;
  private underglowLight: THREE.PointLight | null = null;
  private headlightSpot: THREE.SpotLight;
  private headlightTarget = new THREE.Object3D();

  // 双条 3D 霓虹尾灯拖尾丝带
  private readonly trailMaxPoints = 26;
  private leftTrailSamples: TrailSample[] = [];
  private rightTrailSamples: TrailSample[] = [];
  private leftTrailMesh: THREE.Mesh;
  private rightTrailMesh: THREE.Mesh;
  private trailMat: THREE.MeshBasicMaterial;

  // 粒子池（胎烟 / 氮气火舌）
  private particles: ParticleSlot[] = [];
  private particleCursor = 0;
  private smokeAccum = 0;

  // 动态打卡点光环 + 环道计时赛目标检查点光柱与车顶指引箭头
  private landmarkRings: THREE.Mesh[] = [];
  private checkpointBeaconGroup = new THREE.Group();
  private checkpointRing: THREE.Mesh;
  private navArrowMesh: THREE.Mesh;
  private tunnelArches: THREE.MeshStandardMaterial[] = [];

  // 相机状态
  private cameraMode: CameraMode = "chase";
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private camInitialized = false;
  private elapsed = 0;

  constructor(container: HTMLElement) {
    this.container = container;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || 1280, container.clientHeight || 720);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    container.insertBefore(this.renderer.domElement, container.firstChild);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x050814);
    this.scene.fog = new THREE.FogExp2(0x070b1a, 0.0021);

    this.camera = new THREE.PerspectiveCamera(
      64,
      (container.clientWidth || 1280) / Math.max(1, container.clientHeight || 720),
      0.3,
      1400,
    );

    // 夜景照明系统
    const hemi = new THREE.HemisphereLight(0x4b6cb7, 0x161124, 0.9);
    this.scene.add(hemi);

    const moonLight = new THREE.DirectionalLight(0x88b4ff, 1.15);
    moonLight.position.set(180, 260, -140);
    this.scene.add(moonLight);

    const magentaRim = new THREE.DirectionalLight(0xff2a85, 0.45);
    magentaRim.position.set(-220, 90, 200);
    this.scene.add(magentaRim);

    // 车头真实聚光灯
    this.headlightSpot = new THREE.SpotLight(0xdbf6ff, 95, 130, Math.PI * 0.24, 0.55, 1.45);
    this.scene.add(this.headlightSpot);
    this.scene.add(this.headlightTarget);
    this.headlightSpot.target = this.headlightTarget;

    // 构建开放世界场景
    this.buildSkyAndStars();
    this.buildTerrainAndWater();
    this.buildHighwayAndBridges();
    this.buildRampsAndSpeedTraps();
    this.buildLandmarksAndBuildings();

    // 车辆节点
    this.carRoot.add(this.carBodyGroup);
    this.scene.add(this.carRoot);

    // 尾灯拖尾光带
    this.trailMat = new THREE.MeshBasicMaterial({
      color: 0xff2255,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.leftTrailMesh = this.createRibbonMesh();
    this.rightTrailMesh = this.createRibbonMesh();
    this.scene.add(this.leftTrailMesh);
    this.scene.add(this.rightTrailMesh);

    // 粒子池
    this.initParticlePool();

    // 环道检查点巨型霓虹光门 + 车顶指路箭头
    this.checkpointRing = this.buildCheckpointBeacon();
    this.navArrowMesh = this.buildNavArrow();
    this.scene.add(this.navArrowMesh);
  }

  private createRibbonMesh(): THREE.Mesh {
    const geom = new THREE.BufferGeometry();
    const maxVerts = this.trailMaxPoints * 2;
    const positions = new Float32Array(maxVerts * 3);
    geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const indices: number[] = [];
    for (let i = 0; i < this.trailMaxPoints - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
    geom.setIndex(indices);
    const mesh = new THREE.Mesh(geom, this.trailMat);
    mesh.frustumCulled = false;
    return mesh;
  }

  private initParticlePool(): void {
    const geom = new THREE.DodecahedronGeometry(0.45, 0);
    for (let i = 0; i < 64; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x94a3b8,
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
        scaleStart: 0.4,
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
    mat.opacity = 0.68;
    slot.vx = vx;
    slot.vy = vy;
    slot.vz = vz;
    slot.life = maxLife;
    slot.maxLife = maxLife;
    slot.scaleStart = scaleStart;
    slot.scaleEnd = scaleEnd;
  }

  private buildSkyAndStars(): void {
    const skyGeo = new THREE.SphereGeometry(950, 24, 16);
    const skyMat = new THREE.MeshBasicMaterial({
      map: createSkyTexture(),
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
    });
    const skyDome = new THREE.Mesh(skyGeo, skyMat);
    this.scene.add(skyDome);

    // 星空点阵
    const starCount = 1100;
    const starPositions = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const theta = ((i * 1.6180339) % 1) * Math.PI * 2;
      const phi = Math.acos(0.18 + ((i * 0.381966) % 0.82));
      const r = 820;
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = r * Math.cos(phi);
      starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
    const starMat = new THREE.PointsMaterial({
      color: 0xdbeafe,
      size: 2.2,
      fog: false,
      transparent: true,
      opacity: 0.82,
    });
    this.scene.add(new THREE.Points(starGeo, starMat));

    // 地平线赛博弯月/冷光圆盘
    const moon = new THREE.Mesh(
      new THREE.CircleGeometry(36, 32),
      new THREE.MeshBasicMaterial({ color: 0xe0f2fe, fog: false }),
    );
    moon.position.set(420, 280, -560);
    moon.lookAt(0, 0, 0);
    this.scene.add(moon);
  }

  private buildTerrainAndWater(): void {
    const size = 1040;
    const segs = 96;
    const geo = new THREE.PlaneGeometry(size, size, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const g = queryGround(x, z);
      const y = g.surface === "road" ? g.height - 0.18 : g.surface === "water" ? -3.4 : g.height;
      pos.setY(i, y);

      if (x < -105 && z > -190 && z < 210) {
        // 西侧红岩夜景沙丘
        c.setRGB(0.24, 0.14, 0.13);
      } else if (x > 215 || z > 215) {
        // 海岸深蓝砂石
        c.setRGB(0.06, 0.1, 0.18);
      } else {
        // 都市暗夜沥青广场
        c.setRGB(0.06, 0.08, 0.14);
      }
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }

    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.18,
    });
    const terrainMesh = new THREE.Mesh(geo, terrainMat);
    this.scene.add(terrainMesh);

    // 细密赛博网格线叠加（微弱霓虹地面反光质感）
    const grid = new THREE.GridHelper(900, 45, 0x164e63, 0x0f172a);
    grid.position.y = 0.04;
    const gridMat = grid.material as THREE.Material;
    gridMat.transparent = true;
    gridMat.opacity = 0.18;
    this.scene.add(grid);

    // 东侧与南侧霓虹倒影海湾
    const waterGeo = new THREE.PlaneGeometry(1100, 1100);
    waterGeo.rotateX(-Math.PI / 2);
    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x061529,
      emissive: 0x041224,
      emissiveIntensity: 0.7,
      roughness: 0.12,
      metalness: 0.92,
    });
    const water = new THREE.Mesh(waterGeo, waterMat);
    water.position.set(160, WATER_LEVEL, 120);
    this.scene.add(water);
  }

  private buildHighwayAndBridges(): void {
    const n = ROAD_SAMPLES.length;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= n; i++) {
      const s = getRoadSampleAt(i);
      const dist = i === n ? ROAD_TOTAL_LENGTH : s.dist;
      const vCoord = dist / 18;

      const lx = s.x - s.nx * ROAD_HALF_WIDTH;
      const lz = s.z - s.nz * ROAD_HALF_WIDTH;
      const rx = s.x + s.nx * ROAD_HALF_WIDTH;
      const rz = s.z + s.nz * ROAD_HALF_WIDTH;

      positions.push(lx, s.y + 0.05, lz);
      positions.push(rx, s.y + 0.05, rz);
      uvs.push(0, vCoord, 1, vCoord);

      if (i < n) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, b, d, c);
      }
    }

    const roadGeo = new THREE.BufferGeometry();
    roadGeo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    roadGeo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    roadGeo.setIndex(indices);
    roadGeo.computeVertexNormals();

    const roadTex = createWetRoadTexture();
    const roadMat = new THREE.MeshStandardMaterial({
      map: roadTex,
      roughness: 0.24,
      metalness: 0.62,
    });
    const roadMesh = new THREE.Mesh(roadGeo, roadMat);
    this.scene.add(roadMesh);

    // 跨海大桥桥墩 + 霓虹斜拉索主塔 + 光环隧道发光拱门 + 路灯
    const pillarMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.4,
      metalness: 0.7,
    });
    const cyanGlowMat = new THREE.MeshStandardMaterial({
      color: 0x00f0ff,
      emissive: 0x00f0ff,
      emissiveIntensity: 2.2,
      roughness: 0.2,
    });
    const magentaGlowMat = new THREE.MeshStandardMaterial({
      color: 0xff2a85,
      emissive: 0xff2a85,
      emissiveIntensity: 2.2,
      roughness: 0.2,
    });

    const poleGeo = new THREE.CylinderGeometry(0.16, 0.22, 8.5, 6);
    const lampBulbGeo = new THREE.BoxGeometry(1.8, 0.25, 0.45);
    const bridgePierGeo = new THREE.BoxGeometry(3.2, 14, 3.2);
    const archGeo = new THREE.TorusGeometry(ROAD_HALF_WIDTH + 1.8, 0.42, 8, 28, Math.PI);

    for (let i = 0; i < n; i++) {
      const s = getRoadSampleAt(i);
      const yaw = Math.atan2(-s.tx, -s.tz);

      // 跨海大桥段：桥墩、主塔与斜拉灯带
      if (s.zone === "bridge") {
        if (i % 6 === 0) {
          const pier = new THREE.Mesh(bridgePierGeo, pillarMat);
          pier.position.set(s.x, s.y - 7.1, s.z);
          pier.rotation.y = yaw;
          this.scene.add(pier);
        }
        if (i === 72 || i === 90) {
          const towerGroup = new THREE.Group();
          towerGroup.position.set(s.x, s.y, s.z);
          towerGroup.rotation.y = yaw;
          const colGeo = new THREE.BoxGeometry(1.6, 36, 1.6);
          const leftCol = new THREE.Mesh(colGeo, pillarMat);
          leftCol.position.set(-(ROAD_HALF_WIDTH + 1.4), 16, 0);
          const rightCol = new THREE.Mesh(colGeo, pillarMat);
          rightCol.position.set(ROAD_HALF_WIDTH + 1.4, 16, 0);
          const crossBeam = new THREE.Mesh(
            new THREE.BoxGeometry(ROAD_HALF_WIDTH * 2 + 4.4, 1.4, 1.6),
            cyanGlowMat,
          );
          crossBeam.position.set(0, 29, 0);
          towerGroup.add(leftCol, rightCol, crossBeam);
          this.scene.add(towerGroup);
        }
      }

      // 霓虹光环隧道段：连续脉冲发光拱门
      if (s.zone === "tunnel" && i % 3 === 0) {
        const isCyan = (i / 3) % 2 === 0;
        const mat = (isCyan ? cyanGlowMat : magentaGlowMat).clone();
        this.tunnelArches.push(mat);
        const arch = new THREE.Mesh(archGeo, mat);
        arch.position.set(s.x, s.y, s.z);
        arch.rotation.y = yaw;
        this.scene.add(arch);
      }

      // 都市与海岸路灯
      if ((s.zone === "downtown" || s.zone === "coast") && i % 8 === 0) {
        for (const side of [-1, 1]) {
          const lx = s.x + s.nx * side * (ROAD_HALF_WIDTH + 1.8);
          const lz = s.z + s.nz * side * (ROAD_HALF_WIDTH + 1.8);
          const pole = new THREE.Mesh(poleGeo, pillarMat);
          pole.position.set(lx, s.y + 4.2, lz);
          this.scene.add(pole);

          const bulb = new THREE.Mesh(lampBulbGeo, side < 0 ? cyanGlowMat : magentaGlowMat);
          bulb.position.set(
            s.x + s.nx * side * (ROAD_HALF_WIDTH + 0.8),
            s.y + 8.3,
            s.z + s.nz * side * (ROAD_HALF_WIDTH + 0.8),
          );
          bulb.rotation.y = yaw;
          this.scene.add(bulb);
        }
      }
    }
  }

  private buildRampsAndSpeedTraps(): void {
    const rampTex = createRampTexture();
    const rampDeckMat = new THREE.MeshStandardMaterial({
      map: rampTex,
      emissive: 0x1a3852,
      emissiveIntensity: 0.8,
      roughness: 0.3,
      metalness: 0.5,
    });
    const rampSideMat = new THREE.MeshStandardMaterial({
      color: 0x111827,
      emissive: 0xff9e1b,
      emissiveIntensity: 0.35,
      roughness: 0.5,
    });

    for (const ramp of STUNT_RAMPS) {
      const group = new THREE.Group();
      group.position.set(ramp.x, ramp.baseY, ramp.z);
      group.rotation.y = ramp.yaw;

      // 楔形跳台几何体（局部坐标系：+Z 入口 -> -Z 飞跃唇口）
      const halfW = ramp.width * 0.5;
      const halfL = ramp.length * 0.5;
      const shape = new THREE.Shape();
      shape.moveTo(-halfL, 0);
      shape.lineTo(halfL, 0);
      shape.lineTo(halfL, ramp.height);
      shape.closePath();

      const extrudeGeo = new THREE.ExtrudeGeometry(shape, {
        depth: ramp.width,
        bevelEnabled: false,
      });
      // 将侧剖面旋转对齐：X->-Z(forward), Z->X(width)
      extrudeGeo.translate(0, 0, -halfW);
      extrudeGeo.rotateY(Math.PI / 2);

      const wedge = new THREE.Mesh(extrudeGeo, rampSideMat);
      group.add(wedge);

      const deckLen = Math.hypot(ramp.length, ramp.height);
      const deckPitch = Math.atan2(ramp.height, ramp.length);
      const deck = new THREE.Mesh(new THREE.PlaneGeometry(ramp.width, deckLen), rampDeckMat);
      deck.position.set(0, ramp.height * 0.5 + 0.08, 0);
      deck.rotation.x = -Math.PI / 2 + deckPitch;
      group.add(deck);

      this.scene.add(group);
    }

    // 激光测速门
    const gatePostMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      metalness: 0.8,
      roughness: 0.3,
    });
    const laserBarMat = new THREE.MeshStandardMaterial({
      color: 0x00f0ff,
      emissive: 0x00f0ff,
      emissiveIntensity: 3.0,
    });

    for (const trap of SPEED_TRAPS) {
      const ground = queryGround(trap.x, trap.z);
      const yaw = Math.atan2(-trap.tx, -trap.tz);
      const group = new THREE.Group();
      group.position.set(trap.x, ground.height, trap.z);
      group.rotation.y = yaw;

      const halfW = trap.width * 0.5;
      const postGeo = new THREE.BoxGeometry(0.9, 10.5, 0.9);
      const leftPost = new THREE.Mesh(postGeo, gatePostMat);
      leftPost.position.set(-halfW, 5.25, 0);
      const rightPost = new THREE.Mesh(postGeo, gatePostMat);
      rightPost.position.set(halfW, 5.25, 0);

      const topBar = new THREE.Mesh(new THREE.BoxGeometry(trap.width + 1.8, 1.1, 1.2), laserBarMat);
      topBar.position.set(0, 10.4, 0);

      const scanBeam = new THREE.Mesh(
        new THREE.PlaneGeometry(trap.width, 9.6),
        new THREE.MeshBasicMaterial({
          color: 0x00f0ff,
          transparent: true,
          opacity: 0.12,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      );
      scanBeam.position.set(0, 4.9, 0);

      group.add(leftPost, rightPost, topBar, scanBeam);
      this.scene.add(group);
    }
  }

  private buildLandmarksAndBuildings(): void {
    const bldTex = createBuildingTexture();
    const towerMat = new THREE.MeshStandardMaterial({
      map: bldTex,
      emissiveMap: bldTex,
      emissive: 0xffffff,
      emissiveIntensity: 0.72,
      roughness: 0.35,
      metalness: 0.65,
    });
    const rockMat = new THREE.MeshStandardMaterial({
      color: 0x4a2924,
      roughness: 0.92,
      metalness: 0.08,
    });
    const neonTrimColors = [0x00f0ff, 0xff2a85, 0xa855f7, 0xff9e1b];

    for (let i = 0; i < WORLD_OBSTACLES.length; i++) {
      const ob = WORLD_OBSTACLES[i];
      if (!ob) continue;
      const baseY = queryGround(ob.x, ob.z).height;
      if (ob.kind === "tower") {
        const mesh = new THREE.Mesh(
          new THREE.BoxGeometry(ob.halfW * 2, ob.height, ob.halfD * 2),
          towerMat,
        );
        mesh.position.set(ob.x, baseY + ob.height * 0.5 - 0.5, ob.z);
        this.scene.add(mesh);

        // 摩天楼顶霓虹灯带
        const trimColor = neonTrimColors[i % neonTrimColors.length] ?? 0x00f0ff;
        const trim = new THREE.Mesh(
          new THREE.BoxGeometry(ob.halfW * 2 + 0.35, 0.75, ob.halfD * 2 + 0.35),
          new THREE.MeshBasicMaterial({ color: trimColor }),
        );
        trim.position.set(ob.x, baseY + ob.height - 0.8, ob.z);
        this.scene.add(trim);
      } else {
        const rock = new THREE.Mesh(
          new THREE.DodecahedronGeometry(Math.max(ob.halfW, ob.halfD) * 0.95, 0),
          rockMat,
        );
        rock.scale.set(1, ob.height / Math.max(ob.halfW, ob.halfD), 1);
        rock.position.set(ob.x, baseY + ob.height * 0.36, ob.z);
        rock.rotation.y = i * 1.1;
        this.scene.add(rock);
      }
    }

    // 5 个自由漫游打卡风景点悬浮光环
    const ringGeo = new THREE.TorusGeometry(6.5, 0.25, 10, 36);
    for (const lm of LANDMARKS) {
      const y = queryGround(lm.x, lm.z).height;
      const ringMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(lm.color),
        transparent: true,
        opacity: 0.78,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.position.set(lm.x, y + 11, lm.z);
      ring.rotation.x = Math.PI * 0.12;
      this.scene.add(ring);
      this.landmarkRings.push(ring);
    }
  }

  private buildCheckpointBeacon(): THREE.Mesh {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(11, 0.45, 10, 40),
      new THREE.MeshBasicMaterial({
        color: 0xffd166,
        transparent: true,
        opacity: 0.92,
      }),
    );
    ring.position.y = 7.2;

    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(7.5, 9.5, 80, 20, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0xffd166,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    beam.position.y = 40;

    this.checkpointBeaconGroup.add(ring, beam);
    this.checkpointBeaconGroup.visible = false;
    this.scene.add(this.checkpointBeaconGroup);
    return ring;
  }

  private buildNavArrow(): THREE.Mesh {
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(0.65, 1.8, 4),
      new THREE.MeshBasicMaterial({
        color: 0xffd166,
        transparent: true,
        opacity: 0.9,
      }),
    );
    cone.rotation.x = -Math.PI / 2;
    cone.visible = false;
    return cone;
  }

  /** 根据车型与涂装动态重建 3D 赛车模型 */
  public setCarAppearance(car: HorizonCarSpec, paintHex: string, underglowHex: string): void {
    while (this.carBodyGroup.children.length > 0) {
      const child = this.carBodyGroup.children[0];
      if (!child) break;
      this.carBodyGroup.remove(child);
    }
    this.wheelMeshes = [];
    this.frontWheelPivots = [];

    const isRally = car.bodyStyle === "rally";
    const isHyper = car.bodyStyle === "hyper";
    const isDrift = car.bodyStyle === "drift";

    const rideLift = isRally ? 0.34 : isHyper ? 0.12 : 0.18;
    const bodyWidth = isHyper ? 2.18 : isRally ? 2.15 : 2.04;
    const bodyLen = isHyper ? 4.75 : isRally ? 4.4 : 4.55;
    const bodyHeight = isRally ? 0.72 : isHyper ? 0.52 : 0.58;

    const paintMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(paintHex),
      metalness: 0.72,
      roughness: 0.22,
    });
    const carbonMat = new THREE.MeshStandardMaterial({
      color: 0x111522,
      metalness: 0.5,
      roughness: 0.45,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x0b1628,
      metalness: 0.92,
      roughness: 0.08,
    });
    const headLightMat = new THREE.MeshStandardMaterial({
      color: 0xe6fbff,
      emissive: 0xa5f3fc,
      emissiveIntensity: 4.5,
    });
    this.tailLightMat = new THREE.MeshStandardMaterial({
      color: 0xff2244,
      emissive: 0xff1133,
      emissiveIntensity: 3.4,
    });

    // 主车身底盘
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(bodyWidth, bodyHeight, bodyLen), paintMat);
    chassis.position.set(0, rideLift + bodyHeight * 0.5, 0);
    this.carBodyGroup.add(chassis);

    // 车头低趴前唇
    const nose = new THREE.Mesh(
      new THREE.BoxGeometry(bodyWidth * 0.96, bodyHeight * 0.55, 0.9),
      carbonMat,
    );
    nose.position.set(0, rideLift + bodyHeight * 0.28, -bodyLen * 0.5 - 0.15);
    this.carBodyGroup.add(nose);

    // 驾驶舱玻璃罩
    const cabinW = bodyWidth * 0.82;
    const cabinH = isRally ? 0.62 : isHyper ? 0.42 : 0.48;
    const cabinL = isRally ? 2.15 : 1.85;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(cabinW, cabinH, cabinL), glassMat);
    cabin.position.set(0, rideLift + bodyHeight + cabinH * 0.44, isHyper ? 0.18 : 0.1);
    this.carBodyGroup.add(cabin);

    // 车顶涂装盖板
    const roof = new THREE.Mesh(
      new THREE.BoxGeometry(cabinW * 0.92, 0.09, cabinL * 0.72),
      paintMat,
    );
    roof.position.set(0, rideLift + bodyHeight + cabinH * 0.88, isHyper ? 0.2 : 0.12);
    this.carBodyGroup.add(roof);

    // 尾翼（漂移/超跑高 GT 尾翼，越野加车顶灯条）
    if (isRally) {
      const rack = new THREE.Mesh(new THREE.BoxGeometry(cabinW * 0.9, 0.18, 0.24), headLightMat);
      rack.position.set(0, rideLift + bodyHeight + cabinH + 0.08, -0.35);
      this.carBodyGroup.add(rack);
    } else {
      const wingH = isDrift ? 0.54 : isHyper ? 0.42 : 0.34;
      const wingBlade = new THREE.Mesh(
        new THREE.BoxGeometry(bodyWidth * 1.04, 0.08, 0.36),
        carbonMat,
      );
      wingBlade.position.set(0, rideLift + bodyHeight + wingH, bodyLen * 0.46);
      const strutGeo = new THREE.BoxGeometry(0.08, wingH, 0.24);
      const strutL = new THREE.Mesh(strutGeo, carbonMat);
      strutL.position.set(-bodyWidth * 0.32, rideLift + bodyHeight + wingH * 0.5, bodyLen * 0.45);
      const strutR = new THREE.Mesh(strutGeo, carbonMat);
      strutR.position.set(bodyWidth * 0.32, rideLift + bodyHeight + wingH * 0.5, bodyLen * 0.45);
      this.carBodyGroup.add(wingBlade, strutL, strutR);
    }

    // LED 前大灯
    const hlGeo = new THREE.BoxGeometry(0.46, 0.14, 0.12);
    const hlL = new THREE.Mesh(hlGeo, headLightMat);
    hlL.position.set(-bodyWidth * 0.34, rideLift + bodyHeight * 0.65, -bodyLen * 0.5 - 0.02);
    const hlR = new THREE.Mesh(hlGeo, headLightMat);
    hlR.position.set(bodyWidth * 0.34, rideLift + bodyHeight * 0.65, -bodyLen * 0.5 - 0.02);
    this.carBodyGroup.add(hlL, hlR);

    // 贯穿式 LED 霓虹尾灯条
    const tailBar = new THREE.Mesh(
      new THREE.BoxGeometry(bodyWidth * 0.9, 0.15, 0.12),
      this.tailLightMat,
    );
    tailBar.position.set(0, rideLift + bodyHeight * 0.66, bodyLen * 0.5 + 0.02);
    this.carBodyGroup.add(tailBar);

    // 四只车轮（含霓虹轮毂圈 + 前轮转向枢轴）
    const wheelR = isRally ? 0.48 : 0.39;
    const wheelW = isRally ? 0.36 : 0.3;
    const tireGeo = new THREE.CylinderGeometry(wheelR, wheelR, wheelW, 16);
    tireGeo.rotateZ(Math.PI / 2);
    const rimGeo = new THREE.CylinderGeometry(wheelR * 0.62, wheelR * 0.62, wheelW + 0.02, 10);
    rimGeo.rotateZ(Math.PI / 2);

    const tireMat = new THREE.MeshStandardMaterial({ color: 0x0b0f18, roughness: 0.85 });
    const rimMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      emissive: new THREE.Color(paintHex),
      emissiveIntensity: 0.45,
      metalness: 0.85,
      roughness: 0.2,
    });

    const wheelCoords: [number, number, boolean][] = [
      [-bodyWidth * 0.51, -bodyLen * 0.31, true],
      [bodyWidth * 0.51, -bodyLen * 0.31, true],
      [-bodyWidth * 0.51, bodyLen * 0.31, false],
      [bodyWidth * 0.51, bodyLen * 0.31, false],
    ];

    for (const [wx, wz, isFront] of wheelCoords) {
      const pivot = new THREE.Group();
      pivot.position.set(wx, wheelR, wz);

      const spinGroup = new THREE.Group();
      const tire = new THREE.Mesh(tireGeo, tireMat);
      const rim = new THREE.Mesh(rimGeo, rimMat);
      spinGroup.add(tire, rim);
      pivot.add(spinGroup);

      this.carBodyGroup.add(pivot);
      this.wheelMeshes.push(spinGroup);
      if (isFront) {
        this.frontWheelPivots.push(pivot);
      }
    }

    // 底部霓虹氛围灯（Underglow）
    const hasGlow = Boolean(underglowHex);
    const glowColor = new THREE.Color(hasGlow ? underglowHex : "#000000");
    this.underglowMat = new THREE.MeshBasicMaterial({
      color: glowColor,
      transparent: true,
      opacity: hasGlow ? 0.42 : 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const glowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(bodyWidth * 1.4, bodyLen * 1.2),
      this.underglowMat,
    );
    glowPlane.rotation.x = -Math.PI / 2;
    glowPlane.position.y = 0.08;
    this.carBodyGroup.add(glowPlane);

    if (this.underglowLight) {
      this.carBodyGroup.remove(this.underglowLight);
    }
    this.underglowLight = new THREE.PointLight(glowColor, hasGlow ? 10 : 0, 12, 1.8);
    this.underglowLight.position.set(0, 0.45, 0);
    this.carBodyGroup.add(this.underglowLight);
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
  }

  public cycleCameraMode(): CameraMode {
    const order: CameraMode[] = ["chase", "close", "hood"];
    const next = order[(order.indexOf(this.cameraMode) + 1) % order.length] ?? "chase";
    this.cameraMode = next;
    return next;
  }

  public resetTrails(): void {
    this.leftTrailSamples = [];
    this.rightTrailSamples = [];
  }

  public setActiveCheckpoint(checkpointIndex: number | null): void {
    if (checkpointIndex === null) {
      this.checkpointBeaconGroup.visible = false;
      this.navArrowMesh.visible = false;
      return;
    }
    const cp = getCheckpointAt(checkpointIndex);
    this.checkpointBeaconGroup.visible = true;
    this.checkpointBeaconGroup.position.set(cp.x, cp.y, cp.z);
    this.checkpointBeaconGroup.rotation.y = Math.atan2(-cp.tx, -cp.tz);
    this.navArrowMesh.visible = true;
  }

  private updateRibbonGeometry(mesh: THREE.Mesh, samples: TrailSample[]): void {
    const geom = mesh.geometry as THREE.BufferGeometry;
    const pos = geom.attributes.position as THREE.BufferAttribute;
    const count = samples.length;

    if (count < 2) {
      mesh.visible = false;
      return;
    }
    mesh.visible = true;

    for (let i = 0; i < this.trailMaxPoints; i++) {
      const s = samples[Math.min(i, count - 1)];
      if (!s) continue;
      const fade = 1 - i / Math.max(1, count - 1);
      const halfThick = 0.14 * fade + 0.02;
      pos.setXYZ(i * 2, s.x - s.rx * halfThick, s.y, s.z - s.rz * halfThick);
      pos.setXYZ(i * 2 + 1, s.x + s.rx * halfThick, s.y, s.z + s.rz * halfThick);
    }
    pos.needsUpdate = true;
  }

  public render(
    vehicle: VehicleState,
    braking: boolean,
    activeCheckpointIndex: number | null,
    dt: number,
  ): void {
    this.elapsed += dt;

    // 车辆位置与姿态
    this.carRoot.position.set(vehicle.x, vehicle.y, vehicle.z);
    this.carRoot.rotation.y = vehicle.yaw;
    this.carBodyGroup.rotation.z = vehicle.bodyRoll;
    this.carBodyGroup.rotation.x = vehicle.bodyPitch;

    for (const pivot of this.frontWheelPivots) {
      pivot.rotation.y = vehicle.steerVisual * 0.44;
    }
    for (const wheel of this.wheelMeshes) {
      wheel.rotation.x = -vehicle.wheelSpin;
    }

    // 刹车灯高亮 & 氮气色彩变化
    if (this.tailLightMat) {
      this.tailLightMat.emissiveIntensity = braking ? 7.5 : vehicle.nitroActive ? 5.6 : 3.2;
      this.tailLightMat.emissive.setHex(vehicle.nitroActive ? 0xff2a9d : 0xff1133);
    }

    // 前大灯聚光灯跟随车辆
    const fwdX = -Math.sin(vehicle.yaw);
    const fwdZ = -Math.cos(vehicle.yaw);
    const rightX = Math.cos(vehicle.yaw);
    const rightZ = -Math.sin(vehicle.yaw);

    this.headlightSpot.position.set(
      vehicle.x + fwdX * 1.9,
      vehicle.y + 1.15,
      vehicle.z + fwdZ * 1.9,
    );
    this.headlightTarget.position.set(
      vehicle.x + fwdX * 36,
      vehicle.y - 0.5,
      vehicle.z + fwdZ * 36,
    );

    // 尾灯 3D 霓虹拖尾采样（速度 > 45 km/h 或氮气开启时呈现鲜明拖尾）
    const tailRearX = vehicle.x - fwdX * 2.3;
    const tailRearZ = vehicle.z - fwdZ * 2.3;
    const tailY = vehicle.y + 0.65;
    const showTrail = vehicle.speedKmh > 38 || vehicle.nitroActive || braking;

    if (showTrail) {
      this.leftTrailSamples.unshift({
        x: tailRearX - rightX * 0.72,
        y: tailY,
        z: tailRearZ - rightZ * 0.72,
        rx: rightX,
        rz: rightZ,
        alpha: 1,
      });
      this.rightTrailSamples.unshift({
        x: tailRearX + rightX * 0.72,
        y: tailY,
        z: tailRearZ + rightZ * 0.72,
        rx: rightX,
        rz: rightZ,
        alpha: 1,
      });
      if (this.leftTrailSamples.length > this.trailMaxPoints) {
        this.leftTrailSamples.pop();
        this.rightTrailSamples.pop();
      }
    } else if (this.leftTrailSamples.length > 0) {
      this.leftTrailSamples.pop();
      this.rightTrailSamples.pop();
    }

    this.trailMat.color.setHex(vehicle.nitroActive ? 0x00f0ff : braking ? 0xff1744 : 0xff2a6d);
    this.trailMat.opacity = Math.min(0.86, 0.2 + vehicle.speedKmh / 360 + (braking ? 0.25 : 0));
    this.updateRibbonGeometry(this.leftTrailMesh, this.leftTrailSamples);
    this.updateRibbonGeometry(this.rightTrailMesh, this.rightTrailSamples);

    // 漂移胎烟与氮气排气管火舌
    this.smokeAccum += dt;
    if (vehicle.drifting && this.smokeAccum > 0.025) {
      this.smokeAccum = 0;
      for (const side of [-0.82, 0.82]) {
        this.spawnParticle(
          vehicle.x - fwdX * 1.45 + rightX * side,
          vehicle.y + 0.22,
          vehicle.z - fwdZ * 1.45 + rightZ * side,
          (Math.random() - 0.5) * 2.5,
          1.2 + Math.random() * 1.2,
          (Math.random() - 0.5) * 2.5,
          0xcbd5e1,
          0.65,
          0.35,
          1.7,
        );
      }
    }
    if (vehicle.nitroActive && this.smokeAccum > 0.018) {
      this.smokeAccum = 0;
      for (const side of [-0.45, 0.45]) {
        this.spawnParticle(
          vehicle.x - fwdX * 2.35 + rightX * side,
          vehicle.y + 0.42,
          vehicle.z - fwdZ * 2.35 + rightZ * side,
          -fwdX * 14 + (Math.random() - 0.5) * 1.5,
          0.3,
          -fwdZ * 14 + (Math.random() - 0.5) * 1.5,
          Math.random() > 0.4 ? 0x00f0ff : 0xff2a9d,
          0.22,
          0.26,
          0.65,
        );
      }
    }

    // 更新粒子池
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
      const progress = 1 - p.life / p.maxLife;
      const s = p.scaleStart + (p.scaleEnd - p.scaleStart) * progress;
      p.mesh.scale.setScalar(s);
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - progress) * 0.55;
    }

    // 动态光环与隧道脉动
    for (let i = 0; i < this.landmarkRings.length; i++) {
      const r = this.landmarkRings[i];
      if (r) r.rotation.z = this.elapsed * 0.9 + i;
    }
    for (let i = 0; i < this.tunnelArches.length; i++) {
      const archMat = this.tunnelArches[i];
      if (archMat) {
        archMat.emissiveIntensity = 1.6 + Math.sin(this.elapsed * 4 - i * 0.7) * 0.9;
      }
    }

    // 环道计时赛指向箭头
    if (activeCheckpointIndex !== null && this.navArrowMesh.visible) {
      const cp = getCheckpointAt(activeCheckpointIndex);
      this.checkpointRing.rotation.z = this.elapsed * 1.4;
      this.navArrowMesh.position.set(vehicle.x, vehicle.y + 3.2, vehicle.z);
      this.navArrowMesh.lookAt(cp.x, vehicle.y + 3.2, cp.z);
      this.navArrowMesh.rotateX(Math.PI / 2);
    }

    // 动态追尾相机 + 速度感 FOV + 微震反馈
    const targetFov =
      this.cameraMode === "hood"
        ? 72 + Math.min(18, vehicle.speedKmh * 0.05) + (vehicle.nitroActive ? 6 : 0)
        : 62 + Math.min(18, vehicle.speedKmh * 0.052) + (vehicle.nitroActive ? 5.5 : 0);
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 6);
    this.camera.updateProjectionMatrix();

    const shakeMag = (vehicle.nitroActive ? 0.08 : 0) + vehicle.impactIntensity * 0.35;
    const shakeX = shakeMag > 0 ? (Math.random() - 0.5) * shakeMag : 0;
    const shakeY = shakeMag > 0 ? (Math.random() - 0.5) * shakeMag : 0;

    if (this.cameraMode === "hood") {
      this.camera.position.set(
        vehicle.x + fwdX * 0.55 + shakeX,
        vehicle.y + 1.48 + shakeY,
        vehicle.z + fwdZ * 0.55,
      );
      this.camera.lookAt(
        vehicle.x + fwdX * 42,
        vehicle.y + 1.2 + vehicle.bodyPitch * 4,
        vehicle.z + fwdZ * 42,
      );
    } else {
      const dist = this.cameraMode === "close" ? 6.6 : 9.4;
      const height = this.cameraMode === "close" ? 2.65 : 3.7;
      // 漂移时相机微微顺着滑行速度方向偏移，更有 Forza 镜头张力
      const driftOffset = Math.max(-1.6, Math.min(1.6, vehicle.driftAngle * 2.4));
      const desiredPos = new THREE.Vector3(
        vehicle.x - fwdX * dist + rightX * driftOffset,
        vehicle.y + height,
        vehicle.z - fwdZ * dist + rightZ * driftOffset,
      );
      const desiredLook = new THREE.Vector3(
        vehicle.x + fwdX * 14,
        vehicle.y + 1.35,
        vehicle.z + fwdZ * 14,
      );

      if (!this.camInitialized) {
        this.camPos.copy(desiredPos);
        this.camLook.copy(desiredLook);
        this.camInitialized = true;
      } else {
        const lerpAlpha = 1 - Math.exp(-8.5 * dt);
        this.camPos.lerp(desiredPos, lerpAlpha);
        this.camLook.lerp(desiredLook, 1 - Math.exp(-12 * dt));
      }

      this.camera.position.set(this.camPos.x + shakeX, this.camPos.y + shakeY, this.camPos.z);
      this.camera.lookAt(this.camLook);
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
