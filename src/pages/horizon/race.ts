import { TRACK_SECTORS } from "./world-data";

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
  reset() {
    this.next = 1;
  }
  advance(sector: number, crossed: boolean) {
    if (sector === this.next) this.next++;
    if (!crossed) return false;
    const complete = this.next === TRACK_SECTORS.length;
    this.reset();
    return complete;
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
