import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HORIZON_MODELS, getCarSpec, resolveEffectiveCarSpec } from "@/pages/horizon/cars";
import {
  loadBestGhost,
  loadDiscoveredLandmarks,
  loadGaragePrefs,
  loadLocalBests,
  resolveTrackStorageKeys,
  saveBestGhost,
  saveDiscoveredLandmarks,
  saveGaragePrefs,
  saveLocalBest,
} from "@/pages/horizon/leaderboard";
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
  ROAD_HALF_WIDTH,
  ROAD_SAMPLES,
  ROAD_TOTAL_LENGTH,
  SPEED_TRAPS,
  TRACK_SECTORS,
  getRoadSampleAt,
  queryClosestRoad,
} from "@/pages/horizon/world-data";
import { beforeEach, describe, expect, it } from "vitest";

function parseGlbJsonHeader(relPath: string): {
  nodes?: { name?: string }[];
  materials?: { name?: string }[];
} {
  const buf = readFileSync(resolve(process.cwd(), relPath));
  expect(buf.toString("ascii", 0, 4)).toBe("glTF");
  const jsonLen = buf.readUInt32LE(12);
  const jsonStr = buf.toString("utf8", 20, 20 + jsonLen);
  return JSON.parse(jsonStr) as {
    nodes?: { name?: string }[];
    materials?: { name?: string }[];
  };
}

describe("Horizon Multi-Track Physics, Vehicle Models, GLB Assets & Save Compatibility", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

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

  it("does not pulse boost while holding throttle and nitro through depletion", () => {
    const car = getCarSpec("apex_gtr");
    const state = createInitialVehicleState();
    const input = { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: true };
    const step = () => stepVehiclePhysics(state, input, car, 1 / 60);
    const transitions: boolean[] = [];
    for (let i = 0; i < 300; i++) {
      const wasActive = state.nitroActive;
      step();
      if (state.nitroActive !== wasActive) transitions.push(state.nitroActive);
    }
    expect(transitions).toEqual([true, false]);
    expect(state.nitro).toBeGreaterThan(6);
    input.nitro = false;
    step();
    input.nitro = true;
    step();
    expect(state.nitroActive).toBe(true);
  });

  it("rearms depleted nitro after lifting the throttle and clears boost on reset", () => {
    const car = getCarSpec("apex_gtr");
    const state = createInitialVehicleState();
    const step = (throttle: number) =>
      stepVehiclePhysics(
        state,
        { throttle, brake: 0, steer: 0, handbrake: false, nitro: true },
        car,
        1 / 60,
      );
    state.nitro = 1.5;
    for (let i = 0; i < 20; i++) step(1);
    expect(state.nitroActive).toBe(false);
    step(0);
    step(1);
    expect(state.nitroActive).toBe(true);
    const remaining = state.nitro;
    resetVehicleToRoad(state);
    expect(state.nitroActive).toBe(false);
    expect(state.nitro).toBe(remaining);
  });

  it("applies distinct ±3-5% vehicle personality traits while keeping ferrari_458 identical to baseline", () => {
    const baseSpec = getCarSpec("apex_gtr");
    const spec458 = resolveEffectiveCarSpec("apex_gtr", "ferrari_458");
    const specCape = resolveEffectiveCarSpec("apex_gtr", "cape_gt");
    const specGravel = resolveEffectiveCarSpec("apex_gtr", "gravel_rs");

    expect(spec458).toEqual(baseSpec);
    expect(specCape.maxSpeed).toBeGreaterThan(spec458.maxSpeed);
    expect(specGravel.accel).toBeGreaterThan(spec458.accel);
    expect(specGravel.steerRate).toBeGreaterThan(spec458.steerRate);

    // 压路肩行驶时，砾石 RS 速度损耗显著低于普通公路超跑
    const s = getRoadSampleAt(6);
    const shoulderX = s.x + s.nx * (ROAD_HALF_WIDTH - 0.15);
    const shoulderZ = s.z + s.nz * (ROAD_HALF_WIDTH - 0.15);

    const state458 = createInitialVehicleState();
    const stateGravel = createInitialVehicleState();
    teleportVehicle(state458, shoulderX, shoulderZ, state458.yaw);
    teleportVehicle(stateGravel, shoulderX, shoulderZ, stateGravel.yaw);

    for (let i = 0; i < 90; i++) {
      stepVehiclePhysics(
        state458,
        { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false },
        spec458,
        1 / 60,
      );
      stepVehiclePhysics(
        stateGravel,
        { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false },
        specGravel,
        1 / 60,
      );
    }
    expect(stateGravel.speed).toBeGreaterThan(state458.speed);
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

    expect(computeGhostDeltaMs(ghost, 0.25, 850)).toBe(-150);
  });

  it("preserves legacy twilight_lake v2 saves & garage prefs while isolating versioned tidal_coast saves", () => {
    // 1. 模拟旧版 cenj_horizon_garage_v2（无 trackId 与 modelId）
    window.localStorage.setItem(
      "cenj_horizon_garage_v2",
      JSON.stringify({ carId: "spectre_v12", paintHex: "#e07b1c", rimHex: "#c8a45d" }),
    );
    const legacyPrefs = loadGaragePrefs();
    expect(legacyPrefs).toEqual({
      trackId: "twilight_lake",
      modelId: "ferrari_458",
      carId: "spectre_v12",
      paintHex: "#e07b1c",
      rimHex: "#c8a45d",
    });

    // 保存新组合后可读回
    saveGaragePrefs({
      trackId: "tidal_coast",
      modelId: "cape_gt",
      carId: "spectre_v12",
      paintHex: "#1347a8",
      rimHex: "#dce3ec",
    });
    expect(loadGaragePrefs().trackId).toBe("tidal_coast");
    expect(loadGaragePrefs().modelId).toBe("cape_gt");

    // 2. 原图必须沿用旧键，新图使用独立带版本键，互不串数据
    const twilightKeys = resolveTrackStorageKeys("twilight_lake");
    const tidalKeys = resolveTrackStorageKeys("tidal_coast");
    expect(twilightKeys.bestKey).toBe("cenj_horizon_best_v2");
    expect(twilightKeys.ghostKey).toBe("cenj_horizon_ghost_v2");
    expect(twilightKeys.landmarksKey).toBe("cenj_horizon_landmarks_v2");
    expect(tidalKeys.bestKey).not.toBe(twilightKeys.bestKey);

    saveLocalBest("lap_time", 63_200, "twilight_lake");
    saveLocalBest("lap_time", 66_800, "tidal_coast");
    expect(loadLocalBests("twilight_lake").lap_time).toBe(63_200);
    expect(loadLocalBests("tidal_coast").lap_time).toBe(66_800);

    saveDiscoveredLandmarks(new Set(["lm_lakeside"]), "twilight_lake");
    saveDiscoveredLandmarks(new Set(["lm_tidal_harbor", "lm_tidal_lighthouse"]), "tidal_coast");
    expect(loadDiscoveredLandmarks("twilight_lake").size).toBe(1);
    expect(loadDiscoveredLandmarks("tidal_coast").size).toBe(2);

    const sampleFrames = [
      { t: 0, x: 0, y: 2, z: 0, yaw: 0, pitch: 0, roll: 0, frac: 0 },
      { t: 500, x: 10, y: 2, z: 0, yaw: 0, pitch: 0, roll: 0, frac: 0.2 },
      { t: 1000, x: 20, y: 2, z: 0, yaw: 0, pitch: 0, roll: 0, frac: 0.5 },
      { t: 1500, x: 30, y: 2, z: 0, yaw: 0, pitch: 0, roll: 0, frac: 0.8 },
    ];
    saveBestGhost({ lapMs: 66_800, frames: sampleFrames }, "tidal_coast", "cape_gt");
    expect(loadBestGhost("tidal_coast")?.modelId).toBe("cape_gt");
    expect(loadBestGhost("twilight_lake")).toBeNull();

    // 3. 若未来路线版本升级导致 trackVersion 不一致，自动忽略旧路线幽灵轨迹防错位
    window.localStorage.setItem(
      tidalKeys.ghostKey,
      JSON.stringify({ lapMs: 60_000, trackVersion: 999, frames: sampleFrames }),
    );
    expect(loadBestGhost("tidal_coast")).toBeNull();
  });

  it("verifies native racing GLB models have independent 4 wheels, steering wheel, and separated PBR materials", () => {
    expect(HORIZON_MODELS).toHaveLength(5);
    for (const model of HORIZON_MODELS) {
      const rel = `public/${model.glbPath.replace(/^\.\//, "")}`;
      const gltf = parseGlbJsonHeader(rel);
      if (model.fixedLivery) {
        expect(gltf.nodes?.length).toBeGreaterThan(0);
        continue;
      }
      const nodeNames = new Set((gltf.nodes ?? []).map((n) => n.name ?? ""));
      for (const reqNode of ["wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr", "steering_wheel"]) {
        expect(nodeNames.has(reqNode)).toBe(true);
      }
      const matNames = new Set((gltf.materials ?? []).map((m) => (m.name ?? "").toLowerCase()));
      expect(matNames.has("body_color") || nodeNames.has("body")).toBe(true);
      expect(matNames.has("taillight_glass") || nodeNames.has("lights_red")).toBe(true);
    }
  });
});
