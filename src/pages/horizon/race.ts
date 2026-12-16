import type { VehicleState } from "./physics";
import { type HorizonTrackData, TRACK_SECTORS, TWILIGHT_LAKE_TRACK } from "./world-data";

export const STEP_MS = 1000 / 60;

// 单调时钟计时，按固定步进模拟。后台和暂停的时长不补进下一帧。
export class RaceClock {
  elapsed = 0;
  countdown = 0;
  private remainder = 0;
  private previous = 0;
  reset(now: number, delay = 0) {
    this.elapsed = 0;
    this.countdown = delay;
    this.resume(now);
  }
  resume(now: number) {
    this.previous = now;
    this.remainder = 0;
  }
  tick(now: number) {
    const delta = Math.max(0, now - this.previous);
    this.previous = Math.max(now, this.previous);
    const wait = Math.min(this.countdown, delta);
    this.countdown -= wait;
    const active = delta - wait;
    this.elapsed += active;
    this.remainder += Math.min(active, 200);
    const steps = Math.floor((this.remainder + 1e-7) / STEP_MS);
    this.remainder = Math.max(0, this.remainder - steps * STEP_MS);
    return { steps, alpha: this.remainder / STEP_MS };
  }
}

export class SectorProgress {
  private next = 1;
  private totalSectors: number;
  constructor(totalSectors = TRACK_SECTORS.length) {
    this.totalSectors = Math.max(2, totalSectors);
  }
  setTotalSectors(totalSectors: number) {
    this.totalSectors = Math.max(2, totalSectors);
    this.reset();
  }
  reset() {
    this.next = 1;
  }
  advance(sector: number, crossed: boolean) {
    if (sector === this.next) this.next++;
    if (!crossed) return false;
    const complete = this.next === this.totalSectors;
    this.reset();
    return complete;
  }
}

/**
 * 动态检查点 + 赛段双重顺序进度校验器（绝不写死 12 个检查点或 8 个赛段）
 * - 必须按顺序正向通过当前赛道的全部检查点（1 .. N-1）与全部赛段（1 .. S-1），最后正向冲过终点线才计有效圈
 * - 倒车越过起点线、跳段抄近路、复位刷圈或中途传送均被严格拦截，绝不会误刷成绩
 */
export class CheckpointProgress {
  private track: HorizonTrackData;
  private nextCheckpoint = 1;
  private nextSector = 1;
  private invalidated = false;

  constructor(track: HorizonTrackData = TWILIGHT_LAKE_TRACK) {
    this.track = track;
  }

  setTrack(track: HorizonTrackData): void {
    this.track = track;
    this.reset();
  }

  reset(): void {
    this.nextCheckpoint = 1;
    this.nextSector = 1;
    this.invalidated = false;
  }

  /** 当玩家触发 R 键复位时调用：不允许借复位跨越未通过的检查点或刷冲线 */
  invalidateOnReset(): void {
    this.invalidated = true;
  }

  getNextCheckpointIndex(): number {
    return this.nextCheckpoint;
  }

  getTotalCheckpoints(): number {
    return this.track.checkpoints.length;
  }

  step(
    vehicle: Pick<VehicleState, "x" | "z" | "vx" | "vz" | "sectorIndex" | "lapFraction">,
    crossedStartForward: boolean,
    crossedStartBackward = false,
  ): boolean {
    if (crossedStartBackward) {
      // 倒车退回终点线后方：立即作废当前圈进度，必须完整跑完一圈才有效
      this.nextCheckpoint = 1;
      this.nextSector = 1;
      this.invalidated = true;
      return false;
    }

    if (vehicle.sectorIndex === this.nextSector) {
      this.nextSector += 1;
    }

    const cps = this.track.checkpoints;
    const targetCp = cps[this.nextCheckpoint];
    if (targetCp) {
      const dist = Math.hypot(vehicle.x - targetCp.x, vehicle.z - targetCp.z);
      const forwardDot = vehicle.vx * targetCp.tx + vehicle.vz * targetCp.tz;
      if (dist <= targetCp.radius && forwardDot > 1.0) {
        this.nextCheckpoint += 1;
      }
    }

    if (!crossedStartForward) {
      return false;
    }

    const allCheckpointsPassed = this.nextCheckpoint >= cps.length;
    const allSectorsPassed = this.nextSector >= this.track.sectors.length;
    const valid = !this.invalidated && allCheckpointsPassed && allSectorsPassed;

    // 无论本圈是否有效，正向越过起点线后即开启全新一圈的顺序计数
    this.reset();
    return valid;
  }
}

// 降档快、升档慢，以免临界帧率下画质来回跳动。
export class AdaptiveQuality {
  level: number;
  private ms = 0;
  private frames = 0;
  private headroom = 0;
  constructor(private mobile: boolean) {
    this.level = mobile ? 1 : 2;
  }
  sample(delta: number) {
    if (delta <= 0 || delta > 1000) return;
    this.ms += delta;
    this.frames++;
    if (this.ms < 1800) return;
    const fps = (this.frames * 1000) / this.ms;
    this.frames = 0;
    this.ms = 0;
    this.headroom = fps > (this.mobile ? 43 : 57) ? this.headroom + 1 : 0;
    if (fps < (this.mobile ? 28 : 47) && this.level > 0) this.level--;
    else if (this.headroom >= 5 && this.level < 2) {
      this.headroom = 0;
      this.level++;
    } else return;
    return this.level;
  }
}
