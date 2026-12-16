import { getCarSpec, resolveEffectiveCarSpec } from "@/pages/horizon/cars";
import { buildTrackOutlineSvgPath, computeTrackBounds } from "@/pages/horizon/hud";
import { createInitialVehicleState, stepVehiclePhysics } from "@/pages/horizon/physics";
import {
  AdaptiveQuality,
  CheckpointProgress,
  RaceClock,
  SectorProgress,
} from "@/pages/horizon/race";
import {
  type HorizonTrackData,
  ROAD_SAMPLES,
  ROAD_TOTAL_LENGTH,
  TIDAL_COAST_TRACK,
  TWILIGHT_LAKE_TRACK,
  getRoadSampleAt,
  queryClosestRoad,
  queryGround,
  yawFromTangent,
} from "@/pages/horizon/world-data";
import type { HorizonModelId } from "@shared/types";
import { describe, expect, it } from "vitest";

function simulateFullLap(track: HorizonTrackData, modelId: HorizonModelId, carId = "apex_gtr") {
  const v = createInitialVehicleState(track);
  const spec = resolveEffectiveCarSpec(carId, modelId);
  const tracker = new CheckpointProgress(track);
  let completed = false;
  let collisions = 0;
  let steps = 0;

  for (let i = 0; i < 60 * 170 && !completed; i++) {
    steps = i + 1;
    const aim = getRoadSampleAt(v.roadSampleIndex + 3, track);
    const steer =
      2.7 * Math.sin(yawFromTangent(aim.x - v.x, aim.z - v.z) - v.yaw) - v.angularVel * 0.24;
    const events = stepVehiclePhysics(
      v,
      { throttle: v.speed < 34 ? 1 : 0, brake: 0, steer, handbrake: false, nitro: false },
      spec,
      1 / 60,
      true,
      track,
    );
    if (events.wallHit) collisions++;
    completed = tracker.step(v, events.crossedStartLine, events.crossedStartBackward);
  }
  return { completed, collisions, lapSeconds: steps / 60 };
}

describe("Horizon race control & multi-track circuit integrity", () => {
  it("does not count staging or paused time, even across GO", () => {
    const clock = new RaceClock();
    clock.reset(100, 3000);
    expect(clock.tick(2600).steps).toBe(0);
    clock.resume(6200);
    expect(clock.tick(6750).steps).toBe(3);
    expect(clock.elapsed).toBe(50);
    clock.resume(8275);
    expect(clock.tick(8375).steps).toBe(6);
    expect(clock.elapsed).toBe(150);
  });

  it("integrates the same two seconds of driving at 30, 60 and 144 Hz", () => {
    const run = (hz: number) => {
      const c = new RaceClock();
      const v = createInitialVehicleState();
      const spec = getCarSpec("apex_gtr");
      for (let i = 1; i <= hz * 2; i++) {
        const frame = c.tick((1000 * i) / hz);
        for (let j = 0; j < frame.steps; j++) {
          stepVehiclePhysics(
            v,
            { throttle: 1, steer: 0, brake: 0, nitro: false, handbrake: false },
            spec,
            1 / 60,
            true,
          );
        }
      }
      return v;
    };
    expect(run(30)).toEqual(run(60));
    expect(run(144)).toEqual(run(60));
  });

  it("interpolates grade and distance across every segment including closing seams on both tracks", () => {
    for (const track of [TWILIGHT_LAKE_TRACK, TIDAL_COAST_TRACK]) {
      for (const a of track.samples) {
        const b = getRoadSampleAt(a.index + 1, track);
        const q = queryClosestRoad((a.x + b.x) / 2, (a.z + b.z) / 2, a.index, track);
        expect(q.roadY).toBeCloseTo((a.y + b.y) / 2, 5);
        expect(q.sample.dist).toBeCloseTo((a.dist + (b.dist || track.totalLength)) / 2, 4);
        expect(q.distance).toBeCloseTo(0, 5);
      }
    }
    expect(ROAD_SAMPLES.length).toBe(TWILIGHT_LAKE_TRACK.samples.length);
    expect(ROAD_TOTAL_LENGTH).toBe(TWILIGHT_LAKE_TRACK.totalLength);
  });

  it("verifies Tidal Coast closure, ~3.85km length, zero planar self-intersection, and sea water beneath sea_bridge", () => {
    expect(TIDAL_COAST_TRACK.totalLength).toBeGreaterThan(3500);
    expect(TIDAL_COAST_TRACK.totalLength).toBeLessThan(4100);
    expect(TIDAL_COAST_TRACK.sectors).toHaveLength(7);
    expect(TIDAL_COAST_TRACK.checkpoints).toHaveLength(14);
    expect(TIDAL_COAST_TRACK.speedTraps).toHaveLength(2);
    expect(TIDAL_COAST_TRACK.landmarks).toHaveLength(5);

    // 平面投影无自交且非相邻采样点最小间距 > 120m，杜绝回头弯查询跳段
    const pts = TIDAL_COAST_TRACK.samples;
    const m = pts.length;
    let minNonAdjacentClearance = Number.POSITIVE_INFINITY;
    for (let i = 0; i < m; i++) {
      const pi = pts[i]!;
      for (let j = i + 36; j < m; j++) {
        if (i + m - j < 36) continue;
        const pj = pts[j]!;
        const d = Math.hypot(pi.x - pj.x, pi.z - pj.z);
        if (d < minNonAdjacentClearance) minNonAdjacentClearance = d;
      }
    }
    expect(minNonAdjacentClearance).toBeGreaterThan(120);

    // 跨海长桥正下方路外紧邻区域保持海水，不被路面高程拉起
    const bridgeSamples = pts.filter((s) => s.zone === "sea_bridge");
    expect(bridgeSamples.length).toBeGreaterThan(30);
    const midBridge = bridgeSamples[Math.floor(bridgeSamples.length * 0.5)]!;
    const besideBridge = queryGround(
      midBridge.x + midBridge.nx * 18,
      midBridge.z + midBridge.nz * 18,
      midBridge.index,
      TIDAL_COAST_TRACK,
    );
    expect(besideBridge.surface).toBe("water");
    expect(besideBridge.height).toBe(TIDAL_COAST_TRACK.waterLevel);
  });

  it("drives full clean laps across old/new tracks and all 5 vehicle models in strict checkpoint order", () => {
    const combos: [HorizonTrackData, HorizonModelId][] = [
      [TWILIGHT_LAKE_TRACK, "ferrari_458"],
      [TIDAL_COAST_TRACK, "ferrari_458"],
      [TWILIGHT_LAKE_TRACK, "cape_gt"],
      [TIDAL_COAST_TRACK, "cape_gt"],
      [TIDAL_COAST_TRACK, "gravel_rs"],
      [TWILIGHT_LAKE_TRACK, "car_concept"],
      [TIDAL_COAST_TRACK, "car_concept"],
      [TWILIGHT_LAKE_TRACK, "toy_car"],
      [TIDAL_COAST_TRACK, "toy_car"],
    ];

    for (const [track, modelId] of combos) {
      const res = simulateFullLap(track, modelId);
      expect(res.completed).toBe(true);
      expect(res.collisions).toBe(0);
    }
  });

  it("rejects skipped sectors/checkpoints, reverse start-line crossings, and mid-lap R-key resets", () => {
    const lap = new SectorProgress();
    for (const i of [1, 3, 4, 5, 6, 7]) lap.advance(i, false);
    expect(lap.advance(0, true)).toBe(false);
    for (let i = 1; i <= 7; i++) lap.advance(i, false);
    expect(lap.advance(0, true)).toBe(true);
    expect(lap.advance(0, true)).toBe(false);

    // 动态 14 检查点校验器：倒车退过终点线再正向越线不得计圈
    const cpTracker = new CheckpointProgress(TIDAL_COAST_TRACK);
    const startCp = TIDAL_COAST_TRACK.checkpoints[0]!;
    cpTracker.step(
      {
        x: startCp.x,
        z: startCp.z,
        vx: -startCp.tx * 10,
        vz: -startCp.tz * 10,
        sectorIndex: 6,
        lapFraction: 0.99,
      },
      false,
      true,
    );
    expect(
      cpTracker.step(
        {
          x: startCp.x,
          z: startCp.z,
          vx: startCp.tx * 20,
          vz: startCp.tz * 20,
          sectorIndex: 0,
          lapFraction: 0.01,
        },
        true,
        false,
      ),
    ).toBe(false);

    // 即使跑完所有检查点，若中途触发过 R 键复位 invalidateOnReset，该圈也不计有效成绩
    cpTracker.reset();
    for (let idx = 1; idx < TIDAL_COAST_TRACK.checkpoints.length; idx++) {
      const cp = TIDAL_COAST_TRACK.checkpoints[idx]!;
      const sample = getRoadSampleAt(cp.sampleIndex, TIDAL_COAST_TRACK);
      cpTracker.step(
        {
          x: cp.x,
          z: cp.z,
          vx: cp.tx * 25,
          vz: cp.tz * 25,
          sectorIndex: sample.sectorIndex,
          lapFraction: sample.frac,
        },
        false,
        false,
      );
    }
    // 补齐全部赛段推进后触发复位标记
    for (let sIdx = 1; sIdx < TIDAL_COAST_TRACK.sectors.length; sIdx++) {
      cpTracker.step(
        { x: 0, z: 0, vx: 0, vz: 0, sectorIndex: sIdx, lapFraction: sIdx / 7 },
        false,
        false,
      );
    }
    cpTracker.invalidateOnReset();
    expect(
      cpTracker.step(
        {
          x: startCp.x,
          z: startCp.z,
          vx: startCp.tx * 30,
          vz: startCp.tz * 30,
          sectorIndex: 0,
          lapFraction: 0.01,
        },
        true,
        false,
      ),
    ).toBe(false);
  });

  it("computes distinct minimap bounds and closed SVG route paths for each track", () => {
    const b1 = computeTrackBounds(TWILIGHT_LAKE_TRACK);
    const b2 = computeTrackBounds(TIDAL_COAST_TRACK);
    expect(b2.minX).toBeLessThan(b1.minX);

    const svg1 = buildTrackOutlineSvgPath(TWILIGHT_LAKE_TRACK);
    const svg2 = buildTrackOutlineSvgPath(TIDAL_COAST_TRACK);
    expect(svg1.pathD.startsWith("M")).toBe(true);
    expect(svg1.pathD.endsWith("Z")).toBe(true);
    expect(svg2.pathD).not.toBe(svg1.pathD);
  });

  it("lowers quality after slow windows and waits for sustained recovery", () => {
    const quality = new AdaptiveQuality(true);
    for (let i = 0; i < 36; i++) quality.sample(50);
    expect(quality.level).toBe(0);
    for (let i = 0; i < 300; i++) quality.sample(16);
    expect(quality.level).toBe(0);
    for (let i = 0; i < 300; i++) quality.sample(16);
    expect(quality.level).toBe(1);
  });
});
