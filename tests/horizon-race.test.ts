import { getCarSpec } from "@/pages/horizon/cars";
import { createInitialVehicleState, stepVehiclePhysics } from "@/pages/horizon/physics";
import { AdaptiveQuality, RaceClock, SectorProgress } from "@/pages/horizon/race";
import {
  ROAD_SAMPLES,
  ROAD_TOTAL_LENGTH,
  getRoadSampleAt,
  queryClosestRoad,
  yawFromTangent,
} from "@/pages/horizon/world-data";
import { describe, expect, it } from "vitest";

describe("Horizon race control", () => {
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
  it("interpolates the grade and distance on every segment including the closing seam", () => {
    for (const a of ROAD_SAMPLES) {
      const b = getRoadSampleAt(a.index + 1);
      const q = queryClosestRoad((a.x + b.x) / 2, (a.z + b.z) / 2, a.index);
      expect(q.roadY).toBeCloseTo((a.y + b.y) / 2, 6);
      expect(q.sample.dist).toBeCloseTo((a.dist + (b.dist || ROAD_TOTAL_LENGTH)) / 2, 5);
      expect(q.distance).toBeCloseTo(0, 6);
    }
  });
  it("drives all eight sectors in order and crosses the finish line without hitting a rail", () => {
    const v = createInitialVehicleState();
    const spec = getCarSpec("apex_gtr");
    const lap = new SectorProgress();
    let completed = false;
    let collisions = 0;
    for (let i = 0; i < 60 * 140 && !completed; i++) {
      const aim = getRoadSampleAt(v.roadSampleIndex + 3);
      const steer =
        2.7 * Math.sin(yawFromTangent(aim.x - v.x, aim.z - v.z) - v.yaw) - v.angularVel * 0.24;
      const events = stepVehiclePhysics(
        v,
        { throttle: v.speed < 30 ? 1 : 0, brake: 0, steer, handbrake: false, nitro: false },
        spec,
        1 / 60,
        true,
      );
      if (events.wallHit) collisions++;
      completed = lap.advance(v.sectorIndex, events.crossedStartLine);
    }
    expect(completed).toBe(true);
    expect(collisions).toBe(0);
  });
  it("rejects skipped sectors and resets on a new run", () => {
    const lap = new SectorProgress();
    for (const i of [1, 3, 4, 5, 6, 7]) lap.advance(i, false);
    expect(lap.advance(0, true)).toBe(false);
    for (let i = 1; i <= 7; i++) lap.advance(i, false);
    expect(lap.advance(0, true)).toBe(true);
    expect(lap.advance(0, true)).toBe(false);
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
