/**
 * 暮光湖环线 — 零外部音频文件的 Web Audio 合成引擎
 * - 实时追踪 RPM 与挡位的双振荡器跑车引擎声
 * - 漂移轮胎啸叫（带通滤波白噪）与氮气推进气流
 * - 测速门 / 检查点 / 打卡点 / 破纪录清脆合成提示音
 */

export class HorizonAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineOsc1: OscillatorNode | null = null;
  private engineOsc2: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private screechGain: GainNode | null = null;
  private nitroGain: GainNode | null = null;
  private gear = 1;
  private echo: GainNode | null = null;
  private muted = false;
  private started = false;

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.32, this.ctx.currentTime, 0.04);
    }
  }

  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  public unlock(): void {
    if (this.started) {
      if (this.ctx && this.ctx.state === "suspended") {
        void this.ctx.resume().catch(() => undefined);
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.32;
      master.connect(ctx.destination);
      this.masterGain = master;

      // 跑车双振荡器引擎声
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 320;
      filter.Q.value = 2.4;

      const engGain = ctx.createGain();
      engGain.gain.value = 0;

      const osc1 = ctx.createOscillator();
      osc1.type = "sawtooth";
      osc1.frequency.value = 55;

      const osc2 = ctx.createOscillator();
      osc2.type = "triangle";
      osc2.frequency.value = 110;

      osc1.connect(filter);
      osc2.connect(filter);
      filter.connect(engGain);
      engGain.connect(master);
      const delay = ctx.createDelay(0.5);
      delay.delayTime.value = 0.095;
      this.echo = ctx.createGain();
      this.echo.gain.value = 0;
      engGain.connect(delay).connect(this.echo).connect(master);

      osc1.start();
      osc2.start();

      this.engineOsc1 = osc1;
      this.engineOsc2 = osc2;
      this.engineFilter = filter;
      this.engineGain = engGain;

      // 漂移轮胎摩擦与氮气喷射共享白噪 buffer
      const bufferSize = ctx.sampleRate * 2;
      const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = Math.random() * 2 - 1;
      }

      const screechSrc = ctx.createBufferSource();
      screechSrc.buffer = noiseBuffer;
      screechSrc.loop = true;
      const screechFilter = ctx.createBiquadFilter();
      screechFilter.type = "bandpass";
      screechFilter.frequency.value = 1450;
      screechFilter.Q.value = 4.2;
      const screechGain = ctx.createGain();
      screechGain.gain.value = 0;
      screechSrc.connect(screechFilter);
      screechFilter.connect(screechGain);
      screechGain.connect(master);
      screechSrc.start();
      this.screechGain = screechGain;

      const nitroSrc = ctx.createBufferSource();
      nitroSrc.buffer = noiseBuffer;
      nitroSrc.loop = true;
      const nitroFilter = ctx.createBiquadFilter();
      nitroFilter.type = "bandpass";
      nitroFilter.frequency.value = 520;
      nitroFilter.Q.value = 1.1;
      const nitroGain = ctx.createGain();
      nitroGain.gain.value = 0;
      nitroSrc.connect(nitroFilter);
      nitroFilter.connect(nitroGain);
      nitroGain.connect(master);
      nitroSrc.start();
      this.nitroGain = nitroGain;

      this.started = true;
    } catch {
      // 静默容错，无音频环境不影响游戏
    }
  }

  public silence() {
    for (const node of [this.engineGain, this.screechGain, this.nitroGain, this.echo]) {
      if (node && this.ctx) node.gain.setTargetAtTime(0, this.ctx.currentTime, 0.025);
    }
  }
  public update(
    rpm: number,
    speedKmh: number,
    drifting: boolean,
    nitroActive: boolean,
    gear: number,
    tunnel: boolean,
    enginePitchScale = 1.0,
  ): void {
    if (!this.started || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;

    this.echo?.gain.setTargetAtTime(tunnel ? 0.48 : 0, now, 0.13);
    if (gear !== this.gear) {
      this.engineGain?.gain.setValueAtTime(0.018, now);
      this.gear = gear;
    }
    const clampedRpm = Math.max(0.15, Math.min(1.05, rpm));
    const baseFreq = (46 + clampedRpm * 138 + Math.min(40, speedKmh * 0.12)) * enginePitchScale;
    this.engineOsc1?.frequency.setTargetAtTime(baseFreq, now, 0.05);
    this.engineOsc2?.frequency.setTargetAtTime(baseFreq * 1.995, now, 0.05);
    this.engineFilter?.frequency.setTargetAtTime(260 + clampedRpm * 1150, now, 0.06);
    this.engineGain?.gain.setTargetAtTime(0.065 + clampedRpm * 0.09, now, 0.06);

    const screechTarget = drifting ? Math.min(0.11, 0.04 + speedKmh * 0.0003) : 0;
    this.screechGain?.gain.setTargetAtTime(screechTarget, now, 0.06);

    const nitroTarget = nitroActive ? 0.14 : Math.min(0.07, speedKmh ** 2 * 0.0000007);
    this.nitroGain?.gain.setTargetAtTime(nitroTarget, now, 0.05);
  }

  public playChime(kind: "checkpoint" | "speed_trap" | "discovery" | "record" | "bank"): void {
    if (!this.started || !this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;

    const notes: Record<typeof kind, number[]> = {
      checkpoint: [587.33, 880],
      speed_trap: [659.25, 987.77, 1318.5],
      discovery: [523.25, 659.25, 783.99, 1046.5],
      record: [587.33, 739.99, 880, 1174.66],
      bank: [440, 659.25],
    };

    const seq = notes[kind];
    for (let i = 0; i < seq.length; i++) {
      const freq = seq[i];
      if (freq === undefined) continue;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, now + i * 0.065);
      gain.gain.setValueAtTime(0.0001, now + i * 0.065);
      gain.gain.exponentialRampToValueAtTime(0.16, now + i * 0.065 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.065 + 0.24);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now + i * 0.065);
      osc.stop(now + i * 0.065 + 0.26);
    }
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close().catch(() => undefined);
      this.ctx = null;
      this.started = false;
    }
  }
}
