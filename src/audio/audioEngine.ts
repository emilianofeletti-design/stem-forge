import {
  ALL_STEM_IDS,
  createZeroStemLevels,
  type ClickSettings,
  type CompressorSettings,
  type EQBand,
  type EQFilterType,
  type MasterEffectsState,
  type ParametricEQ,
  type ReverbPresetId,
  type SeparatedTrack,
  type StemControlState,
  type StemId,
} from '../types/audio';
import {
  getPitchWorkletBlobUrl,
  semitonesAndCentsToRatio,
} from './pitchWorklet';
import { buildReverbImpulse } from './reverbIR';

const NUM_EQ_BANDS = 6;

interface StemChain {
  inputGain: GainNode;
  eqNodes: BiquadFilterNode[];
  compressor: DynamicsCompressorNode;
  compMakeup: GainNode;
  panner: StereoPannerNode;
  faderGain: GainNode;
  reverbSend: GainNode;
  analyser: AnalyserNode;
  meterData: Float32Array<ArrayBuffer>;
  freqData: Uint8Array<ArrayBuffer>;
}

/**
 * Applies CompressorSettings to a DynamicsCompressorNode + makeup GainNode.
 * When disabled, smoothly resets to neutral 1:1 / 0 dB bypass without audio glitches.
 */
export function applyCompressorToNodes(
  compNode: DynamicsCompressorNode,
  makeupNode: GainNode,
  settings: CompressorSettings,
  now?: number
): void {
  const threshold = settings.enabled
    ? Math.max(-50, Math.min(0, settings.threshold))
    : 0;
  const ratio = settings.enabled
    ? Math.max(1, Math.min(20, settings.ratio))
    : 1;
  const knee = settings.enabled
    ? Math.max(0, Math.min(40, settings.knee))
    : 0;
  const attack = settings.enabled
    ? Math.max(0.001, Math.min(0.2, settings.attack))
    : 0.003;
  const release = settings.enabled
    ? Math.max(0.02, Math.min(1.0, settings.release))
    : 0.05;
  const makeupLinear = settings.enabled
    ? Math.pow(10, Math.max(-6, Math.min(18, settings.makeupGainDb)) / 20)
    : 1;

  if (typeof now === 'number') {
    compNode.threshold.setTargetAtTime(threshold, now, 0.015);
    compNode.ratio.setTargetAtTime(ratio, now, 0.015);
    compNode.knee.setTargetAtTime(knee, now, 0.015);
    compNode.attack.setTargetAtTime(attack, now, 0.015);
    compNode.release.setTargetAtTime(release, now, 0.015);
    makeupNode.gain.setTargetAtTime(makeupLinear, now, 0.015);
  } else {
    compNode.threshold.value = threshold;
    compNode.ratio.value = ratio;
    compNode.knee.value = knee;
    compNode.attack.value = attack;
    compNode.release.value = release;
    makeupNode.gain.value = makeupLinear;
  }
}

/**
 * Applies a ParametricEQ band configuration to a live BiquadFilterNode.
 * When disabled (or EQ bypassed), converts the node cleanly to a neutral 0 dB peaking filter.
 */
export function applyBandToNode(
  node: BiquadFilterNode,
  band: EQBand,
  eqEnabled: boolean,
  now?: number
): void {
  const safeFreq = Math.max(20, Math.min(20000, band.frequency));
  const safeQ = Math.max(0.2, Math.min(12, band.q));
  const safeGain = Math.max(-18, Math.min(18, band.gain));

  if (!eqEnabled || !band.enabled) {
    if (node.type !== 'peaking') node.type = 'peaking';
    if (typeof now === 'number') {
      node.gain.setTargetAtTime(0, now, 0.015);
      node.frequency.setTargetAtTime(safeFreq, now, 0.015);
      node.Q.setTargetAtTime(1, now, 0.015);
    } else {
      node.gain.value = 0;
      node.frequency.value = safeFreq;
      node.Q.value = 1;
    }
    return;
  }

  if (node.type !== band.type) {
    node.type = band.type;
  }

  if (typeof now === 'number') {
    node.frequency.setTargetAtTime(safeFreq, now, 0.015);
    node.Q.setTargetAtTime(safeQ, now, 0.015);
    node.gain.setTargetAtTime(safeGain, now, 0.015);
  } else {
    node.frequency.value = safeFreq;
    node.Q.value = safeQ;
    node.gain.value = safeGain;
  }
}

/**
 * Maps an EQ band's filter type to the matching audition filter when soloing that frequency band:
 * - Peaking / Bandpass / Notch -> Bandpass at band frequency & Q
 * - Low Shelf / High-Pass (audible rumble being removed) -> Lowpass at cutoff
 * - High Shelf / Low-Pass (audible highs being removed) -> Highpass at cutoff
 */
export function getSoloAuditionFilterType(type: EQFilterType): BiquadFilterType {
  if (type === 'lowshelf' || type === 'highpass') return 'lowpass';
  if (type === 'highshelf' || type === 'lowpass') return 'highpass';
  return 'bandpass';
}

function applySoloAuditionToChain(
  nodes: BiquadFilterNode[],
  band: EQBand,
  now?: number
): void {
  const safeFreq = Math.max(20, Math.min(20000, band.frequency));
  const auditionType = getSoloAuditionFilterType(band.type);
  const safeQ =
    auditionType === 'bandpass'
      ? Math.max(0.7, Math.min(12, band.q))
      : 0.71;

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (i < 2) {
      // Cascaded 2-stage (24 dB/oct) audition filter for sharp frequency isolation
      if (node.type !== auditionType) node.type = auditionType;
      if (typeof now === 'number') {
        node.frequency.setTargetAtTime(safeFreq, now, 0.012);
        node.Q.setTargetAtTime(safeQ, now, 0.012);
        node.gain.setTargetAtTime(0, now, 0.012);
      } else {
        node.frequency.value = safeFreq;
        node.Q.value = safeQ;
        node.gain.value = 0;
      }
    } else {
      // Bypass remaining stages cleanly
      if (node.type !== 'peaking') node.type = 'peaking';
      if (typeof now === 'number') {
        node.gain.setTargetAtTime(0, now, 0.012);
      } else {
        node.gain.value = 0;
      }
    }
  }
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

  private masterEqNodes: BiquadFilterNode[] = [];
  private masterCompressor: DynamicsCompressorNode | null = null;
  private masterCompMakeup: GainNode | null = null;
  private pitchWorkletNode: AudioWorkletNode | null = null;
  private pitchWorkletReady = false;
  private pitchWorkletLoading = false;
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private masterAnalyser: AnalyserNode | null = null;
  private masterFreqData: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(512));
  private masterTimeData: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(1024 * 4));

  // Dedicated dry Click Track bus (bypasses master EQ, Reverb, and Pitch Worklet so click stays crisp)
  private clickPanner: StereoPannerNode | null = null;
  private clickGain: GainNode | null = null;
  private clickAnalyser: AnalyserNode | null = null;
  private clickMeterData: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(512 * 4));
  private clickSource: AudioBufferSourceNode | null = null;
  private clickBuffer: AudioBuffer | null = null;
  private clickEnabled = false;
  private clickVolume = 0.85;
  private clickPan = 0;

  private track: SeparatedTrack | null = null;
  private isPlaying = false;
  private startCtxTime = 0;
  private offsetSeconds = 0;
  private playbackRate = 1;
  private pitchSemitones = 0;
  private pitchCents = 0;
  private pitchPreserveTempo = true;

  private lastReverbPreset: ReverbPresetId | null = null;
  private lastReverbDecay = -1;

  private eqSolo: { target: 'master' | StemId; band: EQBand } | null = null;
  private lastStemControls: Record<StemId, StemControlState> | null = null;
  private lastMasterFx: MasterEffectsState | null = null;

  public ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.setupGraph(this.ctx);
      void this.initPitchWorklet(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private async initPitchWorklet(ctx: AudioContext): Promise<void> {
    if (this.pitchWorkletLoading || this.pitchWorkletReady || !ctx.audioWorklet) return;
    this.pitchWorkletLoading = true;
    try {
      await ctx.audioWorklet.addModule(getPitchWorkletBlobUrl());
      if (this.ctx !== ctx || !this.compressor || !this.masterCompMakeup) return;

      const node = new AudioWorkletNode(ctx, 'stemforge-pitch-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });

      this.masterCompMakeup.disconnect(this.compressor);
      this.masterCompMakeup.connect(node);
      node.connect(this.compressor);

      this.pitchWorkletNode = node;
      this.pitchWorkletReady = true;
      this.syncPitchParameters(ctx.currentTime);
    } catch {
      // Fallback gracefully to varispeed detune if AudioWorklet is unsupported
      this.pitchWorkletReady = false;
    } finally {
      this.pitchWorkletLoading = false;
    }
  }

  private createEqChain(ctx: AudioContext): BiquadFilterNode[] {
    const nodes: BiquadFilterNode[] = [];
    for (let i = 0; i < NUM_EQ_BANDS; i++) {
      const f = ctx.createBiquadFilter();
      f.type = 'peaking';
      f.frequency.value = 1000;
      f.gain.value = 0;
      f.Q.value = 1;
      nodes.push(f);
    }
    for (let i = 0; i < nodes.length - 1; i++) {
      nodes[i].connect(nodes[i + 1]);
    }
    return nodes;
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

    this.masterEqNodes = this.createEqChain(ctx);

    this.masterCompressor = ctx.createDynamicsCompressor();
    this.masterCompressor.threshold.value = 0;
    this.masterCompressor.knee.value = 0;
    this.masterCompressor.ratio.value = 1;
    this.masterCompressor.attack.value = 0.003;
    this.masterCompressor.release.value = 0.05;

    this.masterCompMakeup = ctx.createGain();
    this.masterCompMakeup.gain.value = 1;

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -3;
    this.compressor.knee.value = 12;
    this.compressor.ratio.value = 3.5;
    this.compressor.attack.value = 0.005;
    this.compressor.release.value = 0.14;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 0.92;

    this.masterAnalyser = ctx.createAnalyser();
    this.masterAnalyser.fftSize = 1024;
    this.masterAnalyser.smoothingTimeConstant = 0.82;
    this.masterFreqData = new Uint8Array(
      new ArrayBuffer(this.masterAnalyser.frequencyBinCount)
    );
    this.masterTimeData = new Float32Array(
      new ArrayBuffer(this.masterAnalyser.fftSize * 4)
    );

    // Master routing (pitchWorkletNode inserts seamlessly between masterCompMakeup and safety limiter)
    this.dryBus.connect(this.masterEqNodes[0]);
    this.reverbInput.connect(this.reverbDamping);
    this.reverbDamping.connect(this.convolver);
    this.convolver.connect(this.reverbWet);
    this.reverbWet.connect(this.masterEqNodes[0]);

    this.masterEqNodes[this.masterEqNodes.length - 1].connect(this.masterCompressor);
    this.masterCompressor.connect(this.masterCompMakeup);
    this.masterCompMakeup.connect(this.compressor);
    this.compressor.connect(this.masterGain);
    this.masterGain.connect(this.masterAnalyser);
    this.masterAnalyser.connect(ctx.destination);

    // Click Track bus connects directly to safety limiter (stays dry, un-compressed, & un-pitched)
    this.clickPanner = ctx.createStereoPanner();
    this.clickGain = ctx.createGain();
    this.clickGain.gain.value = 0;
    this.clickAnalyser = ctx.createAnalyser();
    this.clickAnalyser.fftSize = 512;
    this.clickAnalyser.smoothingTimeConstant = 0.72;
    this.clickMeterData = new Float32Array(
      new ArrayBuffer(this.clickAnalyser.fftSize * 4)
    );
    this.clickPanner.connect(this.clickGain);
    this.clickGain.connect(this.compressor);
    this.clickGain.connect(this.clickAnalyser);

    // Build initial IR
    this.convolver.buffer = buildReverbImpulse(ctx, 'studio', 1.8);
    this.lastReverbPreset = 'studio';
    this.lastReverbDecay = 1.8;

    // Per-stem channel strips (allocated once for all 4/6/8/10-stem modes)
    const chains = {} as Record<StemId, StemChain>;
    for (const id of ALL_STEM_IDS) {
      const inputGain = ctx.createGain();
      const eqNodes = this.createEqChain(ctx);
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = 0;
      compressor.knee.value = 0;
      compressor.ratio.value = 1;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.05;
      const compMakeup = ctx.createGain();
      compMakeup.gain.value = 1;
      const panner = ctx.createStereoPanner();
      const faderGain = ctx.createGain();
      const reverbSend = ctx.createGain();

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.8;
      const meterData = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      const freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

      inputGain.connect(eqNodes[0]);
      eqNodes[eqNodes.length - 1].connect(compressor);
      compressor.connect(compMakeup);
      compMakeup.connect(panner);
      panner.connect(faderGain);

      faderGain.connect(this.dryBus);
      faderGain.connect(reverbSend);
      reverbSend.connect(this.reverbInput);
      faderGain.connect(analyser);

      chains[id] = {
        inputGain,
        eqNodes,
        compressor,
        compMakeup,
        panner,
        faderGain,
        reverbSend,
        analyser,
        meterData,
        freqData,
      };
    }

    this.chains = chains;
  }

  private getEffectivePlaybackSpeed(): number {
    const useVarispeed = !this.pitchPreserveTempo || !this.pitchWorkletReady;
    if (useVarispeed) {
      return (
        this.playbackRate *
        semitonesAndCentsToRatio(this.pitchSemitones, this.pitchCents)
      );
    }
    return this.playbackRate;
  }

  private syncPitchParameters(now: number): void {
    const totalCents = this.pitchSemitones * 100 + this.pitchCents;
    const ratio = semitonesAndCentsToRatio(this.pitchSemitones, this.pitchCents);
    const useWorklet = this.pitchPreserveTempo && this.pitchWorkletReady && this.pitchWorkletNode;

    if (useWorklet && this.pitchWorkletNode) {
      const param = this.pitchWorkletNode.parameters.get('pitchRatio');
      if (param) {
        param.setValueAtTime(ratio, now);
      }
      for (const id of ALL_STEM_IDS) {
        const src = this.sources[id];
        if (src) {
          src.detune.setTargetAtTime(0, now, 0.015);
        }
      }
    } else {
      if (this.pitchWorkletNode) {
        const param = this.pitchWorkletNode.parameters.get('pitchRatio');
        if (param) param.setValueAtTime(1.0, now);
      }
      for (const id of ALL_STEM_IDS) {
        const src = this.sources[id];
        if (src) {
          src.detune.setTargetAtTime(totalCents, now, 0.015);
        }
      }
    }

    // Keep click synced to effective playback speed without shifting click pitch
    if (this.clickSource) {
      this.clickSource.playbackRate.setTargetAtTime(
        this.getEffectivePlaybackSpeed(),
        now,
        0.01
      );
    }
  }

  public loadTrack(track: SeparatedTrack): void {
    this.stopSources();
    this.track = track;
    this.clickBuffer = track.clickBuffer;
    this.isPlaying = false;
    this.offsetSeconds = 0;
  }

  public updateClickBuffer(buffer: AudioBuffer | null): void {
    this.clickBuffer = buffer;
    if (!buffer) {
      this.stopClickSource();
      return;
    }
    if (this.isPlaying && this.ctx && this.clickPanner) {
      this.stopClickSource();
      const pos = this.getCurrentTime();
      if (pos < buffer.duration - 0.02) {
        const src = this.ctx.createBufferSource();
        src.buffer = buffer;
        src.playbackRate.value = this.getEffectivePlaybackSpeed();
        src.connect(this.clickPanner);
        src.start(this.ctx.currentTime + 0.01, pos);
        this.clickSource = src;
      }
    }
  }

  public applyClickSettings(settings: ClickSettings): void {
    this.clickEnabled = settings.enabled;
    this.clickVolume = settings.volume;
    this.clickPan = settings.pan;
    if (!this.ctx || !this.clickGain || !this.clickPanner) return;
    const now = this.ctx.currentTime;
    const targetGain = settings.enabled ? settings.volume : 0;
    this.clickGain.gain.setTargetAtTime(targetGain, now, 0.012);
    this.clickPanner.pan.setTargetAtTime(settings.pan, now, 0.015);
  }

  private applyParametricEq(nodes: BiquadFilterNode[], eq: ParametricEQ, now: number): void {
    for (let i = 0; i < nodes.length; i++) {
      const band = eq.bands[i];
      if (band) {
        applyBandToNode(nodes[i], band, eq.enabled, now);
      }
    }
  }

  public setEqBandSolo(
    solo: { target: 'master' | StemId; band: EQBand } | null
  ): void {
    this.eqSolo = solo;
    if (!this.ctx) return;
    if (this.lastStemControls) {
      this.applyStemControls(this.lastStemControls);
    }
    if (this.lastMasterFx) {
      this.applyMasterFx(this.lastMasterFx);
    }
  }

  public applyStemControls(controls: Record<StemId, StemControlState>): void {
    this.lastStemControls = controls;
    if (!this.ctx || !this.chains) return;
    const now = this.ctx.currentTime;
    const activeIds = this.track?.activeStems ?? ALL_STEM_IDS;
    const anySolo = activeIds.some((id) => controls[id].solo);
    const soloStemTarget =
      this.eqSolo && this.eqSolo.target !== 'master' ? this.eqSolo.target : null;

    for (const id of ALL_STEM_IDS) {
      const ctrl = controls[id];
      const chain = this.chains[id];
      // When auditioning a specific stem's EQ frequency band, isolate that stem cleanly
      const isAudible = soloStemTarget
        ? id === soloStemTarget
        : anySolo
          ? ctrl.solo && !ctrl.muted
          : !ctrl.muted;
      const targetVol = isAudible ? Math.max(soloStemTarget ? 0.65 : 0, ctrl.volume) : 0;

      chain.faderGain.gain.setTargetAtTime(targetVol, now, 0.015);
      chain.panner.pan.setTargetAtTime(ctrl.pan, now, 0.015);
      chain.reverbSend.gain.setTargetAtTime(
        soloStemTarget || !ctrl.fxEnabled ? 0 : ctrl.reverbSend,
        now,
        0.02
      );

      applyCompressorToNodes(chain.compressor, chain.compMakeup, ctrl.compressor, now);

      if (this.eqSolo && this.eqSolo.target === id) {
        applySoloAuditionToChain(chain.eqNodes, this.eqSolo.band, now);
      } else {
        this.applyParametricEq(chain.eqNodes, ctrl.eq, now);
      }
    }
  }

  public applyMasterFx(master: MasterEffectsState): void {
    this.lastMasterFx = master;
    if (!this.ctx || !this.masterGain || this.masterEqNodes.length === 0) {
      this.playbackRate = master.playbackRate;
      this.pitchSemitones = master.pitchSemitones;
      this.pitchCents = master.pitchCents;
      this.pitchPreserveTempo = master.pitchPreserveTempo;
      return;
    }
    const now = this.ctx.currentTime;

    this.masterGain.gain.setTargetAtTime(master.volume, now, 0.015);
    if (this.eqSolo && this.eqSolo.target === 'master') {
      applySoloAuditionToChain(this.masterEqNodes, this.eqSolo.band, now);
    } else {
      this.applyParametricEq(this.masterEqNodes, master.eq, now);
    }

    if (this.masterCompressor && this.masterCompMakeup) {
      applyCompressorToNodes(
        this.masterCompressor,
        this.masterCompMakeup,
        master.compressor,
        now
      );
    }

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

    const rateChanged = Math.abs(master.playbackRate - this.playbackRate) > 0.001;
    const pitchChanged =
      master.pitchSemitones !== this.pitchSemitones ||
      master.pitchCents !== this.pitchCents ||
      master.pitchPreserveTempo !== this.pitchPreserveTempo;

    if (rateChanged || pitchChanged) {
      if (this.isPlaying) {
        this.offsetSeconds = this.getCurrentTime();
        this.startCtxTime = now;
      }
      this.playbackRate = master.playbackRate;
      this.pitchSemitones = master.pitchSemitones;
      this.pitchCents = master.pitchCents;
      this.pitchPreserveTempo = master.pitchPreserveTempo;

      if (this.isPlaying) {
        for (const id of ALL_STEM_IDS) {
          const src = this.sources[id];
          if (src) {
            src.playbackRate.setTargetAtTime(this.playbackRate, now, 0.01);
          }
        }
      }
      this.syncPitchParameters(now);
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

    const useVarispeed = !this.pitchPreserveTempo || !this.pitchWorkletReady;
    const detuneCents = useVarispeed ? this.pitchSemitones * 100 + this.pitchCents : 0;

    for (const id of this.track.activeStems) {
      const stemBuf = this.track.stems[id];
      if (!stemBuf) continue;
      const src = ctx.createBufferSource();
      src.buffer = stemBuf;
      src.playbackRate.value = this.playbackRate;
      src.detune.value = detuneCents;
      src.connect(this.chains[id].inputGain);
      src.start(startAt, this.offsetSeconds);
      this.sources[id] = src;
    }

    if (this.clickBuffer && this.clickPanner && this.clickGain) {
      this.clickGain.gain.setValueAtTime(
        this.clickEnabled ? this.clickVolume : 0,
        ctx.currentTime
      );
      this.clickPanner.pan.setValueAtTime(this.clickPan, ctx.currentTime);
      const clickSrc = ctx.createBufferSource();
      clickSrc.buffer = this.clickBuffer;
      clickSrc.playbackRate.value = this.getEffectivePlaybackSpeed();
      clickSrc.connect(this.clickPanner);
      clickSrc.start(startAt, this.offsetSeconds);
      this.clickSource = clickSrc;
    }

    this.syncPitchParameters(startAt);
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
    const elapsed =
      Math.max(0, this.ctx.currentTime - this.startCtxTime) *
      this.getEffectivePlaybackSpeed();
    return Math.min(this.track.duration, this.offsetSeconds + elapsed);
  }

  public getIsPlaying(): boolean {
    return this.isPlaying;
  }

  public getSampleRate(): number {
    return this.ctx?.sampleRate || 48000;
  }

  public getStemLevels(): Record<StemId, number> {
    const out = createZeroStemLevels();
    if (!this.chains || !this.isPlaying) return out;

    const activeIds = this.track?.activeStems ?? ALL_STEM_IDS;
    for (const id of activeIds) {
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

  public getChannelSpectrum(target: 'master' | StemId): Uint8Array {
    if (!this.isPlaying) {
      this.masterFreqData.fill(0);
      return this.masterFreqData;
    }
    if (target === 'master') {
      if (!this.masterAnalyser) return this.masterFreqData;
      this.masterAnalyser.getByteFrequencyData(this.masterFreqData);
      return this.masterFreqData;
    }
    const chain = this.chains?.[target];
    if (!chain) return this.masterFreqData;
    chain.analyser.getByteFrequencyData(chain.freqData);
    return chain.freqData;
  }

  public getClickLevel(): number {
    if (!this.clickAnalyser || !this.isPlaying || !this.clickEnabled) return 0;
    this.clickAnalyser.getFloatTimeDomainData(this.clickMeterData);
    let peak = 0;
    for (let i = 0; i < this.clickMeterData.length; i++) {
      const a = Math.abs(this.clickMeterData[i]);
      if (a > peak) peak = a;
    }
    return Math.min(1, peak * 1.4);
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
   * Returns current compressor gain reduction in dB (<= 0, e.g. -6.2 dB) for live GR metering.
   */
  public getCompressorReduction(target: 'master' | StemId): number {
    if (!this.isPlaying) return 0;
    if (target === 'master') {
      if (!this.masterCompressor || !this.lastMasterFx?.compressor.enabled) return 0;
      return Math.min(0, this.masterCompressor.reduction || 0);
    }
    const chain = this.chains?.[target];
    if (!chain || !this.lastStemControls?.[target]?.compressor.enabled) return 0;
    return Math.min(0, chain.compressor.reduction || 0);
  }

  public computeParametricCurves(
    eq: ParametricEQ,
    frequencies: Float32Array<ArrayBuffer>
  ): { totalDb: Float32Array; bandCurvesDb: Float32Array[] } {
    const n = frequencies.length;
    const totalMag = new Float32Array(n).fill(1);
    const bandCurvesDb: Float32Array[] = [];

    const ctx: BaseAudioContext =
      this.ctx ?? new OfflineAudioContext(1, 1, 48000);

    const mag = new Float32Array(new ArrayBuffer(n * 4));
    const phase = new Float32Array(new ArrayBuffer(n * 4));

    for (const band of eq.bands) {
      const dbArr = new Float32Array(n);
      if (eq.enabled && band.enabled) {
        const node = ctx.createBiquadFilter();
        applyBandToNode(node, band, true);
        node.getFrequencyResponse(frequencies, mag, phase);
        for (let i = 0; i < n; i++) {
          const m = Math.max(1e-5, mag[i]);
          dbArr[i] = 20 * Math.log10(m);
          totalMag[i] *= m;
        }
      }
      bandCurvesDb.push(dbArr);
    }

    const totalDb = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      totalDb[i] = 20 * Math.log10(Math.max(1e-5, totalMag[i]));
    }

    return { totalDb, bandCurvesDb };
  }

  public computeSoloCurve(
    band: EQBand,
    frequencies: Float32Array<ArrayBuffer>
  ): Float32Array {
    const n = frequencies.length;
    const ctx: BaseAudioContext =
      this.ctx ?? new OfflineAudioContext(1, 1, 48000);
    const node = ctx.createBiquadFilter();
    const auditionType = getSoloAuditionFilterType(band.type);
    node.type = auditionType;
    node.frequency.value = Math.max(20, Math.min(20000, band.frequency));
    node.Q.value =
      auditionType === 'bandpass' ? Math.max(0.7, Math.min(12, band.q)) : 0.71;

    const mag = new Float32Array(new ArrayBuffer(n * 4));
    const phase = new Float32Array(new ArrayBuffer(n * 4));
    node.getFrequencyResponse(frequencies, mag, phase);

    const dbArr = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // 2 cascaded stages -> square the magnitude (double the dB slope)
      const m2 = Math.max(1e-5, mag[i] * mag[i]);
      dbArr[i] = Math.max(-24, Math.min(18, 20 * Math.log10(m2)));
    }
    return dbArr;
  }

  private stopClickSource(): void {
    if (this.clickSource) {
      try {
        this.clickSource.stop();
        this.clickSource.disconnect();
      } catch {
        // Already stopped
      }
      this.clickSource = null;
    }
  }

  private stopSources(): void {
    this.stopClickSource();
    for (const id of ALL_STEM_IDS) {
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
