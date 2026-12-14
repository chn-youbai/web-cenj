/**
 * 霓虹地平线 — 纯函数街机拟真车辆物理引擎（零 DOM 依赖）
 *
 * 特性：
 * - 速度与车头朝向解耦（真实的侧滑角与可控手刹漂移）
 * - 6 挡自动变速箱与转速模拟（驱动数字转速表与合成引擎声）
 * - 氮气推进与漂移/腾空充能循环
 * - 跳台抛物线腾空与着陆弹跳计算
 * - 连续 Forza 风格漂移技能连击积分（1x–5x 倍率）
 */

import type { HorizonCarSpec } from "./cars";
import {
  WORLD_HALF_EXTENT,
  WORLD_OBSTACLES,
  getDefaultSpawn,
  queryClosestRoad,
  queryGround,
} from "./world-data";

export const SPEED_TO_KMH = 3.6;
const GRAVITY = 24;
const CAR_COLLISION_RADIUS = 1.65;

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
  vy: number;
  vz: number;
  yaw: number; // rad, 0 = -Z, positive = turn left
  angularVel: number;
  steerVisual: number; // -1..1 front wheel angle
  bodyRoll: number; // rad
  bodyPitch: number; // rad
  wheelSpin: number; // rad
  speed: number; // signed forward speed (m/s)
  speedKmh: number;
  gear: number; // -1 (R), 1..6
  rpm: number; // 0.15..1.0
  nitro: number; // 0..100
  nitroActive: boolean;
  grounded: boolean;
  surface: "road" | "offroad" | "ramp" | "water";
  drifting: boolean;
  driftAngle: number; // rad
  // 连续漂移技能链
  driftPoints: number;
  driftMultiplier: number;
  driftChainTimer: number;
  // 腾空特技
  airTime: number;
  airStartX: number;
  airStartZ: number;
  // 碰撞反馈强度 (0..1)
  impactIntensity: number;
}

export interface PhysicsStepEvents {
  bankedDriftScore: number;
  driftChainBroken: boolean;
  landedJumpMeters: number;
  landedJumpBonus: number;
}

export function createInitialVehicleState(): VehicleState {
  const spawn = getDefaultSpawn();
  return {
    x: spawn.x,
    y: spawn.y,
    z: spawn.z,
    vx: 0,
    vy: 0,
    vz: 0,
    yaw: spawn.yaw,
    angularVel: 0,
    steerVisual: 0,
    bodyRoll: 0,
    bodyPitch: 0,
    wheelSpin: 0,
    speed: 0,
    speedKmh: 0,
    gear: 1,
    rpm: 0.18,
    nitro: 100,
    nitroActive: false,
    grounded: true,
    surface: "road",
    drifting: false,
    driftAngle: 0,
    driftPoints: 0,
    driftMultiplier: 1,
    driftChainTimer: 0,
    airTime: 0,
    airStartX: spawn.x,
    airStartZ: spawn.z,
    impactIntensity: 0,
  };
}

export function teleportVehicle(state: VehicleState, x: number, z: number, yaw: number): void {
  const ground = queryGround(x, z);
  state.x = x;
  state.y = ground.height + 0.05;
  state.z = z;
  state.vx = 0;
  state.vy = 0;
  state.vz = 0;
  state.yaw = yaw;
  state.angularVel = 0;
  state.bodyRoll = 0;
  state.bodyPitch = 0;
  state.speed = 0;
  state.speedKmh = 0;
  state.gear = 1;
  state.rpm = 0.18;
  state.grounded = true;
  state.surface = ground.surface;
  state.drifting = false;
  state.driftAngle = 0;
  state.airTime = 0;
  state.impactIntensity = 0;
}

/** 将车辆复位到最近的公路中心线 */
export function resetVehicleToRoad(state: VehicleState): void {
  const closest = queryClosestRoad(state.x, state.z);
  const s = closest.sample;
  const yaw = Math.atan2(-s.tx, -s.tz);
  teleportVehicle(state, s.x, s.z, yaw);
}

/** 6 挡自动挡位与转速计算 */
export function computeGearAndRpm(
  forwardSpeed: number,
  maxSpeed: number,
  nitroActive: boolean,
): { gear: number; rpm: number } {
  if (forwardSpeed < -0.8) {
    const revNorm = Math.min(1, Math.abs(forwardSpeed) / 24);
    return { gear: -1, rpm: 0.25 + revNorm * 0.65 };
  }
  const absSpd = Math.max(0, forwardSpeed);
  const ratio = Math.min(1.15, absSpd / Math.max(1, maxSpeed));
  const thresholds = [0, 0.18, 0.34, 0.52, 0.7, 0.87, 1.2];
  let gear = 1;
  for (let g = 1; g <= 6; g++) {
    if (ratio >= (thresholds[g - 1] ?? 0)) {
      gear = g;
    }
  }
  const lo = thresholds[gear - 1] ?? 0;
  const hi = thresholds[gear] ?? 1.2;
  const local = Math.max(0, Math.min(1, (ratio - lo) / Math.max(0.05, hi - lo)));
  const rpmBase = 0.22 + local * 0.72 + (nitroActive ? 0.08 : 0);
  return { gear, rpm: Math.min(1, Math.max(0.18, rpmBase)) };
}

export function stepVehiclePhysics(
  state: VehicleState,
  input: VehicleInput,
  car: HorizonCarSpec,
  dtRaw: number,
): PhysicsStepEvents {
  const dt = Math.min(0.05, Math.max(0.001, dtRaw));
  const events: PhysicsStepEvents = {
    bankedDriftScore: 0,
    driftChainBroken: false,
    landedJumpMeters: 0,
    landedJumpBonus: 0,
  };

  state.impactIntensity = Math.max(0, state.impactIntensity - dt * 3.5);

  // 当前朝向的前进单位向量与右向单位向量
  const fwdX = -Math.sin(state.yaw);
  const fwdZ = -Math.cos(state.yaw);
  const rightX = Math.cos(state.yaw);
  const rightZ = -Math.sin(state.yaw);

  let vForward = state.vx * fwdX + state.vz * fwdZ;
  let vLateral = state.vx * rightX + state.vz * rightZ;

  // 平滑可视化前轮转角
  const targetSteer = Math.max(-1, Math.min(1, input.steer));
  state.steerVisual += (targetSteer - state.steerVisual) * Math.min(1, dt * 14);

  // 氮气消耗与自动回充
  const wantsNitro = input.nitro && input.throttle > 0.1 && state.nitro > 1.5;
  state.nitroActive = wantsNitro;
  if (wantsNitro) {
    state.nitro = Math.max(0, state.nitro - dt * 26);
  } else {
    const passiveRegen = state.drifting ? 15 : !state.grounded ? 12 : 6.5;
    state.nitro = Math.min(100, state.nitro + dt * passiveRegen);
  }

  const surfaceFactor =
    state.surface === "offroad" ? car.offroadFactor : state.surface === "water" ? 0.45 : 1.0;
  const topSpeed = (car.maxSpeed + (state.nitroActive ? car.nitroBonusSpeed : 0)) * surfaceFactor;

  if (state.grounded) {
    // 加速与制动
    if (input.throttle > 0) {
      const speedRatio = Math.max(0, vForward / Math.max(1, topSpeed));
      const torqueCurve = Math.max(0.18, 1 - speedRatio * 0.72);
      const boost = state.nitroActive ? car.nitroAccel : 0;
      vForward += (car.accel * torqueCurve * input.throttle + boost) * dt;
    }

    if (input.brake > 0) {
      if (vForward > 1.5) {
        vForward = Math.max(0, vForward - car.brake * input.brake * dt);
      } else {
        vForward = Math.max(-24, vForward - car.accel * 0.58 * input.brake * dt);
      }
    }

    if (input.handbrake) {
      vForward *= Math.max(0, 1 - dt * 0.9);
    }

    // 空气阻力与滚动阻力
    const drag = state.surface === "offroad" ? 0.55 : state.surface === "water" ? 2.4 : 0.22;
    if (input.throttle <= 0 && input.brake <= 0) {
      vForward *= Math.max(0, 1 - (drag + 0.35) * dt);
    } else {
      vForward *= Math.max(0, 1 - drag * 0.45 * dt);
    }

    // 限速柔化
    if (vForward > topSpeed) {
      vForward += (topSpeed - vForward) * Math.min(1, dt * 3.5);
    }

    // 转向与漂移横摆角速度
    const speedAbs = Math.hypot(vForward, vLateral);
    const steerAuthority = Math.min(1, speedAbs / 8) * (1 / (1 + speedAbs * 0.0085));
    const dirSign = vForward >= -0.2 ? 1 : -1;
    const driftTurnBoost = input.handbrake ? 1.42 : 1.0;
    const targetAngVel = targetSteer * car.steerRate * steerAuthority * driftTurnBoost * dirSign;
    state.angularVel += (targetAngVel - state.angularVel) * Math.min(1, dt * 11);
    state.yaw += state.angularVel * dt;

    // 漂移 vs 正常抓地力的侧向速度衰减
    const effectiveGrip = input.handbrake
      ? car.driftGrip
      : state.surface === "offroad"
        ? car.grip * 0.62
        : car.grip;

    // 旋转车体后，重新投影保持惯性滑行感（这就是“甩尾”物理来源）
    const nextFwdX = -Math.sin(state.yaw);
    const nextFwdZ = -Math.cos(state.yaw);
    const nextRightX = Math.cos(state.yaw);
    const nextRightZ = -Math.sin(state.yaw);

    // 由旧局部速度合成世界速度，再投影到新朝向
    const worldVx = fwdX * vForward + rightX * vLateral;
    const worldVz = fwdZ * vForward + rightZ * vLateral;
    let newFwd = worldVx * nextFwdX + worldVz * nextFwdZ;
    let newLat = worldVx * nextRightX + worldVz * nextRightZ;

    // 侧向抓地力收敛侧滑速度
    const lateralDamp = Math.exp(-effectiveGrip * dt);
    newLat *= lateralDamp;

    // 手刹漂移时维持一定向前的推进动量，手感更爽快像 Forza
    if (input.handbrake && Math.abs(newLat) > 4 && input.throttle > 0.2) {
      newFwd += Math.abs(newLat) * 0.12 * dt;
    }

    state.vx = nextFwdX * newFwd + nextRightX * newLat;
    state.vz = nextFwdZ * newFwd + nextRightZ * newLat;
    vForward = newFwd;
    vLateral = newLat;
  } else {
    // 空中微调姿态
    state.yaw += targetSteer * 0.45 * dt;
    state.vx *= 1 - 0.05 * dt;
    state.vz *= 1 - 0.05 * dt;
    state.vy -= GRAVITY * dt;
  }

  // 推进位置
  state.x += state.vx * dt;
  state.z += state.vz * dt;
  state.y += state.vy * dt;

  // 地图外边界柔性反弹
  let collided = false;
  if (state.x < -WORLD_HALF_EXTENT) {
    state.x = -WORLD_HALF_EXTENT;
    state.vx = Math.abs(state.vx) * 0.45;
    collided = true;
  } else if (state.x > WORLD_HALF_EXTENT) {
    state.x = WORLD_HALF_EXTENT;
    state.vx = -Math.abs(state.vx) * 0.45;
    collided = true;
  }
  if (state.z < -WORLD_HALF_EXTENT) {
    state.z = -WORLD_HALF_EXTENT;
    state.vz = Math.abs(state.vz) * 0.45;
    collided = true;
  } else if (state.z > WORLD_HALF_EXTENT) {
    state.z = WORLD_HALF_EXTENT;
    state.vz = -Math.abs(state.vz) * 0.45;
    collided = true;
  }

  // 建筑与巨岩 AABB 滑移碰撞（绝不卡死）
  for (const ob of WORLD_OBSTACLES) {
    const dx = state.x - ob.x;
    const dz = state.z - ob.z;
    const limX = ob.halfW + CAR_COLLISION_RADIUS;
    const limZ = ob.halfD + CAR_COLLISION_RADIUS;
    if (Math.abs(dx) < limX && Math.abs(dz) < limZ && state.y < ob.height + 1.5) {
      const penX = limX - Math.abs(dx);
      const penZ = limZ - Math.abs(dz);
      if (penX < penZ) {
        const sign = dx >= 0 ? 1 : -1;
        state.x = ob.x + sign * limX;
        state.vx = sign * Math.max(3, Math.abs(state.vx) * 0.3);
        state.vz *= 0.82;
      } else {
        const sign = dz >= 0 ? 1 : -1;
        state.z = ob.z + sign * limZ;
        state.vz = sign * Math.max(3, Math.abs(state.vz) * 0.3);
        state.vx *= 0.82;
      }
      collided = true;
    }
  }

  if (collided) {
    const impactSpeed = Math.hypot(state.vx, state.vz);
    state.impactIntensity = Math.min(1, Math.max(state.impactIntensity, impactSpeed / 45));
    // 严重撞击打断当前漂移连击
    if (impactSpeed > 18 && state.driftPoints > 0) {
      state.driftPoints = 0;
      state.driftMultiplier = 1;
      state.driftChainTimer = 0;
      events.driftChainBroken = true;
    }
  }

  // 地形高度贴合与跳台腾空检测
  const ground = queryGround(state.x, state.z);
  state.surface = ground.surface;

  const wasGrounded = state.grounded;
  if (state.y <= ground.height + 0.08 && state.vy <= 0.5) {
    state.y = ground.height;
    if (!wasGrounded && state.airTime > 0.35) {
      const dist = Math.hypot(state.x - state.airStartX, state.z - state.airStartZ);
      if (dist >= 12) {
        events.landedJumpMeters = Math.round(dist);
        events.landedJumpBonus = Math.round(dist * 18);
        state.driftPoints += events.landedJumpBonus;
        state.driftChainTimer = 2.6;
        state.impactIntensity = Math.max(state.impactIntensity, 0.35);
      }
    }
    state.vy = 0;
    state.grounded = true;
    state.airTime = 0;

    // 驶过跳台坡面时赋予向上弹射速度
    if (ground.inRamp && vForward > 16) {
      const rampFwdX = -Math.sin(ground.rampYaw);
      const rampFwdZ = -Math.cos(ground.rampYaw);
      const align = Math.max(0, state.vx * rampFwdX + state.vz * rampFwdZ);
      if (align > 14) {
        const launchVy = align * ground.rampSlope * 1.15;
        if (launchVy > 5.5) {
          state.vy = launchVy;
          state.grounded = false;
          state.airStartX = state.x;
          state.airStartZ = state.z;
          state.airTime = 0;
        }
      }
    }
  } else {
    if (wasGrounded) {
      state.airStartX = state.x;
      state.airStartZ = state.z;
      state.airTime = 0;
    }
    state.grounded = false;
    state.airTime += dt;
  }

  // 重新计算最终速度与侧滑角
  const finalFwdX = -Math.sin(state.yaw);
  const finalFwdZ = -Math.cos(state.yaw);
  const finalRightX = Math.cos(state.yaw);
  const finalRightZ = -Math.sin(state.yaw);
  const finalFwd = state.vx * finalFwdX + state.vz * finalFwdZ;
  const finalLat = state.vx * finalRightX + state.vz * finalRightZ;
  const totalHorizSpeed = Math.hypot(state.vx, state.vz);

  state.speed = finalFwd;
  state.speedKmh = Math.round(totalHorizSpeed * SPEED_TO_KMH);
  state.wheelSpin += finalFwd * dt * 2.2;

  const { gear, rpm } = computeGearAndRpm(finalFwd, car.maxSpeed, state.nitroActive);
  state.gear = gear;
  state.rpm = rpm;

  // 漂移状态判定与连续积分链
  const slipAngle = totalHorizSpeed > 8 ? Math.atan2(finalLat, Math.max(1, Math.abs(finalFwd))) : 0;
  state.driftAngle = slipAngle;
  const isDriftingNow =
    state.grounded && totalHorizSpeed > 13 && Math.abs(slipAngle) > 0.19 && finalFwd > 5;
  state.drifting = isDriftingNow;

  if (isDriftingNow) {
    const angleWeight = Math.min(1.8, Math.abs(slipAngle) * 1.6);
    const speedWeight = Math.min(2.5, totalHorizSpeed / 26);
    const earned = Math.round(angleWeight * speedWeight * 165 * dt);
    state.driftPoints += Math.max(1, earned);
    state.driftChainTimer = 2.2;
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

  // 车身动态侧倾与俯仰
  const targetRoll = state.grounded
    ? Math.max(-0.14, Math.min(0.14, -finalLat * 0.008 - targetSteer * 0.04))
    : 0;
  const targetPitch = !state.grounded
    ? Math.max(-0.35, Math.min(0.35, state.vy * 0.025))
    : ground.inRamp
      ? 0.2
      : input.throttle > 0 && state.nitroActive
        ? 0.055
        : input.brake > 0 && finalFwd > 5
          ? -0.055
          : 0;
  state.bodyRoll += (targetRoll - state.bodyRoll) * Math.min(1, dt * 10);
  state.bodyPitch += (targetPitch - state.bodyPitch) * Math.min(1, dt * 8);

  return events;
}
