/**
 * 地平线（Horizon）— 5 款独立车型配置 + 4 套性能调校 + 金属清漆涂装与锻造轮毂
 * - 外观实车 ID (HorizonModelId) 与性能调校 ID (HorizonCarId) 解耦保存，支持五款车型与四套调校自由组合
 * - 458 保持 1.0x 原物理基准，岬湾 GT 与砾石 RS 附带 ±3%–5% 性格差异及专属机位/轮径/音色
 */

import { type HorizonCarId, type HorizonModelId, isHorizonModelId } from "@shared/types";

export interface HorizonCarSpec {
  id: HorizonCarId;
  name: string;
  tuningName: string;
  subtitle: string;
  tag: string;
  defaultPaint: string;
  defaultRim: string;
  /** 极速 (m/s)，表显 = m/s * 3.6 */
  maxSpeed: number;
  /** 氮气极速加成 (m/s) */
  nitroBonusSpeed: number;
  /** 基础加速度 (m/s^2) */
  accel: number;
  /** 制动减速度 (m/s^2) */
  brake: number;
  /** 转向灵敏度基准 (rad/s) */
  steerRate: number;
  /** 常规侧向抓地力 */
  grip: number;
  /** 手刹漂移侧向抓地力（越低越适合长滑） */
  driftGrip: number;
  /** 氮气推进加速度 */
  nitroAccel: number;
  /** 压上路肩时的额外阻力倍率（默认 1.0，拉力车型更低） */
  shoulderDragMul?: number;
  /** 车库面板展示评分 (0..100) */
  stats: {
    speed: number;
    accel: number;
    grip: number;
    drift: number;
  };
}

export interface VehicleCameraCalibration {
  chaseDist: number;
  chaseHeight: number;
  closeDist: number;
  closeHeight: number;
  hoodDist: number;
  hoodHeight: number;
  garageDist: number;
  garageHeight: number;
  garageLookY: number;
}

export interface VehiclePhysicsModifiers {
  maxSpeedMul: number;
  accelMul: number;
  steerMul: number;
  gripMul: number;
  shoulderDragMul: number;
}

export interface HorizonVehicleModelSpec {
  id: HorizonModelId;
  name: string;
  shortName: string;
  categoryTag: string;
  subtitle: string;
  traitSummary: string;
  isNew?: boolean;
  /** 来源模型的贴图将车漆与其他零件一起绘制，保留原涂装。 */
  fixedLivery?: boolean;
  glbPath: string;
  scale: number;
  yawOffset: number;
  groundOffset: number;
  wheelRadius: number;
  /** 车轮节点初始 X 轴旋转（458 为 -PI/2，Blender 标准导出新车为 0） */
  wheelBaseRotX: number;
  /** 车头在原模型中朝 +Z 时，整车转向后轮轴方向随之翻转。 */
  wheelSpinSign?: -1 | 1;
  plateCode?: string;
  platePos?: readonly [number, number, number];
  defaultCarId: HorizonCarId;
  defaultPaint: string;
  defaultRim: string;
  enginePitchScale: number;
  camera: VehicleCameraCalibration;
  physicsModifiers: VehiclePhysicsModifiers;
}

export interface HorizonPaintSwatch {
  id: string;
  name: string;
  hex: string;
  metalness: number;
  roughness: number;
}

export interface HorizonRimSwatch {
  id: string;
  name: string;
  hex: string;
}

export const HORIZON_MODELS: readonly HorizonVehicleModelSpec[] = [
  {
    id: "ferrari_458",
    name: "458 Italia GT",
    shortName: "458",
    categoryTag: "中置 V8 超跑",
    subtitle: "中置后驱低趴楔形车身 · 弯心循迹均衡稳健",
    traitSummary: "基准物理 · 高转自吸声浪",
    glbPath: "./horizon/ferrari.glb",
    scale: 1.0,
    yawOffset: 0.0,
    groundOffset: 0.0,
    wheelRadius: 0.358,
    wheelBaseRotX: -Math.PI / 2,
    plateCode: "HZ  0458",
    platePos: [0, 0.624, 2.254],
    defaultCarId: "apex_gtr",
    defaultPaint: "#c8102e",
    defaultRim: "#2d3340",
    enginePitchScale: 1.0,
    camera: {
      chaseDist: 6.35,
      chaseHeight: 2.12,
      closeDist: 5.55,
      closeHeight: 1.53,
      hoodDist: -0.42,
      hoodHeight: 1.25,
      garageDist: 5.55,
      garageHeight: 1.68,
      garageLookY: 0.62,
    },
    physicsModifiers: {
      maxSpeedMul: 1.0,
      accelMul: 1.0,
      steerMul: 1.0,
      gripMul: 1.0,
      shoulderDragMul: 1.0,
    },
  },
  {
    id: "cape_gt",
    name: "岬湾 GT",
    shortName: "岬湾 GT",
    categoryTag: "前置后驱跑车",
    subtitle: "修长机盖、外扩后轮拱、小鸭尾与双圆四环尾灯",
    traitSummary: "尾速 +3.8% · 高速抓地 +2.5%",
    isNew: true,
    glbPath: "./horizon/cape_gt.glb",
    scale: 1.0,
    yawOffset: 0.0,
    groundOffset: 0.0,
    wheelRadius: 0.355,
    wheelBaseRotX: 0.0,
    plateCode: "HZ  CAPE",
    platePos: [0, 0.5, 2.269],
    defaultCarId: "spectre_v12",
    defaultPaint: "#1347a8",
    defaultRim: "#dce3ec",
    enginePitchScale: 0.87,
    camera: {
      chaseDist: 6.42,
      chaseHeight: 2.1,
      closeDist: 5.48,
      closeHeight: 1.49,
      hoodDist: -0.26,
      hoodHeight: 1.21,
      garageDist: 5.68,
      garageHeight: 1.68,
      garageLookY: 0.62,
    },
    physicsModifiers: {
      maxSpeedMul: 1.038,
      accelMul: 1.015,
      steerMul: 0.985,
      gripMul: 1.025,
      shoulderDragMul: 1.0,
    },
  },
  {
    id: "gravel_rs",
    name: "砾石 RS",
    shortName: "砾石 RS",
    categoryTag: "宽体两厢拉力",
    subtitle: "短轴距方轮拱、直立尾窗、车顶双层尾翼、厚胎与挡泥板",
    traitSummary: "提速 +4.2% · 转向 +4.8% · 低路肩损耗",
    isNew: true,
    glbPath: "./horizon/gravel_rs.glb",
    scale: 1.0,
    yawOffset: 0.0,
    groundOffset: 0.0,
    wheelRadius: 0.365,
    wheelBaseRotX: 0.0,
    plateCode: "HZ  GRVL",
    platePos: [0, 0.56, 2.046],
    defaultCarId: "drift_rx9",
    defaultPaint: "#eef2f6",
    defaultRim: "#c8a45d",
    enginePitchScale: 1.13,
    camera: {
      chaseDist: 6.24,
      chaseHeight: 2.28,
      closeDist: 5.38,
      closeHeight: 1.7,
      hoodDist: -0.58,
      hoodHeight: 1.44,
      garageDist: 5.45,
      garageHeight: 1.8,
      garageLookY: 0.72,
    },
    physicsModifiers: {
      maxSpeedMul: 0.975,
      accelMul: 1.042,
      steerMul: 1.048,
      gripMul: 0.99,
      shoulderDragMul: 0.42,
    },
  },
  {
    id: "car_concept",
    name: "Car Concept 概念车",
    shortName: "概念车",
    categoryTag: "展厅 · 概念超跑",
    subtitle: "红色金属车漆、透明座舱和独立轮组",
    traitSummary: "稳定抓地 · 原版涂装",
    isNew: true,
    fixedLivery: true,
    glbPath: "./models/cars/car-concept.glb",
    scale: 0.94,
    yawOffset: Math.PI,
    groundOffset: 0.006,
    wheelRadius: 0.36,
    wheelBaseRotX: 0,
    wheelSpinSign: 1,
    defaultCarId: "spectre_v12",
    defaultPaint: "#c8102e",
    defaultRim: "#2d3340",
    enginePitchScale: 1.02,
    camera: {
      chaseDist: 6.9,
      chaseHeight: 2.22,
      closeDist: 5.9,
      closeHeight: 1.61,
      hoodDist: -0.4,
      hoodHeight: 1.37,
      garageDist: 6.1,
      garageHeight: 1.7,
      garageLookY: 0.63,
    },
    physicsModifiers: {
      maxSpeedMul: 1.025,
      accelMul: 1.03,
      steerMul: 1.01,
      gripMul: 1.02,
      shoulderDragMul: 1,
    },
  },
  {
    id: "toy_car",
    name: "Toy Car 收藏车",
    shortName: "收藏车",
    categoryTag: "展厅 · 复古改装车",
    subtitle: "绿色火焰涂装、镀铬保险杠和复古尾鳍",
    traitSummary: "轻快转向 · 原版涂装",
    isNew: true,
    fixedLivery: true,
    glbPath: "./models/cars/toy-car.glb",
    scale: 116,
    yawOffset: Math.PI,
    groundOffset: -0.115,
    wheelRadius: 0.305,
    wheelBaseRotX: 0,
    wheelSpinSign: 1,
    defaultCarId: "apex_gtr",
    defaultPaint: "#356b47",
    defaultRim: "#dce3ec",
    enginePitchScale: 0.92,
    camera: {
      chaseDist: 6.45,
      chaseHeight: 2.22,
      closeDist: 5.55,
      closeHeight: 1.64,
      hoodDist: -0.5,
      hoodHeight: 1.46,
      garageDist: 5.9,
      garageHeight: 1.78,
      garageLookY: 0.67,
    },
    physicsModifiers: {
      maxSpeedMul: 0.98,
      accelMul: 1.01,
      steerMul: 1.035,
      gripMul: 1,
      shoulderDragMul: 0.95,
    },
  },
] as const;

export const HORIZON_CARS: readonly HorizonCarSpec[] = [
  {
    id: "apex_gtr",
    name: "458 GT · 公路均衡",
    tuningName: "公路均衡",
    subtitle: "黄金比例抓地与出弯推背 · 全路段稳健刷圈",
    tag: "GT 均衡",
    defaultPaint: "#c8102e",
    defaultRim: "#2d3340",
    maxSpeed: 84, // ~302 km/h (nitro ~345 km/h)
    nitroBonusSpeed: 12,
    accel: 34,
    brake: 56,
    steerRate: 2.35,
    grip: 9.8,
    driftGrip: 2.55,
    nitroAccel: 22,
    stats: { speed: 86, accel: 86, grip: 90, drift: 82 },
  },
  {
    id: "spectre_v12",
    name: "458 CORSA · 极速赛道",
    tuningName: "极速赛道",
    subtitle: "高下压力与激进齿比 · 冲击全图金牌圈速利器",
    tag: "S+ 赛道",
    defaultPaint: "#e07b1c",
    defaultRim: "#c8a45d",
    maxSpeed: 93, // ~335 km/h (nitro ~385 km/h)
    nitroBonusSpeed: 14,
    accel: 39,
    brake: 62,
    steerRate: 2.25,
    grip: 11.0,
    driftGrip: 3.1,
    nitroAccel: 26,
    stats: { speed: 98, accel: 96, grip: 96, drift: 74 },
  },
  {
    id: "drift_rx9",
    name: "458 DRIFT · 山路横滑",
    tuningName: "山路横滑",
    subtitle: "超大转向角与后驱甩尾调校 · 发卡弯拉满连击",
    tag: "漂移特调",
    defaultPaint: "#1347a8",
    defaultRim: "#c1fc34",
    maxSpeed: 81, // ~292 km/h
    nitroBonusSpeed: 12,
    accel: 36,
    brake: 54,
    steerRate: 2.75,
    grip: 8.2,
    driftGrip: 1.85,
    nitroAccel: 24,
    stats: { speed: 82, accel: 88, grip: 76, drift: 99 },
  },
  {
    id: "nomad_rally",
    name: "458 TOURING · 海岸巡航",
    tuningName: "海岸巡航",
    subtitle: "柔顺转向与宽容容错 · 惬意兜风打卡山湖与海岸线",
    tag: "舒适巡航",
    defaultPaint: "#b8c4d4",
    defaultRim: "#dce3ec",
    maxSpeed: 79, // ~284 km/h
    nitroBonusSpeed: 11,
    accel: 32,
    brake: 55,
    steerRate: 2.1,
    grip: 10.6,
    driftGrip: 2.8,
    nitroAccel: 20,
    stats: { speed: 80, accel: 82, grip: 94, drift: 78 },
  },
] as const;

export const HORIZON_PAINTS: readonly HorizonPaintSwatch[] = [
  { id: "rosso", name: "跃马绯红", hex: "#c8102e", metalness: 0.42, roughness: 0.16 },
  { id: "silver", name: "暮光液银", hex: "#b8c4d4", metalness: 0.85, roughness: 0.14 },
  { id: "blue", name: "深海钴蓝", hex: "#1347a8", metalness: 0.68, roughness: 0.16 },
  { id: "amber", name: "落日琥珀", hex: "#e07b1c", metalness: 0.64, roughness: 0.18 },
  { id: "lime", name: "赛道荧光", hex: "#a8e61e", metalness: 0.48, roughness: 0.18 },
  { id: "pearl", name: "白崖珍珠", hex: "#eef2f6", metalness: 0.25, roughness: 0.14 },
  { id: "obsidian", name: "曜石炭黑", hex: "#171a21", metalness: 0.78, roughness: 0.16 },
] as const;

export const HORIZON_RIMS: readonly HorizonRimSwatch[] = [
  { id: "gunmetal", name: "赛道枪灰", hex: "#2d3340" },
  { id: "gold", name: "锻造暗金", hex: "#c8a45d" },
  { id: "silver", name: "镀铬亮银", hex: "#dce3ec" },
  { id: "carbon", name: "曜石碳黑", hex: "#12151c" },
  { id: "lime", name: "荧光黄绿", hex: "#c1fc34" },
] as const;

export function isValidModelId(raw: unknown): raw is HorizonModelId {
  return isHorizonModelId(raw);
}

export function normalizeModelId(raw: unknown): HorizonModelId {
  return isValidModelId(raw) ? raw : "ferrari_458";
}

export function getVehicleModelSpec(id?: string | null): HorizonVehicleModelSpec {
  const found = HORIZON_MODELS.find((m) => m.id === id);
  return found ?? (HORIZON_MODELS[0] as HorizonVehicleModelSpec);
}

export function getCarSpec(id: string): HorizonCarSpec {
  const found = HORIZON_CARS.find((c) => c.id === id);
  if (found) return found;
  return HORIZON_CARS[0] as HorizonCarSpec;
}

/** 融合实车性格倍率与调校参数（当 modelId === "ferrari_458" 时与原始 getCarSpec 严格一致） */
export function resolveEffectiveCarSpec(carId: string, modelId?: string | null): HorizonCarSpec {
  const base = getCarSpec(carId);
  const model = getVehicleModelSpec(modelId);
  if (model.id === "ferrari_458") {
    return base;
  }
  const m = model.physicsModifiers;
  const clampStat = (v: number) => Math.max(40, Math.min(100, Math.round(v)));
  return {
    ...base,
    name: `${model.shortName} · ${base.tuningName}`,
    maxSpeed: base.maxSpeed * m.maxSpeedMul,
    accel: base.accel * m.accelMul,
    steerRate: base.steerRate * m.steerMul,
    grip: base.grip * m.gripMul,
    shoulderDragMul: m.shoulderDragMul,
    stats: {
      speed: clampStat(base.stats.speed * m.maxSpeedMul),
      accel: clampStat(base.stats.accel * m.accelMul),
      grip: clampStat(base.stats.grip * m.gripMul),
      drift: clampStat(
        base.stats.drift * (model.id === "gravel_rs" ? 1.04 : model.id === "cape_gt" ? 0.99 : 1),
      ),
    },
  };
}

export function formatCarComboBadge(
  carId: string,
  modelId?: string | null,
): { fullLabel: string; shortBadge: string } {
  const car = getCarSpec(carId);
  const model = getVehicleModelSpec(modelId);
  return {
    fullLabel: `${model.shortName} · ${car.tuningName}`,
    shortBadge: `${model.shortName} · ${car.tag}`,
  };
}

export function getPaintSwatch(hex: string): HorizonPaintSwatch {
  const found = HORIZON_PAINTS.find((p) => p.hex.toLowerCase() === hex.toLowerCase());
  if (found) return found;
  return HORIZON_PAINTS[0] as HorizonPaintSwatch;
}
