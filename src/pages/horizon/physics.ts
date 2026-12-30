/**
 * 地平线（Horizon）— 多赛道 3D 坡度/弯道倾角贴合车辆物理 + 金属护栏滑移反馈 + 幽灵车轨迹回放（零 DOM 依赖）
 */

import type { HorizonModelId } from "@shared/types";
import type { HorizonCarSpec } from "./cars";
import {
  type HorizonTrackData,
  TWILIGHT_LAKE_TRACK,
  getDefaultSpawn,
  getRoadSampleAt,
  queryClosestRoad,
  yawFromTangent,
} from "./world-data";

export const SPEED_TO_KMH = 3.6;
const CAR_HALF_WIDTH = 0.96;

export interface VehicleInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1 (right) .. +1 (left)
  handbrake: boolean;
  nitro: boolean;
}

export interface VehicleState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number; // rad, 0 = -Z, positive = turn left
  angularVel: number;
  steerVisual: number; // -1..1 front wheel visual steer
  roadPitch: number; // road slope along car forward
  roadBank: number; // road lateral banking roll
  bodyRoll: number; // total visual body roll (suspension + road bank)
  bodyPitch: number; // total visual body pitch (squat/dive + road slope)
  wheelSpin: number;
  speed: number; // signed forward speed (m/s)
  speedKmh: number;
  gear: number; // -1 (R), 1..6
  rpm: number; // 0.16..1.0
  nitro: number; // 0..100
  nitroActive: boolean;
  nitroNeedsRelease: boolean;
  drifting: boolean;
  driftAngle: number;
  driftPoints: number;
  driftMultiplier: number;
  driftChainTimer: number;
  wallRubIntensity: number; // 0..1 guardrail scrape feedback
  impactIntensity: number; // 0..1 camera shake feedback
  // 环线位置追踪
  roadSampleIndex: number;
  roadOffset: number; // signed lateral offset from centerline
  lapFraction: number; // 0..1
  sectorIndex: number;
}

export interface PhysicsStepEvents {
  bankedDriftScore: number;
  driftChainBroken: boolean;
  crossedStartLine: boolean;
  crossedStartBackward: boolean;
  wallHit: boolean;
}

export interface GhostFrame {
  t: number; // elapsed ms
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  frac: number; // 0..1
}

export interface GhostRun {
  lapMs: number;
  trackVersion?: number;
  modelId?: HorizonModelId;
  frames: GhostFrame[];
}

export function createInitialVehicleState(
  track: HorizonTrackData = TWILIGHT_LAKE_TRACK,
): VehicleState {
  const spawn = getDefaultSpawn(track);
  const sample = getRoadSampleAt(spawn.sampleIndex, track);
  return {
    x: spawn.x,
    y: spawn.y,
    z: spawn.z,
    vx: 0,
    vz: 0,
    yaw: spawn.yaw,
    angularVel: 0,
    steerVisual: 0,
    roadPitch: sample.pitch,
    roadBank: sample.bank,
    bodyRoll: sample.bank,
    bodyPitch: sample.pitch,
    wheelSpin: 0,
    speed: 0,
    speedKmh: 0,
    gear: 1,
    rpm: 0.18,
    nitro: 100,
    nitroActive: false,
    nitroNeedsRelease: false,
    drifting: false,
    driftAngle: 0,
    driftPoints: 0,
    driftMultiplier: 1,
    driftChainTimer: 0,
    wallRubIntensity: 0,
    impactIntensity: 0,
    roadSampleIndex: sample.index,
    roadOffset: 0,
    lapFraction: sample.frac,
    sectorIndex: sample.sectorIndex,
  };
}

export function teleportVehicle(
  state: VehicleState,
  x: number,
  z: number,
  yaw: number,
  track: HorizonTrackData = TWILIGHT_LAKE_TRACK,
): void {
  const info = queryClosestRoad(x, z, undefined, track);
  state.x = x;
  state.y = info.roadY + 0.03;
  state.z = z;
  state.vx = 0;
  state.vz = 0;
  state.yaw = yaw;
  state.angularVel = 0;
  state.steerVisual = 0;
  state.roadPitch = info.pitch;
  state.roadBank = info.bank;
  state.bodyRoll = info.bank;
  state.bodyPitch = info.pitch;
  state.speed = 0;
  state.speedKmh = 0;
  state.gear = 1;
  state.rpm = 0.18;
  state.nitroActive = false;
  state.nitroNeedsRelease = false;
  state.drifting = false;
  state.driftAngle = 0;
  state.driftPoints = 0;
  state.driftMultiplier = 1;
  state.driftChainTimer = 0;
  state.wallRubIntensity = 0;
  state.impactIntensity = 0;
  state.roadSampleIndex = info.sampleIndex;
  state.roadOffset = info.signedOffset;
  state.lapFraction = info.sample.frac;
  state.sectorIndex = info.sample.sectorIndex;
}

export function resetVehicleToRoad(
  state: VehicleState,
  track: HorizonTrackData = TWILIGHT_LAKE_TRACK,
): void {
  const closest = queryClosestRoad(state.x, state.z, state.roadSampleIndex, track);
  const s = closest.sample;
  const yaw = yawFromTangent(s.tx, s.tz);
  state.x = s.x;
  state.y = s.y + 0.03;
  state.z = s.z;
  state.vx = 0;
  state.vz = 0;
  state.yaw = yaw;
  state.angularVel = 0;
  state.steerVisual = 0;
  state.roadPitch = s.pitch;
  state.roadBank = s.bank;
  state.bodyRoll = s.bank;
  state.bodyPitch = s.pitch;
  state.speed = 0;
  state.speedKmh = 0;
  state.gear = 1;
  state.rpm = 0.18;
  state.nitroActive = false;
  state.nitroNeedsRelease = false;
  state.drifting = false;
  state.driftAngle = 0;
  state.driftPoints = 0;
  state.driftMultiplier = 1;
  state.driftChainTimer = 0;
  state.wallRubIntensity = 0;
  state.impactIntensity = 0;
  state.roadSampleIndex = closest.sampleIndex;
  state.roadOffset = 0;
  state.lapFraction = s.frac;
  state.sectorIndex = s.sectorIndex;
}

export function computeGearAndRpm(
  forwardSpeed: number,
  maxSpeed: number,
  nitroActive: boolean,
): { gear: number; rpm: number } {
  if (forwardSpeed < -0.6) {
    const revNorm = Math.min(1, Math.abs(forwardSpeed) / 22);
    return { gear: -1, rpm: 0.24 + revNorm * 0.66 };
  }
  const absSpd = Math.max(0, forwardSpeed);
  const ratio = Math.min(1.16, absSpd / Math.max(1, maxSpeed));
  const thresholds = [0, 0.17, 0.33, 0.5, 0.68, 0.86, 1.22];
  let gear = 1;
  for (let g = 1; g <= 6; g++) {
    if (ratio >= (thresholds[g - 1] ?? 0)) {
      gear = g;
    }
  }
  const lo = thresholds[gear - 1] ?? 0;
  const hi = thresholds[gear] ?? 1.22;
  const local = Math.max(0, Math.min(1, (ratio - lo) / Math.max(0.05, hi - lo)));
  const rpm = Math.min(1, Math.max(0.18, 0.22 + local * 0.72 + (nitroActive ? 0.08 : 0)));
  return { gear, rpm };
}

export function stepVehiclePhysics(
  state: VehicleState,
  input: VehicleInput,
  car: HorizonCarSpec,
  dtRaw: number,
  assist = false,
  track: HorizonTrackData = TWILIGHT_LAKE_TRACK,
): PhysicsStepEvents {
  const dt = Math.min(0.05, Math.max(0.001, dtRaw));
  const events: PhysicsStepEvents = {
    bankedDriftScore: 0,
    driftChainBroken: false,
    crossedStartLine: false,
    crossedStartBackward: false,
    wallHit: false,
  };

  state.impactIntensity = Math.max(0, state.impactIntensity - dt * 3.8);
  state.wallRubIntensity = Math.max(0, state.wallRubIntensity - dt * 5.0);

  const prevFrac = state.lapFraction;

  // 当前朝向的前进 / 右向单位向量
  const fwdX = -Math.sin(state.yaw);
  const fwdZ = -Math.cos(state.yaw);
  const rightX = Math.cos(state.yaw);
  const rightZ = -Math.sin(state.yaw);

  let vForward = state.vx * fwdX + state.vz * fwdZ;
  const vLateral = state.vx * rightX + state.vz * rightZ;

  // 平滑可视化前轮转向角
  const targetSteer = Math.max(-1, Math.min(1, input.steer));
  const response = input.handbrake ? 18 : targetSteer === 0 ? 14 : 9;
  state.steerVisual += (targetSteer - state.steerVisual) * (1 - Math.exp(-dt * response));

  // 耗尽后继续回充，但同一次长按不能反复触发加速和视野变化。
  const boostHeld = input.nitro && input.throttle > 0.1;
  if (!boostHeld) state.nitroNeedsRelease = false;
  else if (state.nitro <= 1.5) state.nitroNeedsRelease = true;
  state.nitroActive = boostHeld && !state.nitroNeedsRelease;
  if (state.nitroActive) {
    state.nitro = Math.max(0, state.nitro - dt * 25);
  } else {
    state.nitro = Math.min(100, state.nitro + dt * (state.drifting ? 16 : 6.2));
  }

  // 轻微路肩抓地差异（砾石 RS 路肩损耗更低）
  const onShoulder = Math.abs(state.roadOffset) > track.roadHalfWidth - 0.5;
  const shoulderPenalty = 0.35 * (car.shoulderDragMul ?? 1.0);
  const shoulderDrag = onShoulder ? 0.2 + shoulderPenalty : 0.2;
  const topSpeed = car.maxSpeed + (state.nitroActive ? car.nitroBonusSpeed : 0);

  // 加速与制动（含温和坡度重力影响）
  const slopeAccel = -Math.sin(state.roadPitch) * 6.5;
  vForward += slopeAccel * dt;

  if (input.throttle > 0) {
    const speedRatio = Math.max(0, vForward / Math.max(1, topSpeed));
    const torqueCurve = Math.max(0.2, 1 - speedRatio * 0.68);
    const boost = state.nitroActive ? car.nitroAccel : 0;
    vForward += (car.accel * torqueCurve * input.throttle + boost) * dt;
  }

  if (input.brake > 0) {
    if (vForward > 1.2) {
      vForward = Math.max(0, vForward - car.brake * input.brake * dt);
    } else {
      vForward = Math.max(-22, vForward - car.accel * 0.55 * input.brake * dt);
    }
  }

  if (input.handbrake) {
    vForward *= Math.max(0, 1 - dt * 0.85);
  }

  // 空气阻力与滚动阻力
  if (input.throttle <= 0 && input.brake <= 0) {
    vForward *= Math.max(0, 1 - (shoulderDrag + 0.34) * dt);
  } else {
    vForward *= Math.max(0, 1 - shoulderDrag * 0.42 * dt);
  }

  if (vForward > topSpeed) {
    vForward += (topSpeed - vForward) * Math.min(1, dt * 3.8);
  }

  // 速度自适应转向 + 漂移横摆惯性
  const speedAbs = Math.hypot(vForward, vLateral);
  const steerAuthority = Math.min(1, speedAbs / 7.5) * (1 / (1 + speedAbs * 0.009));
  const dirSign = vForward >= -0.2 ? 1 : -1;
  const driftTurnBoost = input.handbrake ? 1.44 : 1.0;
  let correction = 0;
  if (assist && !input.handbrake && vForward > 6 && targetSteer === 0) {
    const road = getRoadSampleAt(state.roadSampleIndex, track);
    const error = yawFromTangent(road.tx, road.tz) - state.yaw;
    if (Math.cos(error) > 0.75)
      correction = Math.max(
        -0.22,
        Math.min(0.22, Math.sin(error) * 1.8 + state.roadOffset * 0.022),
      );
  }
  const targetAngVel =
    state.steerVisual * car.steerRate * steerAuthority * driftTurnBoost * dirSign + correction;
  state.angularVel += (targetAngVel - state.angularVel) * Math.min(1, dt * 11.5);
  state.yaw += state.angularVel * dt;

  // 重新投影速度以形成真实的漂移侧滑角
  const nextFwdX = -Math.sin(state.yaw);
  const nextFwdZ = -Math.cos(state.yaw);
  const nextRightX = Math.cos(state.yaw);
  const nextRightZ = -Math.sin(state.yaw);

  const worldVx = fwdX * vForward + rightX * vLateral;
  const worldVz = fwdZ * vForward + rightZ * vLateral;
  let newFwd = worldVx * nextFwdX + worldVz * nextFwdZ;
  let newLat = worldVx * nextRightX + worldVz * nextRightZ;

  const shoulderGripFactor =
    car.shoulderDragMul !== undefined ? 1 - 0.22 * car.shoulderDragMul : 0.78;
  const effectiveGrip = input.handbrake
    ? car.driftGrip
    : onShoulder
      ? car.grip * shoulderGripFactor
      : car.grip;
  newLat *= Math.exp(-effectiveGrip * dt);

  if (input.handbrake && Math.abs(newLat) > 4 && input.throttle > 0.2) {
    newFwd += Math.abs(newLat) * 0.1 * dt;
  }

  state.vx = nextFwdX * newFwd + nextRightX * newLat;
  state.vz = nextFwdZ * newFwd + nextRightZ * newLat;

  // 推进位置
  state.x += state.vx * dt;
  state.z += state.vz * dt;

  // 投影回当前赛道公路，处理连续金属护栏柔和碰撞滑移
  const roadInfo = queryClosestRoad(state.x, state.z, state.roadSampleIndex, track);
  const maxAllowedOffset = track.guardrailOffset - CAR_HALF_WIDTH;

  if (Math.abs(roadInfo.signedOffset) > maxAllowedOffset) {
    const sign = roadInfo.signedOffset >= 0 ? 1 : -1;
    const clampedOffset = sign * maxAllowedOffset;
    const s = roadInfo.sample;

    state.x = s.x + s.nx * clampedOffset;
    state.z = s.z + s.nz * clampedOffset;

    const vAlong = state.vx * s.tx + state.vz * s.tz;
    const vNormal = state.vx * s.nx + state.vz * s.nz;
    if (vNormal * sign > 0) {
      const impact = Math.abs(vNormal);
      const damp = impact > 14 ? 0.78 : 0.91;
      const bounceNormal = -sign * Math.min(4.5, impact * 0.22);
      state.vx = s.tx * vAlong * damp + s.nx * bounceNormal;
      state.vz = s.tz * vAlong * damp + s.nz * bounceNormal;

      state.wallRubIntensity = Math.min(1, Math.max(state.wallRubIntensity, impact / 22));
      state.impactIntensity = Math.min(1, Math.max(state.impactIntensity, impact / 32));
      events.wallHit = true;

      if (impact > 15 && state.driftPoints > 0) {
        state.driftPoints = 0;
        state.driftMultiplier = 1;
        state.driftChainTimer = 0;
        events.driftChainBroken = true;
      }
    }
  }

  // 更新最终公路高程、倾角与分段进度
  const finalRoad = queryClosestRoad(state.x, state.z, roadInfo.sampleIndex, track);
  state.roadSampleIndex = finalRoad.sampleIndex;
  state.roadOffset = finalRoad.signedOffset;
  state.lapFraction = finalRoad.sample.frac;
  state.sectorIndex = finalRoad.sample.sectorIndex;
  state.y = finalRoad.roadY + 0.02;

  // 顺向冲过起点/终点龙门（从 >0.88 跨越至 <0.12 且沿赛道正向速度 > 3 m/s）
  const trackForwardSpeed = state.vx * finalRoad.sample.tx + state.vz * finalRoad.sample.tz;
  if (prevFrac > 0.88 && state.lapFraction < 0.12 && trackForwardSpeed > 3 && newFwd > 3) {
    events.crossedStartLine = true;
  } else if (prevFrac < 0.12 && state.lapFraction > 0.88) {
    events.crossedStartBackward = true;
  }

  // 计算车辆朝向下的真实坡度与横向倾角
  const alignDot = nextFwdX * finalRoad.sample.tx + nextFwdZ * finalRoad.sample.tz;
  const targetRoadPitch = finalRoad.pitch * alignDot;
  const targetRoadBank = finalRoad.bank * alignDot;
  state.roadPitch += (targetRoadPitch - state.roadPitch) * Math.min(1, dt * 10);
  state.roadBank += (targetRoadBank - state.roadBank) * Math.min(1, dt * 10);

  // 最终速度与挡位转速
  const finalFwd = state.vx * nextFwdX + state.vz * nextFwdZ;
  const finalLat = state.vx * nextRightX + state.vz * nextRightZ;
  const totalSpeed = Math.hypot(state.vx, state.vz);

  state.speed = finalFwd;
  state.speedKmh = Math.round(totalSpeed * SPEED_TO_KMH);
  state.wheelSpin += finalFwd * dt * 2.55;

  const { gear, rpm } = computeGearAndRpm(finalFwd, car.maxSpeed, state.nitroActive);
  state.gear = gear;
  state.rpm = rpm;

  // 漂移连击判定（1x–5x）
  const slipAngle = totalSpeed > 9 ? Math.atan2(finalLat, Math.max(1, Math.abs(finalFwd))) : 0;
  state.driftAngle = slipAngle;
  const isDriftingNow = totalSpeed > 14 && Math.abs(slipAngle) > 0.18 && finalFwd > 6;
  state.drifting = isDriftingNow;

  if (isDriftingNow) {
    const angleWeight = Math.min(1.85, Math.abs(slipAngle) * 1.65);
    const speedWeight = Math.min(2.5, totalSpeed / 25);
    const earned = Math.round(angleWeight * speedWeight * 175 * dt);
    state.driftPoints += Math.max(1, earned);
    state.driftChainTimer = 2.3;
    state.driftMultiplier = Math.min(5, 1 + Math.floor(state.driftPoints / 1200));
  } else if (state.driftPoints > 0) {
    state.driftChainTimer -= dt;
    if (state.driftChainTimer <= 0) {
      events.bankedDriftScore = Math.round(state.driftPoints * state.driftMultiplier);
      state.driftPoints = 0;
      state.driftMultiplier = 1;
      state.driftChainTimer = 0;
    }
  }

  // 动态悬架俯仰与侧倾
  const suspRoll = Math.max(-0.085, Math.min(0.085, -finalLat * 0.0055 - targetSteer * 0.028));
  const suspPitch =
    input.throttle > 0 && state.nitroActive
      ? 0.038
      : input.throttle > 0 && finalFwd < topSpeed * 0.8
        ? 0.018
        : input.brake > 0 && finalFwd > 4
          ? -0.042
          : 0;

  state.bodyRoll += (state.roadBank + suspRoll - state.bodyRoll) * Math.min(1, dt * 11);
  state.bodyPitch += (state.roadPitch + suspPitch - state.bodyPitch) * Math.min(1, dt * 10);

  return events;
}

/** 按时间插值采样幽灵车位姿 */
export function sampleGhostAtTime(ghost: GhostRun, elapsedMs: number): GhostFrame | null {
  const frames = ghost.frames;
  if (frames.length === 0) return null;
  const first = frames[0];
  const last = frames[frames.length - 1];
  if (!first || !last) return null;
  if (elapsedMs <= first.t) return first;
  if (elapsedMs >= last.t) return last;

  let lo = 0;
  let hi = frames.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    const f = frames[mid];
    if (f && f.t <= elapsedMs) lo = mid;
    else hi = mid;
  }

  const a = frames[lo] as GhostFrame;
  const b = frames[hi] as GhostFrame;
  const span = Math.max(1, b.t - a.t);
  const t = Math.max(0, Math.min(1, (elapsedMs - a.t) / span));

  let dYaw = b.yaw - a.yaw;
  while (dYaw > Math.PI) dYaw -= Math.PI * 2;
  while (dYaw < -Math.PI) dYaw += Math.PI * 2;

  return {
    t: elapsedMs,
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
    yaw: a.yaw + dYaw * t,
    pitch: a.pitch + (b.pitch - a.pitch) * t,
    roll: a.roll + (b.roll - a.roll) * t,
    frac: a.frac + (b.frac - a.frac) * t,
  };
}

/** 计算当前圈速与最佳幽灵车在相同路段进度下的实时时间差（负数=领先，正数=落后） */
export function computeGhostDeltaMs(
  ghost: GhostRun | null,
  currentFrac: number,
  currentElapsedMs: number,
): number | null {
  if (!ghost || ghost.frames.length < 4) return null;
  if (currentFrac < 0.01 || currentFrac > 0.995) return null;

  for (let i = 1; i < ghost.frames.length; i++) {
    const a = ghost.frames[i - 1];
    const b = ghost.frames[i];
    if (!a || !b) continue;
    if (currentFrac >= a.frac && currentFrac <= b.frac) {
      const span = Math.max(1e-5, b.frac - a.frac);
      const t = (currentFrac - a.frac) / span;
      const ghostTimeAtFrac = a.t + (b.t - a.t) * t;
      return Math.round(currentElapsedMs - ghostTimeAtFrac);
    }
  }
  return null;
}

export function getSampleCount(track: HorizonTrackData = TWILIGHT_LAKE_TRACK): number {
  return track.samples.length;
}
