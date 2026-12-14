/**
 * 霓虹地平线 — 开放世界地形、公路样条、跳台、测速门、打卡点与环道检查点纯几何数据（零 DOM 依赖）
 *
 * 世界尺度：[-460, 460] × [-460, 460]（约 920m × 920m 开放海湾都市地图）
 * 环状霓虹公路全长约 2.3 km，串联：
 * - 北侧：霓虹都市主干道（高楼霓虹夜景 + 极速直道）
 * - 东侧：跨海霓虹悬索大桥（海面高架桥 + 海岸线）
 * - 南侧：霓虹光环隧道 + 海岸发卡漂移弯
 * - 西侧：红岩沙丘越野公园（起伏沙丘 + 特技跳台 + 观景台）
 */

export interface Vec2 {
  x: number;
  z: number;
}

export interface RoadSample {
  x: number;
  y: number;
  z: number;
  tx: number; // unit tangent X
  tz: number; // unit tangent Z
  nx: number; // unit right normal X
  nz: number; // unit right normal Z
  dist: number; // cumulative arc length
  zone: "downtown" | "bridge" | "coast" | "tunnel" | "dune";
}

export interface StuntRamp {
  id: string;
  name: string;
  x: number;
  z: number;
  yaw: number; // launch direction (0 = -Z)
  width: number;
  length: number;
  height: number;
  baseY: number;
}

export interface SpeedTrapGate {
  id: string;
  name: string;
  x: number;
  z: number;
  tx: number;
  tz: number;
  width: number;
}

export interface LandmarkSpot {
  id: string;
  name: string;
  subtitle: string;
  x: number;
  z: number;
  spawnYaw: number;
  radius: number;
  color: string;
}

export interface RaceCheckpoint {
  index: number;
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
  radius: number;
}

export interface ObstacleCollider {
  x: number;
  z: number;
  halfW: number;
  halfD: number;
  height: number;
  kind: "tower" | "rock" | "arch_pillar";
}

export const WORLD_HALF_EXTENT = 445;
export const ROAD_WIDTH = 20;
export const ROAD_HALF_WIDTH = ROAD_WIDTH / 2;
export const WATER_LEVEL = -1.6;
export const WATER_EAST_BOUNDARY = 235;
export const WATER_SOUTH_BOUNDARY = 230;

/** 闭合环状主公路控制点（顺时针：霓虹都市 -> 跨海大桥 -> 海岸发卡弯 -> 光环隧道 -> 红岩沙丘公路 -> 回到主干道） */
interface ControlNode {
  x: number;
  y: number;
  z: number;
  zone: RoadSample["zone"];
}

const ROAD_CONTROL_POINTS: readonly ControlNode[] = [
  // 北侧霓虹都市高速直道（起点龙门就在 (-120, -250) 附近）
  { x: -180, y: 0.25, z: -255, zone: "downtown" },
  { x: -40, y: 0.25, z: -265, zone: "downtown" },
  { x: 110, y: 0.25, z: -255, zone: "downtown" },
  // 东北高速入桥弯
  { x: 245, y: 1.6, z: -210, zone: "downtown" },
  // 东侧跨海霓虹悬索大桥（海面高架桥）
  { x: 315, y: 6.5, z: -90, zone: "bridge" },
  { x: 320, y: 8.5, z: 35, zone: "bridge" },
  { x: 280, y: 4.2, z: 165, zone: "bridge" },
  // 东南海岸灯塔发卡漂移弯
  { x: 185, y: 0.4, z: 265, zone: "coast" },
  { x: 65, y: 0.35, z: 245, zone: "coast" },
  { x: -40, y: 0.35, z: 295, zone: "coast" },
  // 南西光环霓虹隧道直道
  { x: -185, y: 0.35, z: 275, zone: "tunnel" },
  { x: -290, y: 0.4, z: 190, zone: "tunnel" },
  // 西侧红岩沙丘高速S弯
  { x: -325, y: 2.2, z: 55, zone: "dune" },
  { x: -265, y: 1.8, z: -65, zone: "dune" },
  { x: -305, y: 0.9, z: -185, zone: "dune" },
];

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function buildRoadSamples(samplesPerSeg = 16): { samples: RoadSample[]; totalLength: number } {
  const n = ROAD_CONTROL_POINTS.length;
  const raw: { x: number; y: number; z: number; zone: RoadSample["zone"] }[] = [];

  for (let i = 0; i < n; i++) {
    const p0 = ROAD_CONTROL_POINTS[(i - 1 + n) % n] as ControlNode;
    const p1 = ROAD_CONTROL_POINTS[i] as ControlNode;
    const p2 = ROAD_CONTROL_POINTS[(i + 1) % n] as ControlNode;
    const p3 = ROAD_CONTROL_POINTS[(i + 2) % n] as ControlNode;

    for (let s = 0; s < samplesPerSeg; s++) {
      const t = s / samplesPerSeg;
      raw.push({
        x: catmullRom(p0.x, p1.x, p2.x, p3.x, t),
        y: catmullRom(p0.y, p1.y, p2.y, p3.y, t),
        z: catmullRom(p0.z, p1.z, p2.z, p3.z, t),
        zone: t < 0.5 ? p1.zone : p2.zone,
      });
    }
  }

  const samples: RoadSample[] = [];
  let accDist = 0;
  const total = raw.length;

  for (let i = 0; i < total; i++) {
    const prev = raw[(i - 1 + total) % total] as (typeof raw)[number];
    const curr = raw[i] as (typeof raw)[number];
    const next = raw[(i + 1) % total] as (typeof raw)[number];

    if (i > 0) {
      accDist += Math.hypot(curr.x - prev.x, curr.z - prev.z);
    }

    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    const tx = dx / len;
    const tz = dz / len;
    // Right normal in XZ plane (when tangent is +X, right is +Z)
    const nx = -tz;
    const nz = tx;

    samples.push({
      x: curr.x,
      y: curr.y,
      z: curr.z,
      tx,
      tz,
      nx,
      nz,
      dist: accDist,
      zone: curr.zone,
    });
  }

  const last = raw[total - 1] as (typeof raw)[number];
  const first = raw[0] as (typeof raw)[number];
  const totalLength = accDist + Math.hypot(first.x - last.x, first.z - last.z);
  return { samples, totalLength };
}

const builtRoad = buildRoadSamples(16);
export const ROAD_SAMPLES: readonly RoadSample[] = builtRoad.samples;
export const ROAD_TOTAL_LENGTH = builtRoad.totalLength;

export function getRoadSampleAt(index: number): RoadSample {
  const len = ROAD_SAMPLES.length;
  return ROAD_SAMPLES[((index % len) + len) % len] as RoadSample;
}

export interface ClosestRoadInfo {
  sample: RoadSample;
  sampleIndex: number;
  distance: number;
  onRoad: boolean;
  roadY: number;
}

/** 查询任意世界坐标 (x, z) 到主公路中心线的最近距离与路面高度 */
export function queryClosestRoad(x: number, z: number): ClosestRoadInfo {
  let bestIdx = 0;
  let bestDistSq = Number.POSITIVE_INFINITY;

  for (let i = 0; i < ROAD_SAMPLES.length; i++) {
    const s = ROAD_SAMPLES[i];
    if (!s) continue;
    const dx = x - s.x;
    const dz = z - s.z;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }

  const sample = getRoadSampleAt(bestIdx);
  const distance = Math.sqrt(bestDistSq);
  return {
    sample,
    sampleIndex: bestIdx,
    distance,
    onRoad: distance <= ROAD_HALF_WIDTH + 1.2,
    roadY: sample.y,
  };
}

/** 基础自然地形高度（不含跳台与道路混合） */
function rawTerrainHeight(x: number, z: number): number {
  // 东侧与东南海湾水体低洼区
  const eastBay = (x - WATER_EAST_BOUNDARY) * 0.045;
  const southBay = (z - WATER_SOUTH_BOUNDARY) * 0.045;
  if (x > 255 && z > -150 && z < 210) {
    const depth = Math.min(3.5, Math.max(0, (x - 255) * 0.06));
    return -depth;
  }
  if (eastBay > 0 && southBay > 0) {
    return Math.max(-3.2, -1.8 * Math.min(1, (eastBay + southBay) * 0.5));
  }

  // 西侧红岩沙丘越野区（平滑可高速越野的沙丘波浪）
  if (x < -90 && z > -180 && z < 200) {
    const weight = Math.min(1, (-90 - x) / 140);
    const wave =
      Math.sin(x * 0.025) * Math.cos(z * 0.028) * 3.8 + Math.sin((x + z) * 0.017) * 2.4 + 2.6;
    return Math.max(0, wave * weight);
  }

  // 轻微起伏的城市广场与海岸草坡
  return Math.max(0, Math.sin(x * 0.014) * Math.cos(z * 0.016) * 0.65);
}

/** 3 座发光特技跳台 */
export const STUNT_RAMPS: readonly StuntRamp[] = [
  {
    id: "ramp_plaza",
    name: "霓虹广场飞跃跳台",
    x: 0,
    z: -45,
    yaw: 0, // 向北 (-Z) 飞跃
    width: 14,
    length: 26,
    height: 5.2,
    baseY: 0.1,
  },
  {
    id: "ramp_dune",
    name: "红岩峡谷沙丘跳台",
    x: -185,
    z: 20,
    yaw: Math.PI * 0.15,
    width: 15,
    length: 28,
    height: 6.0,
    baseY: 1.8,
  },
  {
    id: "ramp_coast",
    name: "海湾码头冲浪跳台",
    x: 135,
    z: 140,
    yaw: -Math.PI * 0.65,
    width: 13,
    length: 24,
    height: 4.8,
    baseY: 0.2,
  },
] as const;

export interface GroundQueryResult {
  height: number;
  surface: "road" | "offroad" | "ramp" | "water";
  rampSlope: number; // upward tan(pitch) when moving along ramp launch direction
  rampYaw: number;
  inRamp: boolean;
}

/** 查询世界坐标 (x, z) 处的地面高度与材质类型（融合公路、高架桥、自然地形、跳台） */
export function queryGround(x: number, z: number): GroundQueryResult {
  const roadInfo = queryClosestRoad(x, z);

  // 先检查是否在跳台投影区域内
  for (const ramp of STUNT_RAMPS) {
    const dx = x - ramp.x;
    const dz = z - ramp.z;
    // 跳台局部坐标系：forward 沿 (-sin(yaw), -cos(yaw)), right 沿 (cos(yaw), -sin(yaw))
    const fwdX = -Math.sin(ramp.yaw);
    const fwdZ = -Math.cos(ramp.yaw);
    const rightX = Math.cos(ramp.yaw);
    const rightZ = -Math.sin(ramp.yaw);

    const localRight = dx * rightX + dz * rightZ;
    const localFwd = dx * fwdX + dz * fwdZ;

    if (
      Math.abs(localRight) <= ramp.width * 0.5 &&
      localFwd >= -ramp.length * 0.5 &&
      localFwd <= ramp.length * 0.5
    ) {
      const t = (localFwd + ramp.length * 0.5) / ramp.length; // 0 (entry) -> 1 (lip)
      const rampY = ramp.baseY + t * t * 0.35 * ramp.height + t * 0.65 * ramp.height;
      return {
        height: rampY,
        surface: "ramp",
        rampSlope: (ramp.height / ramp.length) * (0.65 + 0.7 * t),
        rampYaw: ramp.yaw,
        inRamp: true,
      };
    }
  }

  // 公路及路肩平滑过渡
  if (roadInfo.distance <= ROAD_HALF_WIDTH + 0.8) {
    return {
      height: roadInfo.roadY,
      surface: "road",
      rampSlope: 0,
      rampYaw: 0,
      inRamp: false,
    };
  }

  const naturalY = rawTerrainHeight(x, z);
  const blendDist = roadInfo.distance - (ROAD_HALF_WIDTH + 0.8);
  if (blendDist < 12 && roadInfo.sample.zone !== "bridge") {
    const t = blendDist / 12;
    const smoothT = t * t * (3 - 2 * t);
    const h = roadInfo.roadY * (1 - smoothT) + naturalY * smoothT;
    return {
      height: h,
      surface: "offroad",
      rampSlope: 0,
      rampYaw: 0,
      inRamp: false,
    };
  }

  if (naturalY < WATER_LEVEL) {
    return {
      height: WATER_LEVEL,
      surface: "water",
      rampSlope: 0,
      rampYaw: 0,
      inRamp: false,
    };
  }

  return {
    height: naturalY,
    surface: "offroad",
    rampSlope: 0,
    rampYaw: 0,
    inRamp: false,
  };
}

/** 根据公路样条生成的 2 个激光测速门 */
function makeSpeedTrap(sampleIdx: number, id: string, name: string): SpeedTrapGate {
  const s = getRoadSampleAt(sampleIdx);
  return {
    id,
    name,
    x: s.x,
    z: s.z,
    tx: s.tx,
    tz: s.tz,
    width: ROAD_WIDTH + 4,
  };
}

export const SPEED_TRAPS: readonly SpeedTrapGate[] = [
  makeSpeedTrap(24, "trap_downtown", "霓虹大道极速测速点"),
  makeSpeedTrap(168, "trap_tunnel", "光环隧道出口测速点"),
] as const;

/** 12 个环道计时赛检查点（均匀分布在主公路一圈） */
export const RACE_CHECKPOINTS: readonly RaceCheckpoint[] = Array.from({ length: 12 }, (_, idx) => {
  const sampleIdx = Math.floor((idx * ROAD_SAMPLES.length) / 12);
  const s = getRoadSampleAt(sampleIdx);
  return {
    index: idx,
    x: s.x,
    y: s.y,
    z: s.z,
    tx: s.tx,
    tz: s.tz,
    radius: 17,
  };
});

export function getCheckpointAt(index: number): RaceCheckpoint {
  const len = RACE_CHECKPOINTS.length;
  return RACE_CHECKPOINTS[((index % len) + len) % len] as RaceCheckpoint;
}

/** 5 个自由漫游打卡风景点（兼作快速传送锚点） */
function yawFromTangent(tx: number, tz: number): number {
  // Forward vector in physics is (-sin(yaw), -cos(yaw)) = (tx, tz)
  return Math.atan2(-tx, -tz);
}

const sStart = getRoadSampleAt(0);
const sBridge = getRoadSampleAt(78);
const sCoast = getRoadSampleAt(128);
const sTunnel = getRoadSampleAt(162);
const sDune = getRoadSampleAt(206);

export const LANDMARKS: readonly LandmarkSpot[] = [
  {
    id: "lm_plaza",
    name: "霓虹中心广场",
    subtitle: "主干道起点 · 摩天霓虹天际线",
    x: sStart.x,
    z: sStart.z,
    spawnYaw: yawFromTangent(sStart.tx, sStart.tz),
    radius: 26,
    color: "#00f0ff",
  },
  {
    id: "lm_bridge",
    name: "跨海霓虹悬索桥",
    subtitle: "东海岸高架主跨 · 倒影海湾",
    x: sBridge.x,
    z: sBridge.z,
    spawnYaw: yawFromTangent(sBridge.tx, sBridge.tz),
    radius: 28,
    color: "#38bdf8",
  },
  {
    id: "lm_lighthouse",
    name: "赛博海岸灯塔",
    subtitle: "东南海湾发卡弯 · 漂移圣地",
    x: sCoast.x,
    z: sCoast.z,
    spawnYaw: yawFromTangent(sCoast.tx, sCoast.tz),
    radius: 28,
    color: "#ff3385",
  },
  {
    id: "lm_tunnel",
    name: "光环脉冲隧道",
    subtitle: "霓虹光门长廊 · 极速冲刺",
    x: sTunnel.x,
    z: sTunnel.z,
    spawnYaw: yawFromTangent(sTunnel.tx, sTunnel.tz),
    radius: 26,
    color: "#c084fc",
  },
  {
    id: "lm_dune",
    name: "红岩沙丘观景台",
    subtitle: "西侧全地形越野公园 · 跳台特技",
    x: sDune.x,
    z: sDune.z,
    spawnYaw: yawFromTangent(sDune.tx, sDune.tz),
    radius: 30,
    color: "#ff9e1b",
  },
] as const;

/** 确定性伪随机数（用于建筑与地貌布置，保证各端场景完全一致） */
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

/** 建筑与巨岩碰撞体（自动避开公路、跳台与打卡点，确保道路畅通无阻） */
function generateObstacles(): ObstacleCollider[] {
  const rand = mulberry32(20261214);
  const list: ObstacleCollider[] = [];

  const isClear = (x: number, z: number, pad: number): boolean => {
    if (queryClosestRoad(x, z).distance < ROAD_HALF_WIDTH + pad + 9) return false;
    for (const ramp of STUNT_RAMPS) {
      if (Math.hypot(x - ramp.x, z - ramp.z) < Math.max(ramp.length, ramp.width) + pad + 14) {
        return false;
      }
    }
    for (const lm of LANDMARKS) {
      if (Math.hypot(x - lm.x, z - lm.z) < 28 + pad) return false;
    }
    for (const o of list) {
      if (Math.abs(x - o.x) < o.halfW + pad + 6 && Math.abs(z - o.z) < o.halfD + pad + 6) {
        return false;
      }
    }
    return true;
  };

  // 北侧与中心霓虹摩天楼群（留出中央广场与跳台视野）
  for (let i = 0; i < 65; i++) {
    const x = -230 + rand() * 440;
    const z = -370 + rand() * 320;
    // 避开中央跳台跑道
    if (Math.abs(x) < 35 && z > -130 && z < 40) continue;
    const halfW = 9 + rand() * 11;
    const halfD = 9 + rand() * 11;
    if (!isClear(x, z, Math.max(halfW, halfD))) continue;
    const height = 24 + rand() * 68;
    list.push({ x, z, halfW, halfD, height, kind: "tower" });
  }

  // 西侧红岩沙丘巨岩群
  for (let i = 0; i < 24; i++) {
    const x = -390 + rand() * 240;
    const z = -150 + rand() * 340;
    const halfW = 6 + rand() * 7;
    const halfD = 6 + rand() * 7;
    if (!isClear(x, z, Math.max(halfW, halfD) + 4)) continue;
    const height = 8 + rand() * 14;
    list.push({ x, z, halfW, halfD, height, kind: "rock" });
  }

  return list;
}

export const WORLD_OBSTACLES: readonly ObstacleCollider[] = generateObstacles();

/** 获取起点默认出生位置与朝向 */
export function getDefaultSpawn(): { x: number; y: number; z: number; yaw: number } {
  const s = getRoadSampleAt(0);
  return {
    x: s.x,
    y: s.y + 0.05,
    z: s.z,
    yaw: yawFromTangent(s.tx, s.tz),
  };
}
