import { getCarSpec } from "@/pages/horizon/cars";
import {
  type GhostRun,
  computeGearAndRpm,
  computeGhostDeltaMs,
  createInitialVehicleState,
  resetVehicleToRoad,
  sampleGhostAtTime,
  stepVehiclePhysics,
  teleportVehicle,
} from "@/pages/horizon/physics";
import {
  GUARDRAIL_OFFSET,
  LANDMARKS,
  RACE_CHECKPOINTS,
  ROAD_SAMPLES,
  ROAD_TOTAL_LENGTH,
  SPEED_TRAPS,
  TRACK_SECTORS,
  getRoadSampleAt,
  queryClosestRoad,
} from "@/pages/horizon/world-data";
import { describe, expect, it } from "vitest";

describe("Horizon Twilight Lake Circuit Geometry, Physics & Ghost Engine", () => {
  it("builds a 3km+ elevated 8-sector mountain-lake circuit with speed traps and landmarks", () => {
    expect(ROAD_SAMPLES.length).toBeGreaterThanOrEqual(360);
    expect(ROAD_TOTAL_LENGTH).toBeGreaterThan(3000);
    expect(TRACK_SECTORS).toHaveLength(8);
    expect(RACE_CHECKPOINTS).toHaveLength(12);
    expect(SPEED_TRAPS).toHaveLength(2);
    expect(LANDMARKS).toHaveLength(5);

    const elevations = ROAD_SAMPLES.map((s) => s.y);
    expect(Math.max(...elevations) - Math.min(...elevations)).toBeGreaterThan(25);

    const first = getRoadSampleAt(0);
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

  it("initiates handbrake drifts, accumulates skill chain points, and banks score cleanly", () => {
    const car = getCarSpec("drift_rx9");
    const state = createInitialVehicleState();

    for (let i = 0; i < 100; i++) {
      stepVehiclePhysics(
        state,
        { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false },
        car,
        1 / 60,
      );
    }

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

  it("keeps the car safely deflected inside metallic guardrails and interpolates Ghost Car runs accurately", () => {
    const car = getCarSpec("apex_gtr");
    const state = createInitialVehicleState();
    const s = getRoadSampleAt(10);

    // 尝试高速向路外护栏斜冲
    teleportVehicle(
      state,
      s.x + s.nx * (GUARDRAIL_OFFSET - 1.2),
      s.z + s.nz * (GUARDRAIL_OFFSET - 1.2),
      0,
    );
    state.vx = s.nx * 35 + s.tx * 20;
    state.vz = s.nz * 35 + s.tz * 20;

    const ev = stepVehiclePhysics(
      state,
      { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false },
      car,
      1 / 60,
    );
    expect(ev.wallHit).toBe(true);
    expect(Math.abs(state.roadOffset)).toBeLessThanOrEqual(GUARDRAIL_OFFSET);

    resetVehicleToRoad(state);
    expect(Math.abs(state.roadOffset)).toBeLessThan(0.5);

    const ghost: GhostRun = {
      lapMs: 65_000,
      frames: [
        { t: 0, x: 0, y: 2, z: 0, yaw: 0, pitch: 0, roll: 0, frac: 0.0 },
        { t: 1000, x: 50, y: 4, z: 0, yaw: 0.4, pitch: 0.1, roll: 0.05, frac: 0.25 },
        { t: 2000, x: 100, y: 6, z: 0, yaw: 0.8, pitch: 0.2, roll: 0.1, frac: 0.5 },
        { t: 3000, x: 150, y: 8, z: 0, yaw: 1.2, pitch: 0.1, roll: 0.05, frac: 0.75 },
      ],
    };
    const mid = sampleGhostAtTime(ghost, 1500);
    expect(mid?.x).toBeCloseTo(75, 4);
    expect(mid?.y).toBeCloseTo(5, 4);
    expect(mid?.yaw).toBeCloseTo(0.6, 4);

    // 在 frac=0.25 时幽灵车耗时 1000ms，玩家耗时 850ms -> 领先 -150ms
    expect(computeGhostDeltaMs(ghost, 0.25, 850)).toBe(-150);
  });
});
