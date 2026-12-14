/**
 * 地平线 · 暮光湖环线 — 极简通透 Canvas 2D 竞速 HUD 渲染器
 *
 * 参考主机级竞速 HUD 排版：
 * - 左上角：荧光黄绿竖条 + 圈速计时 / 自由漫游态 + 幽灵车实时差值（-0.42s / +0.18s）+ 金牌目标提示
 * - 右上角：当前路段名称 + 完成百分比 + 8 路段刻度进度条
 * - 左下角：半透明极细环线雷达小地图 + 玩家荧光箭头 + 幽灵车青色光点
 * - 右下角：36 段弧形 LED 转速表 + 巨型斜体数字时速 + 荧光黄绿挡位方标 + 弧形氮气槽
 * - 顶部中央：平滑漂移技能连击条 & 测速/打卡/奖牌横幅
 */

import { formatLapTimeMs } from "./leaderboard";
import type { GhostFrame, VehicleState } from "./physics";
import {
  MEDAL_TARGETS,
  ROAD_SAMPLES,
  TRACK_SECTORS,
  WORLD_HALF_EXTENT,
  getRoadSampleAt,
} from "./world-data";

export interface HudBanner {
  eyebrow: string;
  title: string;
  subtitle: string;
  accent: string;
  expiresAt: number;
}

export interface HudRenderState {
  mode: "time_trial" | "free_roam";
  lapElapsedMs: number;
  bestLapMs: number | null;
  ghostDeltaMs: number | null;
  ghostPose: GhostFrame | null;
  vehicle: VehicleState;
  carLabel: string;
  discoveredCount: number;
  totalLandmarks: number;
  banner: HudBanner | null;
  nowMs: number;
  isTouch: boolean;
}

const LIME = "#c1fc34";
const CYAN = "#38f2ff";
const AMBER = "#ffb020";
const RED = "#ff3b5c";

export class HorizonCanvasHud {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private width = 1280;
  private height = 720;
  private dpr = 1;

  // 预计算归一化小地图路径
  private mapBounds = { minX: -520, maxX: 520, minZ: -380, maxZ: 500 };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("2D HUD canvas context unavailable");
    }
    this.ctx = ctx;

    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (const s of ROAD_SAMPLES) {
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.z < minZ) minZ = s.z;
      if (s.z > maxZ) maxZ = s.z;
    }
    this.mapBounds = {
      minX: Number.isFinite(minX) ? minX - 45 : -WORLD_HALF_EXTENT,
      maxX: Number.isFinite(maxX) ? maxX + 45 : WORLD_HALF_EXTENT,
      minZ: Number.isFinite(minZ) ? minZ - 45 : -WORLD_HALF_EXTENT,
      maxZ: Number.isFinite(maxZ) ? maxZ + 45 : WORLD_HALF_EXTENT,
    };
  }

  public resize(cssWidth: number, cssHeight: number): void {
    this.width = Math.max(1, cssWidth);
    this.height = Math.max(1, cssHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
  }

  public render(state: HudRenderState): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    const compact = this.width < 980 || this.height < 560;

    this.drawTopLeftTimer(ctx, state, compact);
    this.drawTopRightSectorBar(ctx, state, compact);
    this.drawBottomLeftMinimap(ctx, state, compact);
    this.drawBottomRightTachometer(ctx, state, compact);
    this.drawTopCenterOverlays(ctx, state, compact);
  }

  private drawTopLeftTimer(
    ctx: CanvasRenderingContext2D,
    state: HudRenderState,
    compact: boolean,
  ): void {
    const x = compact ? 16 : 28;
    const y = compact ? 16 : 24;

    ctx.save();
    // 荧光黄绿竖条
    ctx.fillStyle = state.mode === "time_trial" ? LIME : CYAN;
    ctx.fillRect(x, y, 4, compact ? 42 : 52);

    // 标签
    ctx.font = `700 ${compact ? 11 : 12}px 'IBM Plex Mono', 'Plus Jakarta Sans Variable', sans-serif`;
    ctx.fillStyle = "rgba(241, 245, 249, 0.9)";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.shadowColor = "rgba(0, 0, 0, 0.65)";
    ctx.shadowBlur = 8;

    const label = state.mode === "time_trial" ? "圈速  TIME TRIAL" : "自由漫游  FREE ROAM";
    ctx.fillText(label, x + 12, y);

    // 主时间读数
    ctx.font = `800 italic ${compact ? 26 : 34}px 'IBM Plex Mono', Arial, sans-serif`;
    ctx.fillStyle = "#ffffff";
    const timeText = formatLapTimeMs(state.lapElapsedMs);
    ctx.fillText(timeText, x + 12, y + (compact ? 15 : 18));

    // 第二行：幽灵车实时差值或金牌目标
    const infoY = y + (compact ? 47 : 58);
    ctx.font = `700 ${compact ? 11 : 12}px 'IBM Plex Mono', sans-serif`;
    if (state.mode === "time_trial" && state.ghostDeltaMs !== null) {
      const ahead = state.ghostDeltaMs <= 0;
      const sec = (Math.abs(state.ghostDeltaMs) / 1000).toFixed(2);
      ctx.fillStyle = ahead ? LIME : RED;
      ctx.fillText(`${ahead ? "-" : "+"}${sec}s  VS GHOST`, x + 12, infoY);
    } else if (state.mode === "time_trial") {
      ctx.fillStyle = "rgba(226, 232, 240, 0.78)";
      const goldStr = formatLapTimeMs(MEDAL_TARGETS.gold);
      const bestStr = state.bestLapMs ? ` · 最佳 ${formatLapTimeMs(state.bestLapMs)}` : "";
      ctx.fillText(`金牌 ${goldStr}${bestStr}`, x + 12, infoY);
    } else {
      ctx.fillStyle = "rgba(226, 232, 240, 0.8)";
      ctx.fillText(`打卡 ${state.discoveredCount}/${state.totalLandmarks}`, x + 12, infoY);
    }
    ctx.restore();
  }

  private drawTopRightSectorBar(
    ctx: CanvasRenderingContext2D,
    state: HudRenderState,
    compact: boolean,
  ): void {
    // 右侧为暂停按钮预留空间
    const rightPad = this.width < 520 ? 14 : 74;
    const y = this.width < 520 ? 96 : compact ? 35 : 44;
    const barW = compact ? 148 : 205;
    const xRight = this.width - rightPad;
    const xLeft = xRight - barW;

    const sector = TRACK_SECTORS[state.vehicle.sectorIndex] ?? TRACK_SECTORS[0];
    const pct = Math.min(99, Math.max(0, Math.round(state.vehicle.lapFraction * 100)));

    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.65)";
    ctx.shadowBlur = 8;

    // 路段名称与完成百分比
    ctx.textBaseline = "bottom";
    ctx.textAlign = "right";
    ctx.font = `800 italic ${compact ? 18 : 22}px 'IBM Plex Mono', Arial, sans-serif`;
    ctx.fillStyle = "#ffffff";
    ctx.fillText(`${pct}%`, xRight, y);

    ctx.font = `700 ${compact ? 13 : 15}px 'Plus Jakarta Sans Variable', 'Microsoft YaHei UI', sans-serif`;
    ctx.fillStyle = "rgba(241, 245, 249, 0.92)";
    ctx.fillText(sector?.name ?? "湖岸直道", xRight - (compact ? 48 : 62), y - 2);

    // 8 路段进度刻度条
    const lineY = y + 10;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.34)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(xLeft, lineY);
    ctx.lineTo(xRight, lineY);
    ctx.stroke();

    // 已完成高亮线段
    const fillX = xLeft + barW * state.vehicle.lapFraction;
    ctx.strokeStyle = LIME;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(xLeft, lineY);
    ctx.lineTo(fillX, lineY);
    ctx.stroke();

    // 9 条刻度竖线代表 8 个路段区间
    ctx.strokeStyle = "rgba(255, 255, 255, 0.65)";
    ctx.lineWidth = 1.5;
    for (let i = 0; i <= 8; i++) {
      const tx = xLeft + barW * (TRACK_SECTORS[i]?.startFrac ?? 1);
      ctx.beginPath();
      ctx.moveTo(tx, lineY - 4);
      ctx.lineTo(tx, lineY + 4);
      ctx.stroke();
    }

    // 当前游标点
    ctx.fillStyle = LIME;
    ctx.beginPath();
    ctx.arc(fillX, lineY, 4, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  private drawBottomLeftMinimap(
    ctx: CanvasRenderingContext2D,
    state: HudRenderState,
    compact: boolean,
  ): void {
    const r = compact ? 52 : 76;
    const cx = (compact ? 14 : 26) + r;
    const cy = this.height - (state.isTouch ? 96 : compact ? 20 : 26) - r;

    ctx.save();
    // 半透明圆盘底板
    ctx.fillStyle = "rgba(9, 14, 24, 0.56)";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    const spanX = this.mapBounds.maxX - this.mapBounds.minX;
    const spanZ = this.mapBounds.maxZ - this.mapBounds.minZ;
    const scale = (r * 1.58) / Math.max(spanX, spanZ);
    const midX = (this.mapBounds.minX + this.mapBounds.maxX) * 0.5;
    const midZ = (this.mapBounds.minZ + this.mapBounds.maxZ) * 0.5;

    const toMap = (wx: number, wz: number): [number, number] => [
      cx + (wx - midX) * scale,
      cy + (wz - midZ) * scale,
    ];

    // 白色环线赛道轨迹
    ctx.beginPath();
    for (let i = 0; i < ROAD_SAMPLES.length; i += 2) {
      const s = getRoadSampleAt(i);
      const [mx, my] = toMap(s.x, s.z);
      if (i === 0) ctx.moveTo(mx, my);
      else ctx.lineTo(mx, my);
    }
    ctx.closePath();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
    ctx.lineWidth = compact ? 2 : 2.6;
    ctx.stroke();

    // 起点标点
    const s0 = getRoadSampleAt(0);
    const [sx, sy] = toMap(s0.x, s0.z);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(sx, sy, 3.2, 0, Math.PI * 2);
    ctx.fill();

    // 幽灵车青色光点
    if (state.ghostPose) {
      const [gx, gy] = toMap(state.ghostPose.x, state.ghostPose.z);
      ctx.fillStyle = CYAN;
      ctx.beginPath();
      ctx.arc(gx, gy, 3.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // 玩家荧光黄绿箭头
    const [px, py] = toMap(state.vehicle.x, state.vehicle.z);
    ctx.translate(px, py);
    ctx.rotate(-state.vehicle.yaw);
    ctx.fillStyle = LIME;
    ctx.strokeStyle = "#09101a";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, -7.5);
    ctx.lineTo(5.2, 5.8);
    ctx.lineTo(0, 3.2);
    ctx.lineTo(-5.2, 5.8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.restore();
  }

  private drawBottomRightTachometer(
    ctx: CanvasRenderingContext2D,
    state: HudRenderState,
    compact: boolean,
  ): void {
    const r = compact ? 62 : 84;
    const cx = this.width - (compact ? 14 : 28) - r;
    const cy = this.height - (state.isTouch ? 132 : compact ? 20 : 28) - r;

    ctx.save();
    // 柔和暗影圆形表盘
    const bgGrad = ctx.createRadialGradient(cx, cy, r * 0.25, cx, cy, r * 1.04);
    bgGrad.addColorStop(0, "rgba(10, 15, 26, 0.72)");
    bgGrad.addColorStop(0.85, "rgba(10, 15, 26, 0.54)");
    bgGrad.addColorStop(1, "rgba(10, 15, 26, 0)");
    ctx.fillStyle = bgGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 1.04, 0, Math.PI * 2);
    ctx.fill();

    // 36 段 LED 弧形转速刻度（从左下 138° 顺时针扫到右下 42°）
    const totalSegs = 36;
    const startAngle = Math.PI * 0.76;
    const sweepAngle = Math.PI * 1.48;
    const activeSegs = Math.round(Math.max(0.05, Math.min(1, state.vehicle.rpm)) * totalSegs);
    const outerR = r * 0.95;
    const innerR = r * 0.8;

    for (let i = 0; i < totalSegs; i++) {
      const frac = i / (totalSegs - 1);
      const a = startAngle + frac * sweepAngle;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      const lit = i < activeSegs;

      if (lit) {
        ctx.strokeStyle = frac > 0.84 ? RED : frac > 0.68 ? AMBER : LIME;
      } else {
        ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
      }
      ctx.lineWidth = compact ? 3 : 3.8;
      ctx.beginPath();
      ctx.moveTo(cx + cos * innerR, cy + sin * innerR);
      ctx.lineTo(cx + cos * outerR, cy + sin * outerR);
      ctx.stroke();
    }

    // 巨型数字时速
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `900 italic ${compact ? 38 : 52}px 'IBM Plex Mono', Arial, sans-serif`;
    ctx.fillStyle = "#ffffff";
    ctx.shadowColor = "rgba(0, 0, 0, 0.6)";
    ctx.shadowBlur = 10;
    const spdStr = String(state.vehicle.speedKmh).padStart(3, "0");
    ctx.fillText(spdStr, cx, cy - (compact ? 4 : 6));
    ctx.shadowBlur = 0;

    // 下方 KM/H + 荧光黄绿挡位方块
    const subY = cy + (compact ? 25 : 34);
    ctx.font = `700 ${compact ? 11 : 12}px 'IBM Plex Mono', sans-serif`;
    ctx.fillStyle = "rgba(226, 232, 240, 0.82)";
    ctx.textAlign = "right";
    ctx.fillText("KM/H", cx + 6, subY);

    const gearText = state.vehicle.gear < 0 ? "R" : String(state.vehicle.gear);
    const boxSize = compact ? 22 : 26;
    const boxX = cx + 14;
    const boxY = subY - boxSize / 2;
    ctx.fillStyle = state.vehicle.nitroActive ? CYAN : LIME;
    ctx.fillRect(boxX, boxY, boxSize, boxSize);

    ctx.fillStyle = "#09101a";
    ctx.font = `900 italic ${compact ? 14 : 17}px 'IBM Plex Mono', Arial, sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText(gearText, boxX + boxSize / 2, subY + 0.5);

    // 底部氮气弧槽
    const nitroW = r * 1.05;
    const nitroH = 4;
    const nitroX = cx - nitroW / 2;
    const nitroY = cy + r * 0.72;
    ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
    ctx.fillRect(nitroX, nitroY, nitroW, nitroH);
    ctx.fillStyle = state.vehicle.nitroActive ? "#ffffff" : CYAN;
    ctx.fillRect(nitroX, nitroY, nitroW * (state.vehicle.nitro / 100), nitroH);

    ctx.restore();
  }

  private drawTopCenterOverlays(
    ctx: CanvasRenderingContext2D,
    state: HudRenderState,
    compact: boolean,
  ): void {
    const cx = this.width * 0.5;
    let cursorY = this.width < 520 ? 132 : compact ? 68 : 26;

    // 漂移连击胶囊
    if (state.vehicle.driftPoints >= 20) {
      ctx.save();
      const val = Math.round(state.vehicle.driftPoints).toLocaleString();
      const text = `DRIFT  ${val}  ×${state.vehicle.driftMultiplier}`;
      ctx.font = `800 italic ${compact ? 16 : 20}px 'IBM Plex Mono', Arial, sans-serif`;
      const tw = ctx.measureText(text).width + 32;
      const th = compact ? 32 : 38;

      ctx.fillStyle = "rgba(10, 16, 28, 0.76)";
      ctx.strokeStyle = LIME;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(cx - tw / 2, cursorY, tw, th, 999);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, cx, cursorY + th / 2 + 1);
      ctx.restore();
      cursorY += th + 10;
    }

    // 测速 / 打卡 / 完赛事件横幅
    if (state.banner && state.nowMs < state.banner.expiresAt) {
      ctx.save();
      const remain = state.banner.expiresAt - state.nowMs;
      const alpha = remain < 350 ? remain / 350 : 1;
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));

      if (this.height < 500) {
        ctx.font = "bold 14px sans-serif";
        ctx.textAlign = "center";
        ctx.shadowColor = "#000";
        ctx.shadowBlur = 5;
        ctx.fillStyle = "#fff";
        ctx.fillText(state.banner.title, cx, cursorY + 12);
        ctx.restore();
        return;
      }
      const bw = Math.min(this.width - 32, compact ? 290 : 350);
      const bh = compact ? 64 : 74;
      const bx = cx - bw / 2;

      ctx.fillStyle = "rgba(10, 16, 28, 0.84)";
      ctx.strokeStyle = state.banner.accent;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(bx, cursorY, bw, bh, 12);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.font = "700 10px 'IBM Plex Mono', sans-serif";
      ctx.fillStyle = state.banner.accent;
      ctx.fillText(state.banner.eyebrow, cx, cursorY + 9);

      ctx.font = `800 ${compact ? 18 : 22}px 'Plus Jakarta Sans Variable', sans-serif`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(state.banner.title, cx, cursorY + 23);

      ctx.font = "500 11.5px 'Plus Jakarta Sans Variable', sans-serif";
      ctx.fillStyle = "rgba(226, 232, 240, 0.82)";
      ctx.fillText(state.banner.subtitle, cx, cursorY + (compact ? 46 : 51));
      ctx.restore();
    }
  }
}
