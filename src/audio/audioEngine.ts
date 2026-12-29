import {
  STEM_ORDER,
  type MasterEffectsState,
  type ReverbPresetId,
  type SeparatedTrack,
  type StemControlState,
  type StemId,
} from '../types/audio';
import { buildReverbImpulse } from './reverbIR';

interface StemChain {
  inputGain: GainNode;
  eqLow: BiquadFilterNode;
  eqMid: BiquadFilterNode;
  eqHigh: BiquadFilterNode;
  panner: StereoPannerNode;
  faderGain: GainNode;
  reverbSend: GainNode;
  analyser: AnalyserNode;
  meterData: Float32Array<ArrayBuffer>;
}

export class StemAudioEngine {
  private ctx: AudioContext | null = null;
  private chains: Record<StemId, StemChain> | null = null;
  private sources: Partial<Record<StemId, AudioBufferSourceNode>> = {};

  private dryBus: GainNode | null = null;
  private reverbInput: GainNode | null = null;
  private reverbDamping: BiquadFilterNode | null = null;
  private convolver: ConvolverNode | null = null;
  private reverbWet: GainNode | null = null;

  private masterEqLow: BiquadFilterNode | null = null;
  private masterEqMid: BiquadFilterNode | null = null;
  private masterEqHigh: BiquadFilterNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private masterAnalyser: AnalyserNode | null = null;
  private masterFreqData: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(256));
  private masterTimeData: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(256 * 4));

  private track: SeparatedTrack | null = null;
  private isPlaying = false;
  private startCtxTime = 0;
  private offsetSeconds = 0;
  private playbackRate = 1;

  private lastReverbPreset: ReverbPresetId | null = null;
  private lastReverbDecay = -1;

  public ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.setupGraph(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private setupGraph(ctx: AudioContext): void {
    this.dryBus = ctx.createGain();
    this.reverbInput = ctx.createGain();
    this.reverbDamping = ctx.createBiquadFilter();
    this.reverbDamping.type = 'lowpass';
    this.reverbDamping.frequency.value = 6800;

    this.convolver = ctx.createConvolver();
    this.reverbWet = ctx.createGain();
    this.reverbWet.gain.value = 0.22;

    this.masterEqLow = ctx.createBiquadFilter();
    this.masterEqLow.type = 'lowshelf';
    this.masterEqLow.frequency.value = 120;

    this.masterEqMid = ctx.createBiquadFilter();
    this.masterEqMid.type = 'peaking';
    this.masterEqMid.frequency.value = 1200;
    this.masterEqMid.Q.value = 1.05;

    this.masterEqHigh = ctx.createBiquadFilter();
    this.masterEqHigh.type = 'highshelf';
    this.masterEqHigh.frequency.value = 7500;

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -3;
    this.compressor.knee.value = 12;
    this.compressor.ratio.value = 3.5;
    this.compressor.attack.value = 0.005;
    this.compressor.release.value = 0.14;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 0.92;

    this.masterAnalyser = ctx.createAnalyser();
    this.masterAnalyser.fftSize = 512;
    this.masterAnalyser.smoothingTimeConstant = 0.82;
    this.masterFreqData = new Uint8Array(
      new ArrayBuffer(this.masterAnalyser.frequencyBinCount)
    );
    this.masterTimeData = new Float32Array(
      new ArrayBuffer(this.masterAnalyser.fftSize * 4)
    );

    // Master routing
    this.dryBus.connect(this.masterEqLow);
    this.reverbInput.connect(this.reverbDamping);
    this.reverbDamping.connect(this.convolver);
    this.convolver.connect(this.reverbWet);
    this.reverbWet.connect(this.masterEqLow);

    this.masterEqLow.connect(this.masterEqMid);
    this.masterEqMid.connect(this.masterEqHigh);
    this.masterEqHigh.connect(this.compressor);
    this.compressor.connect(this.masterGain);
    this.masterGain.connect(this.masterAnalyser);
    this.masterAnalyser.connect(ctx.destination);

    // Build initial IR
    this.convolver.buffer = buildReverbImpulse(ctx, 'studio', 1.8);
    this.lastReverbPreset = 'studio';
    this.lastReverbDecay = 1.8;

    // Per-stem channel strips
    const chains = {} as Record<StemId, StemChain>;
    for (const id of STEM_ORDER) {
      const inputGain = ctx.createGain();

      const eqLow = ctx.createBiquadFilter();
      eqLow.type = 'lowshelf';
      eqLow.frequency.value = 120;

      const eqMid = ctx.createBiquadFilter();
      eqMid.type = 'peaking';
      eqMid.frequency.value = 1200;
      eqMid.Q.value = 1.1;

      const eqHigh = ctx.createBiquadFilter();
      eqHigh.type = 'highshelf';
      eqHigh.frequency.value = 7500;

      const panner = ctx.createStereoPanner();
      const faderGain = ctx.createGain();
      const reverbSend = ctx.createGain();

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.78;
      const meterData = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));

      inputGain.connect(eqLow);
      eqLow.connect(eqMid);
      eqMid.connect(eqHigh);
      eqHigh.connect(panner);
      panner.connect(faderGain);

      faderGain.connect(this.dryBus);
      faderGain.connect(reverbSend);
      reverbSend.connect(this.reverbInput);
      faderGain.connect(analyser);

      chains[id] = {
        inputGain,
        eqLow,
        eqMid,
        eqHigh,
        panner,
        faderGain,
        reverbSend,
        analyser,
        meterData,
      };
    }

    this.chains = chains;
  }

  public loadTrack(track: SeparatedTrack): void {
    this.stopSources();
    this.track = track;
    this.isPlaying = false;
    this.offsetSeconds = 0;
  }

  public applyStemControls(controls: Record<StemId, StemControlState>): void {
    if (!this.ctx || !this.chains) return;
    const now = this.ctx.currentTime;
    const anySolo = STEM_ORDER.some((id) => controls[id].solo);

    for (const id of STEM_ORDER) {
      const ctrl = controls[id];
      const chain = this.chains[id];
      const isAudible = anySolo ? ctrl.solo && !ctrl.muted : !ctrl.muted;
      const targetVol = isAudible ? ctrl.volume : 0;

      chain.faderGain.gain.setTargetAtTime(targetVol, now, 0.015);
      chain.panner.pan.setTargetAtTime(ctrl.pan, now, 0.015);
      chain.reverbSend.gain.setTargetAtTime(ctrl.reverbSend, now, 0.02);

      chain.eqLow.gain.setTargetAtTime(ctrl.eq.low, now, 0.02);
      chain.eqMid.gain.setTargetAtTime(ctrl.eq.mid, now, 0.02);
      chain.eqHigh.gain.setTargetAtTime(ctrl.eq.high, now, 0.02);
    }
  }

  public applyMasterFx(master: MasterEffectsState): void {
    if (!this.ctx || !this.masterGain || !this.masterEqLow || !this.masterEqMid || !this.masterEqHigh) {
      return;
    }
    const now = this.ctx.currentTime;

    this.masterGain.gain.setTargetAtTime(master.volume, now, 0.015);
    this.masterEqLow.gain.setTargetAtTime(master.eq.low, now, 0.02);
    this.masterEqMid.gain.setTargetAtTime(master.eq.mid, now, 0.02);
    this.masterEqHigh.gain.setTargetAtTime(master.eq.high, now, 0.02);

    if (this.reverbWet && this.reverbDamping && this.convolver) {
      const wetVal = master.reverb.enabled ? master.reverb.wet : 0;
      this.reverbWet.gain.setTargetAtTime(wetVal, now, 0.025);
      this.reverbDamping.frequency.setTargetAtTime(master.reverb.damping, now, 0.03);

      const decayDiff = Math.abs(master.reverb.decay - this.lastReverbDecay);
      if (master.reverb.preset !== this.lastReverbPreset || decayDiff > 0.08) {
        this.convolver.buffer = buildReverbImpulse(
          this.ctx,
          master.reverb.preset,
          master.reverb.decay
        );
        this.lastReverbPreset = master.reverb.preset;
        this.lastReverbDecay = master.reverb.decay;
      }
    }

    if (Math.abs(master.playbackRate - this.playbackRate) > 0.001) {
      if (this.isPlaying) {
        this.offsetSeconds = this.getCurrentTime();
        this.startCtxTime = now;
        for (const id of STEM_ORDER) {
          const src = this.sources[id];
          if (src) {
            src.playbackRate.setTargetAtTime(master.playbackRate, now, 0.01);
          }
        }
      }
      this.playbackRate = master.playbackRate;
    }
  }

  public play(fromSeconds?: number): void {
    if (!this.track) return;
    const ctx = this.ensureContext();
    if (!this.chains) return;

    if (typeof fromSeconds === 'number') {
      this.offsetSeconds = Math.max(0, Math.min(this.track.duration - 0.02, fromSeconds));
    }
    if (this.offsetSeconds >= this.track.duration - 0.05) {
      this.offsetSeconds = 0;
    }

    this.stopSources();

    const startAt = ctx.currentTime + 0.015;
    this.startCtxTime = startAt;
    this.isPlaying = true;

    for (const id of STEM_ORDER) {
      const src = ctx.createBufferSource();
      src.buffer = this.track.stems[id];
      src.playbackRate.value = this.playbackRate;
      src.connect(this.chains[id].inputGain);
      src.start(startAt, this.offsetSeconds);
      this.sources[id] = src;
    }
  }

  public pause(): void {
    if (!this.isPlaying) return;
    this.offsetSeconds = this.getCurrentTime();
    this.stopSources();
    this.isPlaying = false;
  }

  public seek(seconds: number): void {
    if (!this.track) return;
    const clamped = Math.max(0, Math.min(this.track.duration, seconds));
    if (this.isPlaying) {
      this.play(clamped);
    } else {
      this.offsetSeconds = clamped;
    }
  }

  public getCurrentTime(): number {
    if (!this.track) return 0;
    if (!this.isPlaying || !this.ctx) return this.offsetSeconds;
    const elapsed = Math.max(0, this.ctx.currentTime - this.startCtxTime) * this.playbackRate;
    return Math.min(this.track.duration, this.offsetSeconds + elapsed);
  }

  public getIsPlaying(): boolean {
    return this.isPlaying;
  }

  public getStemLevels(): Record<StemId, number> {
    const out: Record<StemId, number> = { vocals: 0, drums: 0, bass: 0, other: 0 };
    if (!this.chains || !this.isPlaying) return out;

    for (const id of STEM_ORDER) {
      const { analyser, meterData } = this.chains[id];
      analyser.getFloatTimeDomainData(meterData);
      let sum = 0;
      for (let i = 0; i < meterData.length; i++) {
        sum += meterData[i] * meterData[i];
      }
      const rms = Math.sqrt(sum / meterData.length);
      out[id] = Math.min(1, rms * 2.9);
    }
    return out;
  }

  public getMasterSpectrum(): Uint8Array {
    if (!this.masterAnalyser || !this.isPlaying) {
      this.masterFreqData.fill(0);
      return this.masterFreqData;
    }
    this.masterAnalyser.getByteFrequencyData(this.masterFreqData);
    return this.masterFreqData;
  }

  public getMasterLevel(): number {
    if (!this.masterAnalyser || !this.isPlaying) return 0;
    this.masterAnalyser.getFloatTimeDomainData(this.masterTimeData);
    let sum = 0;
    for (let i = 0; i < this.masterTimeData.length; i++) {
      sum += this.masterTimeData[i] * this.masterTimeData[i];
    }
    return Math.min(1, Math.sqrt(sum / this.masterTimeData.length) * 2.6);
  }

  /**
   * Computes exact combined dB response curve across logarithmic frequencies
   * using native Web Audio BiquadFilterNode.getFrequencyResponse().
   */
  public computeEqResponseDb(
    target: 'master' | StemId,
    frequencies: Float32Array<ArrayBuffer>
  ): Float32Array {
    const outDb = new Float32Array(frequencies.length);
    if (!this.ctx) return outDb;

    let f1: BiquadFilterNode | null = null;
    let f2: BiquadFilterNode | null = null;
    let f3: BiquadFilterNode | null = null;

    if (target === 'master') {
      f1 = this.masterEqLow;
      f2 = this.masterEqMid;
      f3 = this.masterEqHigh;
    } else if (this.chains) {
      f1 = this.chains[target].eqLow;
      f2 = this.chains[target].eqMid;
      f3 = this.chains[target].eqHigh;
    }

    if (!f1 || !f2 || !f3) return outDb;

    const m1 = new Float32Array(new ArrayBuffer(frequencies.length * 4));
    const m2 = new Float32Array(new ArrayBuffer(frequencies.length * 4));
    const m3 = new Float32Array(new ArrayBuffer(frequencies.length * 4));
    const ph = new Float32Array(new ArrayBuffer(frequencies.length * 4));

    f1.getFrequencyResponse(frequencies, m1, ph);
    f2.getFrequencyResponse(frequencies, m2, ph);
    f3.getFrequencyResponse(frequencies, m3, ph);

    for (let i = 0; i < frequencies.length; i++) {
      const mag = Math.max(1e-5, m1[i] * m2[i] * m3[i]);
      outDb[i] = 20 * Math.log10(mag);
    }
    return outDb;
  }

  private stopSources(): void {
    for (const id of STEM_ORDER) {
      const src = this.sources[id];
      if (src) {
        try {
          src.stop();
          src.disconnect();
        } catch {
          // Already stopped
        }
        delete this.sources[id];
      }
    }
  }

  public dispose(): void {
    this.stopSources();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
