import { HORIZON_CARS, getCarSpec } from "@/pages/horizon/cars";
import {
  computeGearAndRpm,
  createInitialVehicleState,
  resetVehicleToRoad,
  stepVehiclePhysics,
  teleportVehicle,
} from "@/pages/horizon/physics";
import {
  LANDMARKS,
  RACE_CHECKPOINTS,
  ROAD_SAMPLES,
  ROAD_TOTAL_LENGTH,
  SPEED_TRAPS,
  STUNT_RAMPS,
  queryClosestRoad,
  queryGround,
} from "@/pages/horizon/world-data";
import { describe, expect, it } from "vitest";

describe("Neon Horizon Open-World Geometry & Vehicle Physics", () => {
  it("builds a closed 2km+ highway loop with checkpoints, ramps, speed traps, and landmarks", () => {
    expect(ROAD_SAMPLES.length).toBeGreaterThanOrEqual(200);
    expect(ROAD_TOTAL_LENGTH).toBeGreaterThan(1800);
    expect(RACE_CHECKPOINTS).toHaveLength(12);
    expect(SPEED_TRAPS).toHaveLength(2);
    expect(STUNT_RAMPS).toHaveLength(3);
    expect(LANDMARKS).toHaveLength(5);

    const first = ROAD_SAMPLES[0];
    expect(first).toBeDefined();
    if (!first) return;
    const query = queryClosestRoad(first.x, first.z);
    expect(query.onRoad).toBe(true);
    expect(query.distance).toBeLessThan(0.5);
  });

  it("accelerates smoothly, upshifts through gears, and boosts faster with nitro", () => {
    const car = getCarSpec("spectre_v12");
    const normalState = createInitialVehicleState();
    const nitroState = createInitialVehicleState();

    for (let i = 0; i < 120; i++) {
      stepVehiclePhysics(
        normalState,
        { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false },
        car,
        1 / 60,
      );
      stepVehiclePhysics(
        nitroState,
        { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: true },
        car,
        1 / 60,
      );
    }

    expect(normalState.speedKmh).toBeGreaterThan(150);
    expect(nitroState.speedKmh).toBeGreaterThan(normalState.speedKmh);
    expect(nitroState.nitro).toBeLessThan(100);
    expect(nitroState.gear).toBeGreaterThanOrEqual(3);

    const rev = computeGearAndRpm(-10, car.maxSpeed, false);
    expect(rev.gear).toBe(-1);
  });

  it("initiates controllable handbrake drifts, builds skill chain points, and banks score cleanly", () => {
    const car = getCarSpec("drift_rx9");
    const state = createInitialVehicleState();

    // 先加速到高速
    for (let i = 0; i < 100; i++) {
      stepVehiclePhysics(
        state,
        { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false },
        car,
        1 / 60,
      );
    }

    // 拉手刹转向起漂
    let sawDrift = false;
    for (let i = 0; i < 65; i++) {
      stepVehiclePhysics(
        state,
        { throttle: 1, brake: 0, steer: 1, handbrake: true, nitro: false },
        car,
        1 / 60,
      );
      if (state.drifting) sawDrift = true;
    }

    expect(sawDrift).toBe(true);
    expect(state.driftPoints).toBeGreaterThan(50);

    // 放开手刹直行等待技能链结算
    let banked = 0;
    for (let i = 0; i < 200; i++) {
      const ev = stepVehiclePhysics(
        state,
        { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false },
        car,
        1 / 60,
      );
      if (ev.bankedDriftScore > 0) {
        banked = ev.bankedDriftScore;
        break;
      }
    }
    expect(banked).toBeGreaterThan(50);
  });

  it("launches airborne off a stunt ramp and resets cleanly to nearest highway", () => {
    const car = getCarSpec(HORIZON_CARS[0]?.id ?? "apex_gtr");
    const ramp = STUNT_RAMPS[0];
    expect(ramp).toBeDefined();
    if (!ramp) return;
    const state = createInitialVehicleState();

    // 放置于跳台入口并高速冲向跳台
    const fwdX = -Math.sin(ramp.yaw);
    const fwdZ = -Math.cos(ramp.yaw);
    teleportVehicle(state, ramp.x - fwdX * 18, ramp.z - fwdZ * 18, ramp.yaw);
    state.vx = fwdX * 55;
    state.vz = fwdZ * 55;

    let becameAirborne = false;
    let peakY = state.y;
    for (let i = 0; i < 90; i++) {
      stepVehiclePhysics(
        state,
        { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false },
        car,
        1 / 60,
      );
      if (!state.grounded) becameAirborne = true;
      if (state.y > peakY) peakY = state.y;
    }

    expect(becameAirborne).toBe(true);
    expect(peakY).toBeGreaterThan(ramp.baseY + 3);
    expect(queryGround(ramp.x, ramp.z).inRamp).toBe(true);

    // 测试复位到最近公路
    teleportVehicle(state, 0, 0, 0);
    resetVehicleToRoad(state);
    expect(queryClosestRoad(state.x, state.z).onRoad).toBe(true);
  });
});
