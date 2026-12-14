/**
 * 霓虹地平线 / 暮光湖环线 — 旗舰超跑性能调校、清漆涂装与轮毂配色配置
 * 保持 HorizonCarId 与 /api/horizon D1 排行榜完全兼容
 */

import type { HorizonCarId } from "@shared/types";

export interface HorizonCarSpec {
  id: HorizonCarId;
  name: string;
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
  /** 车库面板展示评分 (0..100) */
  stats: {
    speed: number;
    accel: number;
    grip: number;
    drift: number;
  };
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

export const HORIZON_CARS: readonly HorizonCarSpec[] = [
  {
    id: "apex_gtr",
    name: "458 GT · 公路均衡",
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
    subtitle: "高下压力与激进齿比 · 冲击 1 分 18 秒金牌利器",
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
    name: "458 TOURING · 暮光巡航",
    subtitle: "柔顺转向与宽容容错 · 惬意兜风打卡湖岸线",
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
  { id: "blue", name: "蓝调深蓝", hex: "#1347a8", metalness: 0.68, roughness: 0.16 },
  { id: "amber", name: "落日琥珀", hex: "#e07b1c", metalness: 0.64, roughness: 0.18 },
  { id: "lime", name: "赛道荧光", hex: "#a8e61e", metalness: 0.48, roughness: 0.18 },
  { id: "pearl", name: "极光珍珠白", hex: "#eef2f6", metalness: 0.25, roughness: 0.14 },
  { id: "obsidian", name: "曜石炭黑", hex: "#171a21", metalness: 0.78, roughness: 0.16 },
] as const;

export const HORIZON_RIMS: readonly HorizonRimSwatch[] = [
  { id: "gunmetal", name: "赛道枪灰", hex: "#2d3340" },
  { id: "gold", name: "锻造暗金", hex: "#c8a45d" },
  { id: "silver", name: "镀铬亮银", hex: "#dce3ec" },
  { id: "carbon", name: "曜石碳黑", hex: "#12151c" },
  { id: "lime", name: "荧光黄绿", hex: "#c1fc34" },
] as const;

export function getCarSpec(id: string): HorizonCarSpec {
  const found = HORIZON_CARS.find((c) => c.id === id);
  if (found) return found;
  return HORIZON_CARS[0] as HorizonCarSpec;
}

export function getPaintSwatch(hex: string): HorizonPaintSwatch {
  const found = HORIZON_PAINTS.find((p) => p.hex.toLowerCase() === hex.toLowerCase());
  if (found) return found;
  return HORIZON_PAINTS[0] as HorizonPaintSwatch;
}
