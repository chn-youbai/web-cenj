/**
 * 霓虹地平线 — 车库车型、性能参数与霓虹涂装配置
 */

import type { HorizonCarId } from "@shared/types";

export interface HorizonCarSpec {
  id: HorizonCarId;
  name: string;
  subtitle: string;
  tag: string;
  defaultPaint: string;
  defaultUnderglow: string;
  /** 极速 (m/s)，屏幕表显 = m/s * 3.6 */
  maxSpeed: number;
  /** 氮气极速加成 (m/s) */
  nitroBonusSpeed: number;
  /** 基础加速度 (m/s^2) */
  accel: number;
  /** 制动减速度 (m/s^2) */
  brake: number;
  /** 转向角速度基准 (rad/s) */
  steerRate: number;
  /** 常规侧向抓地力 */
  grip: number;
  /** 手刹漂移侧向抓地力（越低横滑越飘逸） */
  driftGrip: number;
  /** 越野路面速度保持率 (0..1) */
  offroadFactor: number;
  /** 氮气推进倍率 */
  nitroAccel: number;
  /** 车身造型比例 */
  bodyStyle: "gt" | "hyper" | "drift" | "rally";
  /** 车库面板展示评分 (0..100) */
  stats: {
    speed: number;
    accel: number;
    drift: number;
    offroad: number;
  };
}

export interface HorizonPaintSwatch {
  id: string;
  name: string;
  hex: string;
  accent: string;
}

export const HORIZON_CARS: readonly HorizonCarSpec[] = [
  {
    id: "apex_gtr",
    name: "APEX GT-R",
    subtitle: "均衡街头超跑 · 全能操控",
    tag: "街头 GT",
    defaultPaint: "#00e5ff",
    defaultUnderglow: "#00f0ff",
    maxSpeed: 84, // ~302 km/h (nitro ~342 km/h)
    nitroBonusSpeed: 12,
    accel: 34,
    brake: 54,
    steerRate: 2.35,
    grip: 9.2,
    driftGrip: 2.55,
    offroadFactor: 0.78,
    nitroAccel: 22,
    bodyStyle: "gt",
    stats: { speed: 84, accel: 85, drift: 84, offroad: 65 },
  },
  {
    id: "spectre_v12",
    name: "SPECTRE V12",
    subtitle: "极速终极超跑 · 直线之王",
    tag: "Hypercar",
    defaultPaint: "#ff3b5c",
    defaultUnderglow: "#ff2a6d",
    maxSpeed: 93, // ~335 km/h (nitro ~385 km/h)
    nitroBonusSpeed: 14,
    accel: 39,
    brake: 58,
    steerRate: 2.15,
    grip: 10.0,
    driftGrip: 2.95,
    offroadFactor: 0.7,
    nitroAccel: 27,
    bodyStyle: "hyper",
    stats: { speed: 98, accel: 96, drift: 76, offroad: 52 },
  },
  {
    id: "drift_rx9",
    name: "DRIFT RX-9",
    subtitle: "弯道漂移神车 · 丝滑长横滑",
    tag: "漂移专精",
    defaultPaint: "#b84dff",
    defaultUnderglow: "#d946ef",
    maxSpeed: 80, // ~288 km/h (nitro ~330 km/h)
    nitroBonusSpeed: 12,
    accel: 35,
    brake: 52,
    steerRate: 2.75,
    grip: 8.2,
    driftGrip: 1.95,
    offroadFactor: 0.76,
    nitroAccel: 24,
    bodyStyle: "drift",
    stats: { speed: 80, accel: 86, drift: 99, offroad: 62 },
  },
  {
    id: "nomad_rally",
    name: "NOMAD RALLY",
    subtitle: "沙丘全地形战车 · 越野不减速",
    tag: "越野拉力",
    defaultPaint: "#22e58a",
    defaultUnderglow: "#22e58a",
    maxSpeed: 78, // ~281 km/h (offroad almost full speed)
    nitroBonusSpeed: 13,
    accel: 37,
    brake: 50,
    steerRate: 2.5,
    grip: 8.6,
    driftGrip: 2.35,
    offroadFactor: 0.96,
    nitroAccel: 25,
    bodyStyle: "rally",
    stats: { speed: 78, accel: 90, drift: 86, offroad: 99 },
  },
] as const;

export const HORIZON_PAINTS: readonly HorizonPaintSwatch[] = [
  { id: "cyan", name: "电光青", hex: "#00e5ff", accent: "#7df9ff" },
  { id: "crimson", name: "绯红炽焰", hex: "#ff3358", accent: "#ff7a90" },
  { id: "violet", name: "赛博紫", hex: "#a855f7", accent: "#e879f9" },
  { id: "amber", name: "熔岩金", hex: "#ff9e1b", accent: "#ffd166" },
  { id: "emerald", name: "霓虹绿", hex: "#10e88a", accent: "#6ee7b7" },
  { id: "pearl", name: "极光白", hex: "#e8eef7", accent: "#94a3b8" },
  { id: "obsidian", name: "暗夜黑", hex: "#1e2433", accent: "#38bdf8" },
] as const;

export const HORIZON_UNDERGLOWS: readonly { id: string; name: string; hex: string }[] = [
  { id: "cyan", name: "冰蓝霓虹", hex: "#00f0ff" },
  { id: "magenta", name: "赛博洋红", hex: "#ff2a9d" },
  { id: "amber", name: "炽热橙金", hex: "#ff9900" },
  { id: "emerald", name: "极光翠绿", hex: "#00ff9d" },
  { id: "off", name: "关闭底灯", hex: "" },
] as const;

export function getCarSpec(id: string): HorizonCarSpec {
  const found = HORIZON_CARS.find((c) => c.id === id);
  if (found) return found;
  return HORIZON_CARS[0] as HorizonCarSpec;
}
