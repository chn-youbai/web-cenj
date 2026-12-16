/**
 * 地平线（Horizon）多赛道几何、检查点、测速门、风景锚点与地表高程系统（零 DOM 依赖）
 *
 * 内置两条完整闭环公路：
 * 01. 暮光湖环线 (twilight_lake, v2) — 约 3.67 km 黄昏山湖 8 赛段闭环（100% 保持原路线与幽灵记录兼容）
 * 02. 潮汐海岸   (tidal_coast,   v1) — 约 3.85 km 清晨白崖海岸 7 赛段闭环（港口发车、白崖爬坡、双生回头弯、
 *                                      穿岩海蚀隧道、潮汐跨海长桥、海角灯塔湾、港区回环终弯；平面零自交）
 */

import type { HorizonTrackId } from "@shared/types";

export type TwilightRoadZoneKind =
  | "lakeside"
  | "maple"
  | "valley"
  | "peak"
  | "hairpin"
  | "bridge"
  | "tunnel"
  | "final";

export type TidalRoadZoneKind =
  | "harbor"
  | "cliff_climb"
  | "twin_hairpins"
  | "sea_tunnel"
  | "sea_bridge"
  | "lighthouse_bay"
  | "harbor_return";

export type RoadZoneKind = TwilightRoadZoneKind | TidalRoadZoneKind;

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

export interface GroundQueryResult {
  height: number;
  surface: "road" | "offroad" | "water";
  pitch: number;
  bank: number;
  roadInfo: ClosestRoadInfo;
}

export interface MedalTargets {
  readonly gold: number;
  readonly silver: number;
  readonly bronze: number;
}

export interface HorizonTrackData {
  readonly id: HorizonTrackId;
  /** 路线几何版本号：路线控制点变更时递增以避免旧幽灵轨迹错位 */
  readonly version: number;
  readonly numberBadge: string;
  readonly kicker: string;
  readonly name: string;
  readonly subtitle: string;
  readonly atmosphereTag: string;
  readonly isNew?: boolean;
  readonly roadWidth: number;
  readonly roadHalfWidth: number;
  readonly guardrailOffset: number;
  readonly waterLevel: number;
  readonly worldHalfExtent: number;
  readonly medalTargets: MedalTargets;
  readonly sectors: readonly TrackSector[];
  readonly samples: readonly RoadSample[];
  readonly totalLength: number;
  readonly speedTraps: readonly SpeedTrapGate[];
  readonly checkpoints: readonly RaceCheckpoint[];
  readonly landmarks: readonly LandmarkSpot[];
  readonly brakeSignIndices: readonly number[];
  readonly balloons: readonly BalloonSpot[];
  readonly lighthouseSpot?: { readonly x: number; readonly y: number; readonly z: number };
  readonly harborCranes?: readonly {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly yaw: number;
  }[];
  readonly isTunnelZone: (zone: RoadZoneKind) => boolean;
  readonly isBridgeZone: (zone: RoadZoneKind) => boolean;
  readonly hasCurbZone: (zone: RoadZoneKind) => boolean;
  readonly queryNaturalTerrainHeight: (x: number, z: number) => number;
}

export const ROAD_WIDTH = 15.6;
export const ROAD_HALF_WIDTH = ROAD_WIDTH / 2;
export const GUARDRAIL_OFFSET = ROAD_HALF_WIDTH + 1.05;
export const WATER_LEVEL = -0.6;
export const WORLD_HALF_EXTENT = 740;

interface ControlNode {
  x: number;
  y: number;
  z: number;
}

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

function resolveSectorIndexFor(sectors: readonly TrackSector[], frac: number): number {
  for (let i = 0; i < sectors.length; i++) {
    const sec = sectors[i];
    if (sec && frac >= sec.startFrac && frac < sec.endFrac) {
      return i;
    }
  }
  return Math.max(0, sectors.length - 1);
}

function buildCircuitFromNodes(
  controlNodes: readonly ControlNode[],
  sectors: readonly TrackSector[],
  samplesPerSeg = 18,
): { samples: RoadSample[]; totalLength: number } {
  const n = controlNodes.length;
  const raw: { x: number; y: number; z: number }[] = [];

  for (let i = 0; i < n; i++) {
    const p0 = controlNodes[(i - 1 + n) % n] as ControlNode;
    const p1 = controlNodes[i] as ControlNode;
    const p2 = controlNodes[(i + 1) % n] as ControlNode;
    const p3 = controlNodes[(i + 2) % n] as ControlNode;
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
    const sectorIndex = resolveSectorIndexFor(sectors, frac);
    const sector = sectors[sectorIndex] as TrackSector;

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

function sampleAt(samples: readonly RoadSample[], index: number): RoadSample {
  const len = samples.length;
  return samples[((index % len) + len) % len] as RoadSample;
}

export function yawFromTangent(tx: number, tz: number): number {
  // 物理前向单位向量为 (-sin(yaw), -cos(yaw)) = (tx, tz)
  return Math.atan2(-tx, -tz);
}

function makeSpeedTrapFor(
  samples: readonly RoadSample[],
  roadWidth: number,
  frac: number,
  id: string,
  name: string,
): SpeedTrapGate {
  const idx = Math.floor(frac * samples.length);
  const s = sampleAt(samples, idx);
  return {
    id,
    name,
    sampleIndex: idx,
    x: s.x,
    y: s.y,
    z: s.z,
    tx: s.tx,
    tz: s.tz,
    width: roadWidth + 2.5,
  };
}

function makeCheckpointsFor(
  samples: readonly RoadSample[],
  count: number,
  radius = 16.5,
): RaceCheckpoint[] {
  return Array.from({ length: count }, (_, idx) => {
    const sampleIdx = Math.floor((idx * samples.length) / count);
    const s = sampleAt(samples, sampleIdx);
    return {
      index: idx,
      sampleIndex: sampleIdx,
      x: s.x,
      y: s.y,
      z: s.z,
      tx: s.tx,
      tz: s.tz,
      radius,
    };
  });
}

function makeLandmarkFor(
  samples: readonly RoadSample[],
  frac: number,
  id: string,
  name: string,
  subtitle: string,
): LandmarkSpot {
  const idx = Math.floor(frac * samples.length);
  const s = sampleAt(samples, idx);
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

/* ============================================================================
 * 01. 暮光湖环线 (TWILIGHT LAKE CIRCUIT) — 保持 100% 原始控制点与物理一致性
 * ========================================================================== */

const TWILIGHT_SECTORS: readonly TrackSector[] = [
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

const TWILIGHT_CONTROL_NODES: readonly ControlNode[] = [
  // 0..3 湖岸直道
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
  // 10..12 云峰观景台
  { x: 85, y: 37.0, z: 440 },
  { x: -90, y: 31.0, z: 405 },
  { x: -245, y: 24.5, z: 455 },
  // 13..16 红岩发卡弯
  { x: -405, y: 18.0, z: 400 },
  { x: -485, y: 13.0, z: 275 },
  { x: -340, y: 9.5, z: 190 },
  { x: -455, y: 8.5, z: 65 },
  // 17..19 落日跨湖大桥
  { x: -335, y: 10.2, z: -30 },
  { x: -175, y: 11.0, z: -55 },
  { x: -245, y: 8.5, z: -150 },
  // 20..21 光影长廊隧道
  { x: -410, y: 6.2, z: -185 },
  { x: -475, y: 4.4, z: -275 },
  // 22 冲刺终弯回归湖岸直道
  { x: -405, y: 2.8, z: -335 },
];

function queryTwilightNaturalTerrain(x: number, z: number): number {
  const lakeDx = (x - 45) / 285;
  const lakeDz = (z - 25) / 240;
  const lakeR = Math.hypot(lakeDx, lakeDz);

  const ridge =
    Math.sin(x * 0.0065 + 0.4) * Math.cos(z * 0.0058 - 0.3) * 24 +
    Math.sin((x - z) * 0.009) * 14 +
    Math.cos((x + z) * 0.015) * 6;

  const radial = Math.hypot(x, z);
  const outerMountain =
    Math.max(0, Math.min(1, (radial - 470) / 210)) *
    (58 +
      ridge * 0.85 +
      15 * Math.sin(z * 0.023 + x * 0.021) +
      4 * Math.cos(x * 0.089 - z * 0.059));

  if (lakeR < 1.15) {
    const t = Math.max(0, Math.min(1, (lakeR - 0.52) / 0.63));
    const smooth = t * t * (3 - 2 * t);
    const landH = 5 + Math.max(-2, ridge * 0.45) + outerMountain;
    return -5.5 * (1 - smooth) + landH * smooth;
  }

  return 6 + ridge * 0.55 + outerMountain;
}

const twilightBuilt = buildCircuitFromNodes(TWILIGHT_CONTROL_NODES, TWILIGHT_SECTORS, 18);

export const TWILIGHT_LAKE_TRACK: HorizonTrackData = {
  id: "twilight_lake",
  version: 2,
  numberBadge: "01",
  kicker: "TWILIGHT LAKE CIRCUIT",
  name: "暮光湖环线",
  subtitle: "黄昏蓝调山湖公路 · 红叶森林与落日跨湖长桥",
  atmosphereTag: "黄昏 · 山湖红叶",
  roadWidth: ROAD_WIDTH,
  roadHalfWidth: ROAD_HALF_WIDTH,
  guardrailOffset: GUARDRAIL_OFFSET,
  waterLevel: WATER_LEVEL,
  worldHalfExtent: WORLD_HALF_EXTENT,
  medalTargets: {
    gold: 64_000, // 01:04.000
    silver: 74_000, // 01:14.000
    bronze: 88_000, // 01:28.000
  },
  sectors: TWILIGHT_SECTORS,
  samples: twilightBuilt.samples,
  totalLength: twilightBuilt.totalLength,
  speedTraps: [
    makeSpeedTrapFor(
      twilightBuilt.samples,
      ROAD_WIDTH,
      0.105,
      "trap_lakeside",
      "湖岸直道极速测速门",
    ),
    makeSpeedTrapFor(twilightBuilt.samples, ROAD_WIDTH, 0.885, "trap_tunnel", "光影长廊出口测速门"),
  ],
  checkpoints: makeCheckpointsFor(twilightBuilt.samples, 12, 16),
  landmarks: [
    makeLandmarkFor(
      twilightBuilt.samples,
      0.01,
      "lm_lakeside",
      "湖岸起点直道",
      "金色夕阳湖面 · 赛事龙门发车区",
    ),
    makeLandmarkFor(
      twilightBuilt.samples,
      0.2,
      "lm_maple",
      "暮光枫林大道",
      "漫山秋叶光斑 · 高速林荫 S 弯",
    ),
    makeLandmarkFor(
      twilightBuilt.samples,
      0.45,
      "lm_peak",
      "云峰观景台",
      "全线海拔制高点 · 俯瞰暮光湖与热气球",
    ),
    makeLandmarkFor(
      twilightBuilt.samples,
      0.6,
      "lm_hairpin",
      "红岩发卡弯",
      "下坡连发漂移弯 · 极限甩尾圣地",
    ),
    makeLandmarkFor(
      twilightBuilt.samples,
      0.73,
      "lm_bridge",
      "落日跨湖大桥",
      "凌空跨越湖湾 · 晚霞水面长倒影",
    ),
  ],
  brakeSignIndices: [88, 105, 208, 235, 251, 269, 287, 322, 360, 378],
  balloons: [
    { x: 110, y: 82, z: -25, colorA: "#e63946", colorB: "#f8fafc", phase: 0.2 },
    { x: -35, y: 108, z: 95, colorA: "#c1fc34", colorB: "#1e293b", phase: 1.9 },
    { x: 240, y: 95, z: 145, colorA: "#f59e0b", colorB: "#fff7ed", phase: 3.4 },
    { x: -165, y: 92, z: 175, colorA: "#38bdf8", colorB: "#f8fafc", phase: 4.8 },
  ],
  isTunnelZone: (zone) => zone === "tunnel",
  isBridgeZone: (zone) => zone === "bridge",
  hasCurbZone: (zone) => zone === "hairpin" || zone === "final" || zone === "maple",
  queryNaturalTerrainHeight: queryTwilightNaturalTerrain,
};

/* ============================================================================
 * 02. 潮汐海岸 (TIDAL COAST CIRCUIT) — ~3.85 km 原创清晨白崖沿海 7 赛段闭环
 * ========================================================================== */

const TIDAL_SECTORS: readonly TrackSector[] = [
  {
    index: 0,
    id: "harbor",
    name: "港口发车区",
    subtitle: "维修棚宽直道驶向晨海 · 末端重刹入弯",
    startFrac: 0.0,
    endFrac: 0.145,
  },
  {
    index: 1,
    id: "cliff_climb",
    name: "白崖爬坡段",
    subtitle: "内侧层状白岩峭壁 · 外侧深蓝海面展开",
    startFrac: 0.145,
    endFrac: 0.335,
  },
  {
    index: 2,
    id: "twin_hairpins",
    name: "双生回头弯",
    subtitle: "大小双半径连续爬坡回头弯 · 弯心红白路肩",
    startFrac: 0.335,
    endFrac: 0.575,
  },
  {
    index: 3,
    id: "sea_tunnel",
    name: "穿岩海蚀隧道",
    subtitle: "海蚀白岩拱洞顶灯流光 · 洞口提前渐亮加速",
    startFrac: 0.575,
    endFrac: 0.705,
  },
  {
    index: 4,
    id: "sea_bridge",
    name: "潮汐跨海长桥",
    subtitle: "全图最长全油门斜拉跨海段 · 正对海角灯塔冲刺",
    startFrac: 0.705,
    endFrac: 0.88,
  },
  {
    index: 5,
    id: "lighthouse_bay",
    name: "海角灯塔湾",
    subtitle: "绕行红白灯塔下坡宽阔漂移 S 弯",
    startFrac: 0.88,
    endFrac: 0.952,
  },
  {
    index: 6,
    id: "harbor_return",
    name: "港区回环终弯",
    subtitle: "提前对准港口龙门架 · 顺畅全油门冲线",
    startFrac: 0.952,
    endFrac: 1.0,
  },
] as const;

const S_TIDAL = 0.974;
const TIDAL_CONTROL_NODES: readonly ControlNode[] = [
  // 0..2 港口发车区（从维修棚驶向东侧海面，末端重刹入右弯）
  { x: -250 * S_TIDAL, y: 2.6, z: -420 * S_TIDAL },
  { x: -35 * S_TIDAL, y: 2.6, z: -422 * S_TIDAL },
  { x: 185 * S_TIDAL, y: 3.0, z: -412 * S_TIDAL },
  // 3..6 白崖爬坡段（外侧东海景展开，内侧白崖峭壁）
  { x: 325 * S_TIDAL, y: 6.5, z: -330 * S_TIDAL },
  { x: 425 * S_TIDAL, y: 13.5, z: -175 * S_TIDAL },
  { x: 485 * S_TIDAL, y: 20.5, z: 15 * S_TIDAL },
  { x: 515 * S_TIDAL, y: 26.8, z: 195 * S_TIDAL },
  // 7..12 双生回头弯（外圈大半径登顶回头弯 36.5m + 内圈小半径技术回头弯，平面间距 > 160m 绝不自交）
  { x: 485 * S_TIDAL, y: 32.0, z: 375 * S_TIDAL },
  { x: 350 * S_TIDAL, y: 35.8, z: 475 * S_TIDAL },
  { x: 215 * S_TIDAL, y: 36.5, z: 370 * S_TIDAL },
  { x: 155 * S_TIDAL, y: 33.5, z: 235 * S_TIDAL },
  { x: 32 * S_TIDAL, y: 29.5, z: 265 * S_TIDAL },
  { x: 5 * S_TIDAL, y: 25.2, z: 435 * S_TIDAL },
  // 13..15 穿岩海蚀隧道（缓弯入洞 -> 加速出洞）
  { x: -135 * S_TIDAL, y: 21.0, z: 545 * S_TIDAL },
  { x: -325 * S_TIDAL, y: 17.4, z: 548 * S_TIDAL },
  { x: -485 * S_TIDAL, y: 14.0, z: 462 * S_TIDAL },
  // 16..19 潮汐跨海长桥（最长 ~745m 全油门跨海大桥，正对海角灯塔！）
  { x: -558 * S_TIDAL, y: 12.2, z: 295 * S_TIDAL },
  { x: -568 * S_TIDAL, y: 11.8, z: 95 * S_TIDAL },
  { x: -566 * S_TIDAL, y: 11.4, z: -105 * S_TIDAL },
  { x: -552 * S_TIDAL, y: 10.6, z: -265 * S_TIDAL },
  // 20..22 海角灯塔湾下坡宽阔 S 弯 -> 提前 185m 对准港口终点龙门架
  { x: -595 * S_TIDAL, y: 8.0, z: -365 * S_TIDAL },
  { x: -485 * S_TIDAL, y: 5.2, z: -445 * S_TIDAL },
  { x: -368 * S_TIDAL, y: 3.2, z: -422 * S_TIDAL },
];

/**
 * 潮汐海岸自然地形高程：
 * - 西侧跨海湾 (x < -410, z in [-300, +440])、东侧外海 (x > +455) 与南北外海保持深蓝海床 (-6.8m)
 * - 中央偏东白崖半岛隆起层状石灰岩台地 (+38 ~ +72m)，在穿岩隧道上方形成真实覆盖山脊
 * - 西北灯塔海角 (-508, -336) 独立礁石岬角托起红白海角灯塔
 */
function queryTidalNaturalTerrain(x: number, z: number): number {
  // 中央白崖山体半岛椭球基底
  const penDx = (x - 45) / 375;
  const penDz = (z - 40) / 390;
  const penR = Math.hypot(penDx, penDz);

  // 层状石灰岩台地阶梯波纹
  const strata =
    Math.sin(x * 0.0075 + 0.6) * Math.cos(z * 0.0068 - 0.2) * 18 +
    Math.sin((x + z) * 0.012) * 10 +
    Math.cos((x - z) * 0.021) * 4.5;

  let height = -6.8;
  if (penR < 1.18) {
    const t = Math.max(0, Math.min(1, (1.12 - penR) / 0.58));
    const smooth = t * t * (3 - 2 * t);
    const cliffPlateau = 42 + strata + Math.max(0, (z + 80) * 0.045);
    height = -6.8 * (1 - smooth) + cliffPlateau * smooth;
  }

  // 港口码头平缓陆域台基 (北侧发车港区 z in [-445, -345], x in [-410, +235])
  const harborMask =
    Math.max(0, Math.min(1, (x + 430) / 55, (250 - x) / 65)) *
    Math.max(0, Math.min(1, (z + 455) / 36, (-330 - z) / 48));
  if (harborMask > 0) {
    const hs = harborMask * harborMask * (3 - 2 * harborMask);
    height = Math.max(height, -6.5 * (1 - hs) + 2.35 * hs);
  }

  // 南侧穿岩海蚀隧道覆顶白崖岩脊 (x in [-460, -40], z in [445, 600])
  const tunnelMountain =
    Math.exp(-(((x + 235) / 215) ** 2 + ((z - 525) / 88) ** 2)) *
    (46 + 7 * Math.cos(x * 0.03) + 5 * Math.sin(z * 0.04));
  height += tunnelMountain;

  // 西北红白海角灯塔独立礁石岬角 (正对跨海长桥视线终点！)
  const capeLighthouseMound =
    Math.exp(-(((x + 508) / 48) ** 2 + ((z + 336) / 46) ** 2)) * (21.5 + 2.2 * Math.cos(x * 0.09));
  height = Math.max(height, -6.8 + capeLighthouseMound);

  // 外海远景孤立白岩海蚀柱岛屿（远离桥梁与航道，点缀深蓝海平面）
  const seaStackEast =
    Math.exp(-(((x - 650) / 62) ** 2 + ((z - 85) / 78) ** 2)) * (34 + 6 * Math.sin(z * 0.05));
  const seaStackWest =
    Math.exp(-(((x + 715) / 58) ** 2 + ((z - 40) / 85) ** 2)) * (29 + 5 * Math.cos(z * 0.04));

  return Math.max(height, -6.8 + seaStackEast, -6.8 + seaStackWest);
}

const tidalBuilt = buildCircuitFromNodes(TIDAL_CONTROL_NODES, TIDAL_SECTORS, 18);

export const TIDAL_COAST_TRACK: HorizonTrackData = {
  id: "tidal_coast",
  version: 1,
  numberBadge: "02",
  kicker: "TIDAL COAST CIRCUIT",
  name: "潮汐海岸",
  subtitle: "清晨侧光白崖海岸 · 海蚀岩洞、斜拉跨海长桥与海角灯塔",
  atmosphereTag: "清晨 · 白崖海雾",
  isNew: true,
  roadWidth: ROAD_WIDTH,
  roadHalfWidth: ROAD_HALF_WIDTH,
  guardrailOffset: GUARDRAIL_OFFSET,
  waterLevel: WATER_LEVEL,
  worldHalfExtent: 790,
  medalTargets: {
    gold: 67_000, // 01:07.000
    silver: 77_500, // 01:17.500
    bronze: 92_000, // 01:32.000
  },
  sectors: TIDAL_SECTORS,
  samples: tidalBuilt.samples,
  totalLength: tidalBuilt.totalLength,
  speedTraps: [
    makeSpeedTrapFor(
      tidalBuilt.samples,
      ROAD_WIDTH,
      0.702,
      "trap_sea_tunnel_exit",
      "穿岩海蚀洞口测速门",
    ),
    makeSpeedTrapFor(
      tidalBuilt.samples,
      ROAD_WIDTH,
      0.848,
      "trap_tidal_bridge",
      "潮汐跨海长桥极速门",
    ),
  ],
  // 14 个检查点（刻意与原图 12 个不同，检验全链路动态检查点数量支持）
  checkpoints: makeCheckpointsFor(tidalBuilt.samples, 14, 16.5),
  landmarks: [
    makeLandmarkFor(
      tidalBuilt.samples,
      0.012,
      "lm_tidal_harbor",
      "晨曦港口维修棚",
      "港口龙门吊与海雾晨光 · 赛事起点直道",
    ),
    makeLandmarkFor(
      tidalBuilt.samples,
      0.235,
      "lm_tidal_white_cliff",
      "白崖观海长坡",
      "层状白色石灰岩壁 · 东海无垠海平线",
    ),
    makeLandmarkFor(
      tidalBuilt.samples,
      0.415,
      "lm_tidal_twin_hairpins",
      "双生云崖回头弯",
      "海拔 36.5 米白崖之巅 · 大小半径连续发卡弯",
    ),
    makeLandmarkFor(
      tidalBuilt.samples,
      0.648,
      "lm_tidal_sea_tunnel",
      "穿岩海蚀拱洞",
      "流光拱顶灯带与渐亮洞口 · 出洞直扑跨海桥",
    ),
    makeLandmarkFor(
      tidalBuilt.samples,
      0.888,
      "lm_tidal_lighthouse",
      "白石海角灯塔湾",
      "745 米跨海桥视觉灯塔地标 · 宽阔下坡漂移 S 弯",
    ),
  ],
  brakeSignIndices: [42, 134, 152, 188, 204, 272, 354, 376],
  balloons: [],
  lighthouseSpot: { x: -508, y: 14.2, z: -336 },
  harborCranes: [
    { x: -125, y: 2.3, z: -442, yaw: 0 },
    { x: 35, y: 2.3, z: -442, yaw: 0 },
  ],
  isTunnelZone: (zone) => zone === "sea_tunnel",
  isBridgeZone: (zone) => zone === "sea_bridge",
  hasCurbZone: (zone) =>
    zone === "twin_hairpins" ||
    zone === "lighthouse_bay" ||
    zone === "harbor_return" ||
    zone === "harbor",
  queryNaturalTerrainHeight: queryTidalNaturalTerrain,
};

export const HORIZON_TRACKS: readonly HorizonTrackData[] = [
  TWILIGHT_LAKE_TRACK,
  TIDAL_COAST_TRACK,
] as const;

export function isValidTrackId(raw: unknown): raw is HorizonTrackId {
  return raw === "twilight_lake" || raw === "tidal_coast";
}

export function normalizeTrackId(raw: unknown): HorizonTrackId {
  return isValidTrackId(raw) ? raw : "twilight_lake";
}

export function getHorizonTrack(id?: string | null): HorizonTrackData {
  if (id === "tidal_coast") return TIDAL_COAST_TRACK;
  return TWILIGHT_LAKE_TRACK;
}

/* ============================================================================
 * 通用几何与地表查询函数（默认回退 TWILIGHT_LAKE_TRACK，保持所有既有调用与测试零破坏）
 * ========================================================================== */

export function getRoadSampleAt(
  index: number,
  track: HorizonTrackData = TWILIGHT_LAKE_TRACK,
): RoadSample {
  return sampleAt(track.samples, index);
}

/** 精确查询世界坐标 (x, z) 在指定赛道上的最近投影点（含带符号横向偏移与倾角高程） */
export function queryClosestRoad(
  x: number,
  z: number,
  hintIndex?: number,
  track: HorizonTrackData = TWILIGHT_LAKE_TRACK,
): ClosestRoadInfo {
  const samples = track.samples;
  const n = samples.length;
  let bestIdx = 0;
  let bestDistSq = Number.POSITIVE_INFINITY;

  if (hintIndex !== undefined && hintIndex >= 0) {
    for (let offset = -24; offset <= 24; offset++) {
      const idx = (((hintIndex + offset) % n) + n) % n;
      const s = samples[idx];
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

  if (bestDistSq > 1600) {
    for (let i = 0; i < n; i++) {
      const s = samples[i];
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
  let sample = sampleAt(samples, bestIdx);
  for (const index of [bestIdx - 1, bestIdx]) {
    const a = sampleAt(samples, index);
    const b = sampleAt(samples, index + 1);
    const vx = b.x - a.x;
    const vz = b.z - a.z;
    const denom = vx * vx + vz * vz || 1;
    const t = Math.max(0, Math.min(1, ((x - a.x) * vx + (z - a.z) * vz) / denom));
    const px = a.x + t * vx;
    const pz = a.z + t * vz;
    const d = (x - px) ** 2 + (z - pz) ** 2;
    if (d >= bestDistSq) continue;
    bestDistSq = d;
    const mix = (u: number, v: number) => u + (v - u) * t;
    const dx = mix(a.tx, b.tx);
    const dz = mix(a.tz, b.tz);
    const len = Math.hypot(dx, dz) || 1;
    const dist = mix(a.dist, b.index === 0 ? track.totalLength : b.dist);
    const frac = dist / track.totalLength;
    const sectorIndex = resolveSectorIndexFor(track.sectors, frac);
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
      zone: track.sectors[sectorIndex]?.id ?? a.zone,
    };
  }
  const signedOffset = (x - sample.x) * sample.nx + (z - sample.z) * sample.nz;
  const distance = Math.sqrt(bestDistSq);
  const roadY = sample.y + signedOffset * Math.sin(sample.bank);

  return {
    sample,
    sampleIndex: bestIdx,
    distance,
    signedOffset,
    onRoad: Math.abs(signedOffset) <= track.roadHalfWidth + 0.6,
    roadY,
    bank: sample.bank,
    pitch: sample.pitch,
  };
}

export function queryNaturalTerrainHeight(
  x: number,
  z: number,
  track: HorizonTrackData = TWILIGHT_LAKE_TRACK,
): number {
  return track.queryNaturalTerrainHeight(x, z);
}

/** 融合公路走廊、高架跨海/跨湖桥与周边自然地貌的综合地表查询 */
export function queryGround(
  x: number,
  z: number,
  hintIndex?: number,
  track: HorizonTrackData = TWILIGHT_LAKE_TRACK,
): GroundQueryResult {
  const roadInfo = queryClosestRoad(x, z, hintIndex, track);

  if (roadInfo.distance <= track.roadHalfWidth + 1.4) {
    return {
      height: roadInfo.roadY,
      surface: "road",
      pitch: roadInfo.pitch,
      bank: roadInfo.bank,
      roadInfo,
    };
  }

  let naturalY = track.queryNaturalTerrainHeight(x, z);
  if (track.id === "twilight_lake") {
    const shore = Math.max(
      0,
      Math.min(1, (x + 333) / 53, (300 - x) / 90, (z + 340) / 50, (-100 - z) / 50),
    );
    const bay = shore * shore * (3 - 2 * shore);
    const island =
      Math.exp(-(((x + 86) / 97) ** 2 + ((z + 126) / 43) ** 2)) *
      (31 + 6 * Math.cos(x * 0.066) + 3 * Math.sin(z * 0.13));
    naturalY = naturalY * (1 - bay) - bay * 5 + island;
  } else {
    // 潮汐海岸：东侧白崖外侧（沿路左法向 -nx 为外海侧）陡降至海平面，内侧（+nx 方向）抬升为层状白色岩壁！
    const s = roadInfo.sample;
    if (s.zone === "cliff_climb" || s.zone === "twin_hairpins") {
      // 顺时针行驶时右侧(+signedOffset)为半岛内侧，左侧(-signedOffset)为外海悬崖侧
      if (roadInfo.signedOffset < -(track.guardrailOffset + 2.8) && s.zone === "cliff_climb") {
        const dropT = Math.min(1, (-roadInfo.signedOffset - (track.guardrailOffset + 2.8)) / 24);
        const dropSmooth = dropT * dropT * (3 - 2 * dropT);
        naturalY = naturalY * (1 - dropSmooth) + -6.5 * dropSmooth;
      } else if (
        roadInfo.signedOffset > track.guardrailOffset + 4.2 &&
        roadInfo.signedOffset < 54
      ) {
        // 内侧白色岩壁在护栏外 4.2m 后陡峭拔起（既不挡跟车相机，又形成压迫感白崖走廊）
        const wallT = Math.min(1, (roadInfo.signedOffset - (track.guardrailOffset + 4.2)) / 18);
        const wallSmooth = wallT * wallT * (3 - 2 * wallT);
        const strataStep = Math.floor((s.y + wallSmooth * 18) / 3.5) * 0.55;
        naturalY = Math.max(naturalY, s.y + wallSmooth * 21 + strataStep);
      }
    }
  }

  const blendDist = roadInfo.distance - (track.roadHalfWidth + 1.4);

  // 跨湖/跨海大桥下方保持真实水深，绝不把海面/湖底拉起到桥面；穿岩隧道外覆山脊也不向下塌陷到海里
  if (
    !track.isBridgeZone(roadInfo.sample.zone) &&
    !track.isTunnelZone(roadInfo.sample.zone) &&
    blendDist < 26
  ) {
    const t = blendDist / 26;
    const smooth = t * t * (3 - 2 * t);
    const h = roadInfo.sample.y * (1 - smooth) + naturalY * smooth;
    return {
      height: Math.max(track.waterLevel, h),
      surface: h < track.waterLevel ? "water" : "offroad",
      pitch: roadInfo.pitch * (1 - smooth),
      bank: 0,
      roadInfo,
    };
  }

  if (naturalY < track.waterLevel) {
    return {
      height: track.waterLevel,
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

export function getCheckpointAt(
  index: number,
  track: HorizonTrackData = TWILIGHT_LAKE_TRACK,
): RaceCheckpoint {
  const list = track.checkpoints;
  const len = list.length;
  return list[((index % len) + len) % len] as RaceCheckpoint;
}

export function getDefaultSpawn(track: HorizonTrackData = TWILIGHT_LAKE_TRACK): {
  x: number;
  y: number;
  z: number;
  yaw: number;
  sampleIndex: number;
} {
  const s = getRoadSampleAt(2, track);
  return {
    x: s.x,
    y: s.y + 0.04,
    z: s.z,
    yaw: yawFromTangent(s.tx, s.tz),
    sampleIndex: s.index,
  };
}

// 向后兼容默认导出（对应 01 暮光湖环线）
export const MEDAL_TARGETS = TWILIGHT_LAKE_TRACK.medalTargets;
export const TRACK_SECTORS = TWILIGHT_LAKE_TRACK.sectors;
export const ROAD_SAMPLES = TWILIGHT_LAKE_TRACK.samples;
export const ROAD_TOTAL_LENGTH = TWILIGHT_LAKE_TRACK.totalLength;
export const SPEED_TRAPS = TWILIGHT_LAKE_TRACK.speedTraps;
export const RACE_CHECKPOINTS = TWILIGHT_LAKE_TRACK.checkpoints;
export const LANDMARKS = TWILIGHT_LAKE_TRACK.landmarks;
export const HOT_AIR_BALLOONS = TWILIGHT_LAKE_TRACK.balloons;
