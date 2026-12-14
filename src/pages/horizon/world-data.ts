/**
 * 地平线 · 暮光湖环线 — 3.67 km 电影级起伏山湖公路闭环几何、8 路段、测速门、风景锚点与山湖地形（零 DOM 依赖）
 *
 * 环线特点：
 * - 约 3.67 km 流畅闭环公路，真实海拔起伏（2.2m 湖岸直道 ↔ 38m 云峰观景台）+ 弯道倾角（Banking）
 * - 8 个命名特色路段：湖岸直道、暮光枫林弯、翠谷爬坡段、云峰观景台、红岩发卡弯、落日跨湖桥、光影隧道、冲刺终弯
 * - 围绕中央暮光湖泊与外围群山铺设，每一帧视线都有湖面、山脊、红叶树林与护栏纵深
 */

export type RoadZoneKind =
  | "lakeside"
  | "maple"
  | "valley"
  | "peak"
  | "hairpin"
  | "bridge"
  | "tunnel"
  | "final";

export interface TrackSector {
  index: number;
  id: RoadZoneKind;
  name: string;
  subtitle: string;
  startFrac: number; // 0..1
  endFrac: number; // 0..1
}

export interface RoadSample {
  index: number;
  x: number;
  y: number;
  z: number;
  tx: number; // unit forward tangent X
  ty: number; // vertical slope component
  tz: number; // unit forward tangent Z
  nx: number; // unit right normal X
  nz: number; // unit right normal Z
  pitch: number; // road upward pitch angle (rad)
  bank: number; // lateral banking tilt (rad)
  curvature: number; // signed horizontal curvature
  dist: number; // cumulative arc length (m)
  frac: number; // 0..1 lap fraction
  zone: RoadZoneKind;
  sectorIndex: number;
}

export interface SpeedTrapGate {
  id: string;
  name: string;
  sampleIndex: number;
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
  width: number;
}

export interface LandmarkSpot {
  id: string;
  name: string;
  subtitle: string;
  sampleIndex: number;
  x: number;
  y: number;
  z: number;
  spawnYaw: number;
  radius: number;
}

export interface RaceCheckpoint {
  index: number;
  sampleIndex: number;
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
  radius: number;
}

export interface BalloonSpot {
  x: number;
  y: number;
  z: number;
  colorA: string;
  colorB: string;
  phase: number;
}

export const ROAD_WIDTH = 15.6;
export const ROAD_HALF_WIDTH = ROAD_WIDTH / 2;
export const GUARDRAIL_OFFSET = ROAD_HALF_WIDTH + 1.05;
export const WATER_LEVEL = -0.6;
export const WORLD_HALF_EXTENT = 740;

/** 金/银/铜牌单圈目标用时（毫秒） */
export const MEDAL_TARGETS = {
  gold: 64_000, // 01:04.000
  silver: 74_000, // 01:14.000
  bronze: 88_000, // 01:28.000
} as const;

export const TRACK_SECTORS: readonly TrackSector[] = [
  {
    index: 0,
    id: "lakeside",
    name: "湖岸直道",
    subtitle: "暮光湖畔全油门发车直道",
    startFrac: 0.0,
    endFrac: 0.13,
  },
  {
    index: 1,
    id: "maple",
    name: "暮光枫林弯",
    subtitle: "红叶树海高速连续 S 弯",
    startFrac: 0.13,
    endFrac: 0.26,
  },
  {
    index: 2,
    id: "valley",
    name: "翠谷爬坡段",
    subtitle: "松林盘山爬坡加速路段",
    startFrac: 0.26,
    endFrac: 0.4,
  },
  {
    index: 3,
    id: "peak",
    name: "云峰观景台",
    subtitle: "海拔 38 米山脊俯瞰全湖",
    startFrac: 0.4,
    endFrac: 0.53,
  },
  {
    index: 4,
    id: "hairpin",
    name: "红岩发卡弯",
    subtitle: "连续下坡发卡漂移圣地",
    startFrac: 0.53,
    endFrac: 0.67,
  },
  {
    index: 5,
    id: "bridge",
    name: "落日跨湖桥",
    subtitle: "夕阳倒影高架跨湖主桥",
    startFrac: 0.67,
    endFrac: 0.8,
  },
  {
    index: 6,
    id: "tunnel",
    name: "光影长廊",
    subtitle: "山体半开放光影柱廊隧道",
    startFrac: 0.8,
    endFrac: 0.9,
  },
  {
    index: 7,
    id: "final",
    name: "冲刺终弯",
    subtitle: "大倾角高速终弯直通终点",
    startFrac: 0.9,
    endFrac: 1.0,
  },
] as const;

interface ControlNode {
  x: number;
  y: number;
  z: number;
}

/**
 * 23 个精心调校的 3D 闭合控制点，形成约 3.67 km 的大尺度暮光山湖环线
 * 起点位于北侧湖岸直道 (-260, 2.2, -310) 沿 +X 方向高速发车，右侧即为宽阔暮光湖面
 */
const CONTROL_NODES: readonly ControlNode[] = [
  // 0..3 湖岸直道（平直宽阔，紧邻暮光湖面）
  { x: -270, y: 2.2, z: -310 },
  { x: -90, y: 2.2, z: -325 },
  { x: 105, y: 2.6, z: -320 },
  { x: 270, y: 4.5, z: -285 },
  // 4..6 暮光枫林高速弯
  { x: 405, y: 9.5, z: -205 },
  { x: 480, y: 15.0, z: -65 },
  { x: 430, y: 19.5, z: 70 },
  // 7..9 翠谷爬坡段
  { x: 495, y: 26.0, z: 210 },
  { x: 425, y: 33.5, z: 345 },
  { x: 265, y: 38.0, z: 425 },
  // 10..12 云峰观景台（全线最高山脊，视野俯瞰整个湖泊与热气球）
  { x: 85, y: 37.0, z: 440 },
  { x: -90, y: 31.0, z: 405 },
  { x: -245, y: 24.5, z: 455 },
  // 13..16 红岩发卡弯（剧烈节奏变化，绝佳手刹漂移）
  { x: -405, y: 18.0, z: 400 },
  { x: -485, y: 13.0, z: 275 },
  { x: -340, y: 9.5, z: 190 },
  { x: -455, y: 8.5, z: 65 },
  // 17..19 落日跨湖大桥（跨越西南湖湾的高架主桥）
  { x: -335, y: 10.2, z: -30 },
  { x: -175, y: 11.0, z: -55 },
  { x: -245, y: 8.5, z: -150 },
  // 20..21 光影长廊隧道（穿行北西山麓）
  { x: -410, y: 6.2, z: -185 },
  { x: -475, y: 4.4, z: -275 },
  // 22..23 冲刺终弯回归湖岸直道
  { x: -405, y: 2.8, z: -335 },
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

function resolveSectorIndex(frac: number): number {
  for (let i = 0; i < TRACK_SECTORS.length; i++) {
    const sec = TRACK_SECTORS[i];
    if (sec && frac >= sec.startFrac && frac < sec.endFrac) {
      return i;
    }
  }
  return TRACK_SECTORS.length - 1;
}

function buildCircuit(samplesPerSeg = 18): { samples: RoadSample[]; totalLength: number } {
  const n = CONTROL_NODES.length;
  const raw: { x: number; y: number; z: number }[] = [];

  for (let i = 0; i < n; i++) {
    const p0 = CONTROL_NODES[(i - 1 + n) % n] as ControlNode;
    const p1 = CONTROL_NODES[i] as ControlNode;
    const p2 = CONTROL_NODES[(i + 1) % n] as ControlNode;
    const p3 = CONTROL_NODES[(i + 2) % n] as ControlNode;
    for (let s = 0; s < samplesPerSeg; s++) {
      const t = s / samplesPerSeg;
      raw.push({
        x: catmullRom(p0.x, p1.x, p2.x, p3.x, t),
        y: catmullRom(p0.y, p1.y, p2.y, p3.y, t),
        z: catmullRom(p0.z, p1.z, p2.z, p3.z, t),
      });
    }
  }

  const total = raw.length;
  const dists: number[] = [0];
  let acc = 0;
  for (let i = 1; i < total; i++) {
    const a = raw[i - 1] as { x: number; y: number; z: number };
    const b = raw[i] as { x: number; y: number; z: number };
    acc += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    dists.push(acc);
  }
  const firstRaw = raw[0] as { x: number; y: number; z: number };
  const lastRaw = raw[total - 1] as { x: number; y: number; z: number };
  const totalLength =
    acc + Math.hypot(firstRaw.x - lastRaw.x, firstRaw.y - lastRaw.y, firstRaw.z - lastRaw.z);

  const samples: RoadSample[] = [];
  for (let i = 0; i < total; i++) {
    const prev = raw[(i - 1 + total) % total] as { x: number; y: number; z: number };
    const curr = raw[i] as { x: number; y: number; z: number };
    const next = raw[(i + 1) % total] as { x: number; y: number; z: number };
    const prev2 = raw[(i - 3 + total) % total] as { x: number; y: number; z: number };
    const next2 = raw[(i + 3) % total] as { x: number; y: number; z: number };

    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const dz = next.z - prev.z;
    const horizLen = Math.hypot(dx, dz) || 1;
    const tx = dx / horizLen;
    const tz = dz / horizLen;
    const ty = dy / horizLen;
    // Right normal in XZ plane (tx, tz) -> (-tz, tx)
    const nx = -tz;
    const nz = tx;

    // 计算平滑曲率以驱动弯道倾角（Banking）
    const d1x = curr.x - prev2.x;
    const d1z = curr.z - prev2.z;
    const d2x = next2.x - curr.x;
    const d2z = next2.z - curr.z;
    const l1 = Math.hypot(d1x, d1z) || 1;
    const l2 = Math.hypot(d2x, d2z) || 1;
    const cross = (d1x * d2z - d1z * d2x) / (l1 * l2);
    const curvature = Math.max(-0.6, Math.min(0.6, cross));
    const bank = Math.max(-0.085, Math.min(0.085, curvature * 0.22));
    const pitch = Math.atan2(dy, horizLen);

    const dist = dists[i] ?? 0;
    const frac = dist / totalLength;
    const sectorIndex = resolveSectorIndex(frac);
    const sector = TRACK_SECTORS[sectorIndex] as TrackSector;

    samples.push({
      index: i,
      x: curr.x,
      y: curr.y,
      z: curr.z,
      tx,
      ty,
      tz,
      nx,
      nz,
      pitch,
      bank,
      curvature,
      dist,
      frac,
      zone: sector.id,
      sectorIndex,
    });
  }

  return { samples, totalLength };
}

const built = buildCircuit(18);
export const ROAD_SAMPLES: readonly RoadSample[] = built.samples;
export const ROAD_TOTAL_LENGTH = built.totalLength;

export function getRoadSampleAt(index: number): RoadSample {
  const len = ROAD_SAMPLES.length;
  return ROAD_SAMPLES[((index % len) + len) % len] as RoadSample;
}

export function yawFromTangent(tx: number, tz: number): number {
  // 物理前向单位向量为 (-sin(yaw), -cos(yaw)) = (tx, tz)
  return Math.atan2(-tx, -tz);
}

export interface ClosestRoadInfo {
  sample: RoadSample;
  sampleIndex: number;
  distance: number;
  signedOffset: number; // + right of centerline, - left of centerline
  onRoad: boolean;
  roadY: number;
  bank: number;
  pitch: number;
}

/** 精确查询世界坐标 (x, z) 在环线上的最近投影点（含带符号横向偏移与倾角高程） */
export function queryClosestRoad(x: number, z: number, hintIndex?: number): ClosestRoadInfo {
  const n = ROAD_SAMPLES.length;
  let bestIdx = 0;
  let bestDistSq = Number.POSITIVE_INFINITY;

  if (hintIndex !== undefined && hintIndex >= 0) {
    // 局部窗口优先搜索（大幅降低每帧开销）
    for (let offset = -24; offset <= 24; offset++) {
      const idx = (((hintIndex + offset) % n) + n) % n;
      const s = ROAD_SAMPLES[idx];
      if (!s) continue;
      const dx = x - s.x;
      const dz = z - s.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = idx;
      }
    }
  }

  // 若局部距离偏远或未传 hint，回退全量精确搜索
  if (bestDistSq > 1600) {
    for (let i = 0; i < n; i++) {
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
  }

  // 从最近顶点向两侧线段投影。以弧长插值，跨越首尾时仍保持连续。
  let sample = getRoadSampleAt(bestIdx);
  for (const index of [bestIdx - 1, bestIdx]) {
    const a = getRoadSampleAt(index);
    const b = getRoadSampleAt(index + 1);
    const vx = b.x - a.x;
    const vz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((x - a.x) * vx + (z - a.z) * vz) / (vx * vx + vz * vz)));
    const px = a.x + t * vx;
    const pz = a.z + t * vz;
    const d = (x - px) ** 2 + (z - pz) ** 2;
    if (d >= bestDistSq) continue;
    bestDistSq = d;
    const mix = (u: number, v: number) => u + (v - u) * t;
    const dx = mix(a.tx, b.tx);
    const dz = mix(a.tz, b.tz);
    const len = Math.hypot(dx, dz);
    const dist = mix(a.dist, b.index === 0 ? ROAD_TOTAL_LENGTH : b.dist);
    const frac = dist / ROAD_TOTAL_LENGTH;
    const sectorIndex = resolveSectorIndex(frac);
    sample = {
      ...a,
      x: px,
      z: pz,
      y: mix(a.y, b.y),
      tx: dx / len,
      tz: dz / len,
      nx: -dz / len,
      nz: dx / len,
      ty: mix(a.ty, b.ty),
      bank: mix(a.bank, b.bank),
      pitch: mix(a.pitch, b.pitch),
      curvature: mix(a.curvature, b.curvature),
      dist,
      frac,
      sectorIndex,
      zone: TRACK_SECTORS[sectorIndex]?.id ?? a.zone,
    };
  }
  const signedOffset = (x - sample.x) * sample.nx + (z - sample.z) * sample.nz;
  const distance = Math.sqrt(bestDistSq);
  // 弯道倾角抬高外侧路面
  const roadY = sample.y + signedOffset * Math.sin(sample.bank);

  return {
    sample,
    sampleIndex: bestIdx,
    distance,
    signedOffset,
    onRoad: Math.abs(signedOffset) <= ROAD_HALF_WIDTH + 0.6,
    roadY,
    bank: sample.bank,
    pitch: sample.pitch,
  };
}

/** 中央暮光湖泊 + 外围起伏山峦自然地形高程 */
export function queryNaturalTerrainHeight(x: number, z: number): number {
  // 中央暮光湖盆地（位于环线内侧偏中东区域，湖面高程 WATER_LEVEL = -0.6）
  const lakeDx = (x - 45) / 285;
  const lakeDz = (z - 25) / 240;
  const lakeR = Math.hypot(lakeDx, lakeDz);

  // 多频柔和山脉起伏
  const ridge =
    Math.sin(x * 0.0065 + 0.4) * Math.cos(z * 0.0058 - 0.3) * 24 +
    Math.sin((x - z) * 0.009) * 14 +
    Math.cos((x + z) * 0.015) * 6;

  // 外围高耸远山轮廓（环线外侧 520m 起拔地而起）
  const radial = Math.hypot(x, z);
  const outerMountain =
    Math.max(0, Math.min(1, (radial - 470) / 210)) *
    (58 +
      ridge * 0.85 +
      15 * Math.sin(z * 0.023 + x * 0.021) +
      4 * Math.cos(x * 0.089 - z * 0.059));

  // 中央湖泊洼地平滑过渡
  if (lakeR < 1.15) {
    const t = Math.max(0, Math.min(1, (lakeR - 0.52) / 0.63));
    const smooth = t * t * (3 - 2 * t);
    const landH = 5 + Math.max(-2, ridge * 0.45) + outerMountain;
    return -5.5 * (1 - smooth) + landH * smooth;
  }

  return 6 + ridge * 0.55 + outerMountain;
}

export interface GroundQueryResult {
  height: number;
  surface: "road" | "offroad" | "water";
  pitch: number;
  bank: number;
  roadInfo: ClosestRoadInfo;
}

/** 融合公路走廊、高架跨湖桥与周边山湖地形的综合地表查询 */
export function queryGround(x: number, z: number, hintIndex?: number): GroundQueryResult {
  const roadInfo = queryClosestRoad(x, z, hintIndex);

  if (roadInfo.distance <= ROAD_HALF_WIDTH + 1.4) {
    return {
      height: roadInfo.roadY,
      surface: "road",
      pitch: roadInfo.pitch,
      bank: roadInfo.bank,
      roadInfo,
    };
  }

  // 起点右侧是湖湾，路基之外平滑过渡到水面。保留远处的山脊。
  const shore = Math.max(
    0,
    Math.min(1, (x + 333) / 53, (300 - x) / 90, (z + 340) / 50, (-100 - z) / 50),
  );
  const bay = shore * shore * (3 - 2 * shore);
  // 林木覆盖的湖中半岛，与公路之间保留水道。
  const island =
    Math.exp(-(((x + 86) / 97) ** 2 + ((z + 126) / 43) ** 2)) *
    (31 + 6 * Math.cos(x * 0.066) + 3 * Math.sin(z * 0.13));
  const naturalY = queryNaturalTerrainHeight(x, z) * (1 - bay) - bay * 5 + island;
  const blendDist = roadInfo.distance - (ROAD_HALF_WIDTH + 1.4);

  // 跨湖大桥下方保持真实湖底，不把水面拉起
  if (roadInfo.sample.zone !== "bridge" && blendDist < 26) {
    const t = blendDist / 26;
    const smooth = t * t * (3 - 2 * t);
    const h = roadInfo.sample.y * (1 - smooth) + naturalY * smooth;
    return {
      height: Math.max(WATER_LEVEL, h),
      surface: h < WATER_LEVEL ? "water" : "offroad",
      pitch: roadInfo.pitch * (1 - smooth),
      bank: 0,
      roadInfo,
    };
  }

  if (naturalY < WATER_LEVEL) {
    return {
      height: WATER_LEVEL,
      surface: "water",
      pitch: 0,
      bank: 0,
      roadInfo,
    };
  }

  return {
    height: naturalY,
    surface: "offroad",
    pitch: 0,
    bank: 0,
    roadInfo,
  };
}

/** 2 道激光测速门（分别位于湖岸直道末段与光影隧道出口） */
function makeSpeedTrap(frac: number, id: string, name: string): SpeedTrapGate {
  const idx = Math.floor(frac * ROAD_SAMPLES.length);
  const s = getRoadSampleAt(idx);
  return {
    id,
    name,
    sampleIndex: idx,
    x: s.x,
    y: s.y,
    z: s.z,
    tx: s.tx,
    tz: s.tz,
    width: ROAD_WIDTH + 2.5,
  };
}

export const SPEED_TRAPS: readonly SpeedTrapGate[] = [
  makeSpeedTrap(0.105, "trap_lakeside", "湖岸直道极速测速门"),
  makeSpeedTrap(0.885, "trap_tunnel", "光影长廊出口测速门"),
] as const;

/** 12 个均匀分布的环道检查点（确保完整绕圈并驱动进度校验） */
export const RACE_CHECKPOINTS: readonly RaceCheckpoint[] = Array.from({ length: 12 }, (_, idx) => {
  const sampleIdx = Math.floor((idx * ROAD_SAMPLES.length) / 12);
  const s = getRoadSampleAt(sampleIdx);
  return {
    index: idx,
    sampleIndex: sampleIdx,
    x: s.x,
    y: s.y,
    z: s.z,
    tx: s.tx,
    tz: s.tz,
    radius: 16,
  };
});

export function getCheckpointAt(index: number): RaceCheckpoint {
  const len = RACE_CHECKPOINTS.length;
  return RACE_CHECKPOINTS[((index % len) + len) % len] as RaceCheckpoint;
}

/** 5 个风景打卡点与快速传送锚点 */
function makeLandmark(frac: number, id: string, name: string, subtitle: string): LandmarkSpot {
  const idx = Math.floor(frac * ROAD_SAMPLES.length);
  const s = getRoadSampleAt(idx);
  return {
    id,
    name,
    subtitle,
    sampleIndex: idx,
    x: s.x,
    y: s.y,
    z: s.z,
    spawnYaw: yawFromTangent(s.tx, s.tz),
    radius: 26,
  };
}

export const LANDMARKS: readonly LandmarkSpot[] = [
  makeLandmark(0.01, "lm_lakeside", "湖岸起点直道", "金色夕阳湖面 · 赛事龙门发车区"),
  makeLandmark(0.2, "lm_maple", "暮光枫林大道", "漫山秋叶光斑 · 高速林荫 S 弯"),
  makeLandmark(0.45, "lm_peak", "云峰观景台", "全线海拔制高点 · 俯瞰暮光湖与热气球"),
  makeLandmark(0.6, "lm_hairpin", "红岩发卡弯", "下坡连发漂移弯 · 极限甩尾圣地"),
  makeLandmark(0.73, "lm_bridge", "落日跨湖大桥", "凌空跨越湖湾 · 晚霞水面长倒影"),
] as const;

/** 暮光山谷上空飘浮的热气球装饰锚点 */
export const HOT_AIR_BALLOONS: readonly BalloonSpot[] = [
  { x: 110, y: 82, z: -25, colorA: "#e63946", colorB: "#f8fafc", phase: 0.2 },
  { x: -35, y: 108, z: 95, colorA: "#c1fc34", colorB: "#1e293b", phase: 1.9 },
  { x: 240, y: 95, z: 145, colorA: "#f59e0b", colorB: "#fff7ed", phase: 3.4 },
  { x: -165, y: 92, z: 175, colorA: "#38bdf8", colorB: "#f8fafc", phase: 4.8 },
] as const;

/** 起点发车位置与朝向 */
export function getDefaultSpawn(): {
  x: number;
  y: number;
  z: number;
  yaw: number;
  sampleIndex: number;
} {
  const s = getRoadSampleAt(2);
  return {
    x: s.x,
    y: s.y + 0.04,
    z: s.z,
    yaw: yawFromTangent(s.tx, s.tz),
    sampleIndex: s.index,
  };
}
