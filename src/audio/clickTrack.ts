import type { ClickSettings, ClickSoundStyle, TimeSignature } from '../types/audio';

export const TIME_SIGNATURE_BEATS: Record<TimeSignature, number> = {
  '4/4': 4,
  '3/4': 3,
  '6/8': 6,
  '2/4': 2,
  '5/4': 5,
  '7/8': 7,
};

export const CLICK_SOUND_LABELS: Record<ClickSoundStyle, string> = {
  wood: 'Legno / Rim',
  digital: 'DAW Digitale',
  cowbell: 'Campanaccio',
};

export interface DrumClickSources {
  drums?: AudioBuffer;
  kick?: AudioBuffer;
  snare?: AudioBuffer;
  fallback?: AudioBuffer;
}

export interface DrumClickAnalysis {
  bpm: number;
  beatOffset: number;
  beatTimes: number[];
  downbeatIndex: number;
  sourceLabel: string;
  hasTempoDrift: boolean;
}

/**
 * Computes log-compressed half-wave flux with local adaptive thresholding
 * so quiet verses and loud choruses yield equally crisp onset spikes.
 */
function computeAdaptiveFlux(env: Float32Array, fps: number): Float32Array {
  const n = env.length;
  const rawFlux = new Float32Array(n);
  const logE = new Float32Array(n);

  let maxE = 0;
  for (let i = 0; i < n; i++) {
    if (env[i] > maxE) maxE = env[i];
  }
  if (maxE < 1e-6) return rawFlux;

  const invMax = 1 / maxE;
  for (let i = 0; i < n; i++) {
    logE[i] = Math.log1p(14 * env[i] * invMax);
  }

  for (let i = 1; i < n; i++) {
    const diff = logE[i] - logE[i - 1] * 0.88;
    rawFlux[i] = diff > 0 ? diff : 0;
  }

  // Rolling local mean via prefix sum (±1.4 seconds window)
  const halfWin = Math.max(8, Math.round(fps * 1.4));
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    prefix[i + 1] = prefix[i] + rawFlux[i];
  }

  const out = new Float32Array(n);
  let sumSq = 0;
  let activeCount = 0;

  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - halfWin);
    const hi = Math.min(n, i + halfWin + 1);
    const localMean = (prefix[hi] - prefix[lo]) / (hi - lo);
    const val = rawFlux[i] - localMean * 0.82;
    if (val > 0) {
      out[i] = val;
      sumSq += val * val;
      activeCount++;
    }
  }

  // Normalize by RMS of active onset peaks so Kick and Snare combine on a balanced scale
  if (activeCount > 0) {
    const rms = Math.sqrt(sumSq / activeCount);
    if (rms > 1e-6) {
      const invRms = 1 / rms;
      for (let i = 0; i < n; i++) {
        // Soft-clip extreme single transients to prevent one crash/fill from dominating
        const norm = out[i] * invRms;
        out[i] = norm > 3.5 ? 3.5 + Math.log1p(norm - 3.5) : norm;
      }
    }
  }

  return out;
}

/**
 * Extracts Kick (<145 Hz) and Snare body (145..2600 Hz) frame envelopes
 * using ultra-fast 1-pole IIR filters (rejecting hi-hat & cymbal wash >2.6 kHz).
 */
function extractDualBandDrumEnvelopes(
  sources: DrumClickSources,
  hop: number
): {
  kickEnv: Float32Array;
  snareEnv: Float32Array;
  sampleRate: number;
  duration: number;
  numFrames: number;
  sourceLabel: string;
} {
  // Prefer dedicated separated Kick + Snare stems (8/10-stem mode) for maximum precision
  if (sources.kick && sources.snare) {
    const sr = sources.kick.sampleRate;
    const len = Math.min(sources.kick.length, sources.snare.length);
    const numFrames = Math.floor(len / hop);
    const kickEnv = new Float32Array(numFrames);
    const snareEnv = new Float32Array(numFrames);

    const kL = sources.kick.getChannelData(0);
    const kR = sources.kick.numberOfChannels > 1 ? sources.kick.getChannelData(1) : kL;
    const sL = sources.snare.getChannelData(0);
    const sR = sources.snare.numberOfChannels > 1 ? sources.snare.getChannelData(1) : sL;

    // Effective sample rate with stride-2
    const effSr = sr * 0.5;
    const aKick = 1 - Math.exp((-2 * Math.PI * 170) / effSr);
    const aSnare = 1 - Math.exp((-2 * Math.PI * 2600) / effSr);
    let lpKick = 0;
    let lpSnare = 0;

    for (let f = 0; f < numFrames; f++) {
      const start = f * hop;
      const end = Math.min(len, start + hop);
      let kSq = 0;
      let sSq = 0;
      let count = 0;
      for (let i = start; i < end; i += 2) {
        const km = 0.5 * (kL[i] + kR[i]);
        const sm = 0.5 * (sL[i] + sR[i]);
        lpKick += aKick * (km - lpKick);
        lpSnare += aSnare * (sm - lpSnare);
        kSq += lpKick * lpKick;
        sSq += lpSnare * lpSnare;
        count++;
      }
      kickEnv[f] = count > 0 ? Math.sqrt(kSq / count) : 0;
      snareEnv[f] = count > 0 ? Math.sqrt(sSq / count) : 0;
    }

    return {
      kickEnv,
      snareEnv,
      sampleRate: sr,
      duration: sources.kick.duration,
      numFrames,
      sourceLabel: 'Cassa + Rullante',
    };
  }

  // Otherwise use isolated Drums stem (4/6-stem mode) or fallback stem
  const buf = sources.drums ?? sources.kick ?? sources.fallback;
  if (!buf) {
    return {
      kickEnv: new Float32Array(0),
      snareEnv: new Float32Array(0),
      sampleRate: 44100,
      duration: 0,
      numFrames: 0,
      sourceLabel: 'Griglia standard',
    };
  }

  const sr = buf.sampleRate;
  const len = buf.length;
  const numFrames = Math.floor(len / hop);
  const kickEnv = new Float32Array(numFrames);
  const snareEnv = new Float32Array(numFrames);

  const ch0 = buf.getChannelData(0);
  const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : ch0;

  const effSr = sr * 0.5;
  const aKick = 1 - Math.exp((-2 * Math.PI * 145) / effSr);
  const aMid = 1 - Math.exp((-2 * Math.PI * 2500) / effSr);
  let lpKick = 0;
  let lpMid = 0;

  for (let f = 0; f < numFrames; f++) {
    const start = f * hop;
    const end = Math.min(len, start + hop);
    let kSq = 0;
    let sSq = 0;
    let count = 0;
    for (let i = start; i < end; i += 2) {
      const m = 0.5 * (ch0[i] + ch1[i]);
      lpKick += aKick * (m - lpKick);
      lpMid += aMid * (m - lpMid);
      const midBand = lpMid - lpKick; // 145..2500 Hz snare punch without hi-hat/cymbal wash
      kSq += lpKick * lpKick;
      sSq += midBand * midBand;
      count++;
    }
    kickEnv[f] = count > 0 ? Math.sqrt(kSq / count) : 0;
    snareEnv[f] = count > 0 ? Math.sqrt(sSq / count) : 0;
  }

  const sourceLabel = sources.drums
    ? 'Batteria isolata'
    : sources.kick
      ? 'Cassa isolata'
      : 'Traccia ritmica';

  return {
    kickEnv,
    snareEnv,
    sampleRate: sr,
    duration: buf.duration,
    numFrames,
    sourceLabel,
  };
}

/**
 * High-precision Drum-Driven Metronome Analyzer:
 * 1. Isolates Kick (<145 Hz) + Snare body (145-2500 Hz), rejecting cymbals/bleed.
 * 2. Estimates global BPM via harmonic autocorrelation (1x, 2x, 4x bar reinforcement).
 * 3. Runs a DP / Viterbi beat tracker over the FULL song to lock onto real human
 *    drummer micro-timing and tempo drift, while staying steady through drum fills.
 * 4. Finds Beat 1 (downbeat) using Kick-on-1/3 + Snare-on-2/4 bar alignment.
 */
export function analyzeDrumsForClick(sources: DrumClickSources): DrumClickAnalysis {
  const hop = 512;
  const { kickEnv, snareEnv, sampleRate, duration, numFrames, sourceLabel } =
    extractDualBandDrumEnvelopes(sources, hop);

  if (numFrames < 64 || duration <= 0.5) {
    return {
      bpm: 120,
      beatOffset: 0,
      beatTimes: [],
      downbeatIndex: 0,
      sourceLabel,
      hasTempoDrift: false,
    };
  }

  const fps = sampleRate / hop;
  const kickFlux = computeAdaptiveFlux(kickEnv, fps);
  const snareFlux = computeAdaptiveFlux(snareEnv, fps);

  // Combined percussive beat strength (Kick weighted slightly stronger as pulse anchor)
  const onset = new Float32Array(numFrames);
  let activeFrames = 0;
  let firstActive = -1;
  let lastActive = -1;

  for (let f = 0; f < numFrames; f++) {
    const val = 1.35 * kickFlux[f] + 1.0 * snareFlux[f];
    onset[f] = val;
    if (val > 0.35) {
      if (firstActive < 0) firstActive = f;
      lastActive = f;
      activeFrames++;
    }
  }

  if (activeFrames < 16 || firstActive < 0 || lastActive <= firstActive + 32) {
    return {
      bpm: 120,
      beatOffset: 0,
      beatTimes: [],
      downbeatIndex: 0,
      sourceLabel,
      hasTempoDrift: false,
    };
  }

  // Smooth onset gently (3-frame triangular kernel) so micro-jittered Kick+Snare align
  const onsetSmooth = new Float32Array(numFrames);
  for (let f = 1; f < numFrames - 1; f++) {
    onsetSmooth[f] = 0.22 * onset[f - 1] + 0.56 * onset[f] + 0.22 * onset[f + 1];
  }
  onsetSmooth[0] = onset[0];
  onsetSmooth[numFrames - 1] = onset[numFrames - 1];

  // 1. Estimate global BPM over up to 90s of ACTIVE drum region (skipping silent intros!)
  const maxCorrFrames = Math.floor(fps * 90);
  const acStart = firstActive;
  const acEnd = Math.min(lastActive + 1, acStart + maxCorrFrames);
  const acLen = acEnd - acStart;

  const minBpm = 62;
  const maxBpm = 192;
  const minLag = Math.max(4, Math.floor((60 * fps) / maxBpm));
  const maxLag = Math.min(Math.floor(acLen / 3), Math.ceil((60 * fps) / minBpm));

  if (maxLag <= minLag) {
    return {
      bpm: 120,
      beatOffset: 0,
      beatTimes: [],
      downbeatIndex: 0,
      sourceLabel,
      hasTempoDrift: false,
    };
  }

  const maxNeededLag = Math.min(acLen - 8, maxLag * 4 + 2);
  const rawCorr = new Float32Array(Math.max(maxNeededLag + 2, maxLag + 2));
  rawCorr.fill(-1);

  const computeCorr = (lag: number): number => {
    if (lag <= 0 || lag >= acLen - 8) return 0;
    if (lag < rawCorr.length && rawCorr[lag] >= 0) return rawCorr[lag];
    let corr = 0;
    const endIdx = acEnd - lag;
    const count = endIdx - acStart;
    if (count <= 0) return 0;
    for (let i = acStart; i < endIdx; i++) {
      corr += onsetSmooth[i] * onsetSmooth[i + lag];
    }
    const val = corr / count;
    if (lag < rawCorr.length) rawCorr[lag] = val;
    return val;
  };

  const scores = new Float32Array(maxLag + 1);
  let bestLag = minLag;
  let bestScore = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const c1 = computeCorr(lag);
    const c2 = computeCorr(lag * 2);
    const c4 = computeCorr(lag * 4);
    const candBpm = (60 * fps) / lag;

    // Perceptual musical tempo prior centered around 114 BPM (wide Gaussian)
    const tempoPrior =
      0.7 + 0.3 * Math.exp(-Math.pow((candBpm - 114) / 48, 2));
    const score = (c1 + 0.48 * c2 + 0.22 * c4) * tempoPrior;
    scores[lag] = score;

    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  // Parabolic interpolation around bestLag for sub-frame BPM accuracy
  let refinedLag = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const yL = scores[bestLag - 1];
    const yC = scores[bestLag];
    const yR = scores[bestLag + 1];
    const denom = yL - 2 * yC + yR;
    if (Math.abs(denom) > 1e-12) {
      const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (yL - yR)) / denom));
      refinedLag = bestLag + delta;
    }
  }

  const rawBpm = (60 * fps) / refinedLag;
  const beatPeriod = refinedLag; // in frames

  // 2. DP / Viterbi Beat Tracker over the FULL active drum region (Ellis 2007)
  // Balances hitting real Kick+Snare onsets with smooth, musical inter-beat intervals
  const cumScore = new Float64Array(numFrames);
  const backPtr = new Int32Array(numFrames);
  backPtr.fill(-1);

  const minStep = Math.max(4, Math.round(beatPeriod * 0.6));
  const maxStep = Math.min(numFrames - 1, Math.round(beatPeriod * 1.75));
  const tightness = 19.0; // stays steady through fills while following live drummer tempo drift

  // Precompute transition penalty table for O(1) lookup inside DP inner loop
  const penaltyTable = new Float64Array(maxStep + 1);
  for (let d = minStep; d <= maxStep; d++) {
    const ratio = Math.log(d / beatPeriod);
    penaltyTable[d] = tightness * ratio * ratio;
  }

  for (let f = firstActive; f <= lastActive; f++) {
    const localObs = onsetSmooth[f];
    let bestPrevScore = 0;
    let bestPrev = -1;

    const pMin = Math.max(firstActive, f - maxStep);
    const pMax = f - minStep;
    for (let p = pMax; p >= pMin; p--) {
      const cand = cumScore[p] - penaltyTable[f - p];
      if (cand > bestPrevScore) {
        bestPrevScore = cand;
        bestPrev = p;
      }
    }

    cumScore[f] = localObs + bestPrevScore;
    backPtr[f] = bestPrev;
  }

  // Pick strongest endpoint inside the last ~1.5 beats of active drums
  const tailStart = Math.max(firstActive, Math.round(lastActive - beatPeriod * 1.6));
  let endFrame = lastActive;
  let maxEndScore = -Infinity;
  for (let f = tailStart; f <= lastActive; f++) {
    if (cumScore[f] > maxEndScore) {
      maxEndScore = cumScore[f];
      endFrame = f;
    }
  }

  const trackedFramesRev: number[] = [];
  let cursor = endFrame;
  while (cursor >= 0) {
    trackedFramesRev.push(cursor);
    cursor = backPtr[cursor];
  }
  trackedFramesRev.reverse();

  // Sub-frame peak snapping: pull each tracked beat slightly onto the sharpest local onset peak (±2 frames)
  const trackedActiveTimes: number[] = [];
  for (let i = 0; i < trackedFramesRev.length; i++) {
    const f0 = trackedFramesRev[i];
    let bestF = f0;
    let bestV = onset[f0];
    const lo = Math.max(0, f0 - 2);
    const hi = Math.min(numFrames - 1, f0 + 2);
    for (let k = lo; k <= hi; k++) {
      if (onset[k] > bestV) {
        bestV = onset[k];
        bestF = k;
      }
    }

    // Parabolic sub-frame refinement when there is a real drum transient here
    let exactFrame = bestF;
    if (bestV > 0.3 && bestF > 0 && bestF < numFrames - 1) {
      const yL = onset[bestF - 1];
      const yC = onset[bestF];
      const yR = onset[bestF + 1];
      const denom = yL - 2 * yC + yR;
      if (Math.abs(denom) > 1e-9) {
        const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (yL - yR)) / denom));
        exactFrame = bestF + delta;
      }
    }

    const tSec = (exactFrame * hop) / sampleRate;
    if (
      trackedActiveTimes.length === 0 ||
      tSec - trackedActiveTimes[trackedActiveTimes.length - 1] > 0.18
    ) {
      trackedActiveTimes.push(tSec);
    }
  }

  // Compute 1-beat intervals (for intro/outro step) and 4-beat bar intervals (for ultra-accurate BPM & drift)
  const intervals: number[] = [];
  for (let i = 1; i < trackedActiveTimes.length; i++) {
    const dt = trackedActiveTimes[i] - trackedActiveTimes[i - 1];
    if (dt >= 0.25 && dt <= 1.2) {
      intervals.push(dt);
    }
  }

  const barBeatPeriods: number[] = [];
  for (let i = 4; i < trackedActiveTimes.length; i++) {
    const dt4 = (trackedActiveTimes[i] - trackedActiveTimes[i - 4]) / 4;
    if (dt4 >= 0.25 && dt4 <= 1.2) {
      barBeatPeriods.push(dt4);
    }
  }

  let medianPeriodSec = 60 / rawBpm;
  let hasTempoDrift = false;
  if (barBeatPeriods.length >= 6) {
    const sortedBar = [...barBeatPeriods].sort((a, b) => a - b);
    medianPeriodSec = sortedBar[Math.floor(sortedBar.length / 2)];
    const q25 = sortedBar[Math.floor(sortedBar.length * 0.25)];
    const q75 = sortedBar[Math.floor(sortedBar.length * 0.75)];
    const bpmLow = 60 / q75;
    const bpmHigh = 60 / q25;
    hasTempoDrift = bpmHigh - bpmLow >= 1.5;
  } else if (intervals.length >= 4) {
    const sorted = [...intervals].sort((a, b) => a - b);
    medianPeriodSec = sorted[Math.floor(sorted.length / 2)];
  }

  // Final global BPM (4-beat bar median eliminates single-frame hop quantization)
  let bpm = barBeatPeriods.length >= 4 ? 60 / medianPeriodSec : rawBpm;
  const nearestInt = Math.round(bpm);
  if (Math.abs(bpm - nearestInt) < 0.28) {
    bpm = nearestInt;
  } else {
    bpm = Math.round(bpm * 2) / 2;
  }
  bpm = Math.max(40, Math.min(240, bpm));

  // Extrapolate cleanly across any drum-less intro (< firstActive) and outro (> lastActive)
  const beatTimes: number[] = [];
  if (trackedActiveTimes.length >= 2) {
    // Intro period = average over first up to 8 beats (avoids single-frame rounding)
    const introSpan = Math.min(8, trackedActiveTimes.length - 1);
    const introStep =
      introSpan >= 4
        ? (trackedActiveTimes[introSpan] - trackedActiveTimes[0]) / introSpan
        : medianPeriodSec;

    const introBeats: number[] = [];
    let tBack = trackedActiveTimes[0] - introStep;
    while (tBack >= 0.002) {
      introBeats.push(tBack);
      tBack -= introStep;
    }
    introBeats.reverse();
    for (const t of introBeats) beatTimes.push(t);
    for (const t of trackedActiveTimes) beatTimes.push(t);

    // Outro period = average over last up to 8 beats
    const nAct = trackedActiveTimes.length;
    const outroSpan = Math.min(8, nAct - 1);
    const outroStep =
      outroSpan >= 4
        ? (trackedActiveTimes[nAct - 1] - trackedActiveTimes[nAct - 1 - outroSpan]) /
          outroSpan
        : medianPeriodSec;

    let tFwd = trackedActiveTimes[nAct - 1] + outroStep;
    while (tFwd < duration - 0.01) {
      beatTimes.push(tFwd);
      tFwd += outroStep;
    }
  }

  // 3. Kick-weighted Downbeat (Beat 1) detection across the 4 bar phases:
  // In standard grooves Kick anchors Beat 1 (& 3), Snare anchors Beats 2 & 4
  let downbeatIndex = 0;
  if (beatTimes.length >= 4) {
    const kickAtPhase = [0, 0, 0, 0];
    const snareAtPhase = [0, 0, 0, 0];
    const countAtPhase = [0, 0, 0, 0];

    for (let i = 0; i < beatTimes.length; i++) {
      const f = Math.round((beatTimes[i] * sampleRate) / hop);
      if (f < firstActive || f > lastActive) continue;
      const p = i % 4;
      const lo = Math.max(0, f - 1);
      const hi = Math.min(numFrames - 1, f + 1);
      let kMax = 0;
      let sMax = 0;
      for (let k = lo; k <= hi; k++) {
        if (kickFlux[k] > kMax) kMax = kickFlux[k];
        if (snareFlux[k] > sMax) sMax = snareFlux[k];
      }
      kickAtPhase[p] += kMax;
      snareAtPhase[p] += sMax;
      countAtPhase[p]++;
    }

    const avgKick = kickAtPhase.map((v, p) => (countAtPhase[p] > 0 ? v / countAtPhase[p] : 0));
    const avgSnare = snareAtPhase.map((v, p) => (countAtPhase[p] > 0 ? v / countAtPhase[p] : 0));

    let bestPhase = 0;
    let bestBarScore = -Infinity;
    for (let m = 0; m < 4; m++) {
      const b1 = m;
      const b2 = (m + 1) % 4;
      const b3 = (m + 2) % 4;
      const b4 = (m + 3) % 4;
      // Beat 1 gets strongest Kick preference, Beat 3 secondary Kick, Beats 2 & 4 Snare backbeat
      const barScore =
        1.35 * avgKick[b1] +
        0.75 * avgKick[b3] +
        0.85 * (avgSnare[b2] + avgSnare[b4]) -
        0.45 * avgSnare[b1];
      if (barScore > bestBarScore) {
        bestBarScore = barScore;
        bestPhase = m;
      }
    }
    downbeatIndex = bestPhase;
  }

  // Beat-1 anchor in seconds (used for both fixed-BPM grid and live-drum downbeat index)
  const beatOffset =
    beatTimes.length > downbeatIndex ? beatTimes[downbeatIndex] : 0;

  return {
    bpm,
    beatOffset,
    beatTimes,
    downbeatIndex,
    sourceLabel,
    hasTempoDrift,
  };
}

/**
 * Backward-compatible single-buffer BPM & Beat-1 phase detector.
 * Delegates to the upgraded dual-band percussive analyzer.
 */
export function detectBpmAndOffset(buffer: AudioBuffer): {
  bpm: number;
  beatOffset: number;
} {
  const res = analyzeDrumsForClick({ drums: buffer });
  return { bpm: res.bpm, beatOffset: res.beatOffset };
}

/**
 * Synthesizes a single mono click grain (accented Beat 1, regular Beat, or Subdivision).
 */
function buildClickGrain(
  sampleRate: number,
  style: ClickSoundStyle,
  role: 'accent' | 'beat' | 'sub'
): Float32Array {
  const durationSec = style === 'cowbell' ? 0.065 : style === 'wood' ? 0.036 : 0.03;
  const len = Math.max(64, Math.floor(sampleRate * durationSec));
  const out = new Float32Array(len);

  const amp = role === 'accent' ? 0.92 : role === 'beat' ? 0.62 : 0.34;

  if (style === 'digital') {
    const freq = role === 'accent' ? 1760 : role === 'beat' ? 1175 : 880;
    const decayRate = role === 'accent' ? 120 : 155;
    for (let i = 0; i < len; i++) {
      const t = i / sampleRate;
      const env = Math.min(1, i / 12) * Math.exp(-t * decayRate);
      // Slight pitch chirp on attack for crisp cut-through in dense mixes
      const f = freq * (1 + 0.14 * Math.exp(-t * 320));
      out[i] = amp * env * Math.sin(2 * Math.PI * f * t);
    }
  } else if (style === 'wood') {
    const f1 = role === 'accent' ? 1320 : role === 'beat' ? 880 : 660;
    const f2 = f1 * 2.41; // Inharmonic woodblock overtone
    const decay1 = role === 'accent' ? 115 : 140;
    for (let i = 0; i < len; i++) {
      const t = i / sampleRate;
      const attack = Math.min(1, i / 8);
      const body =
        0.72 * Math.exp(-t * decay1) * Math.sin(2 * Math.PI * f1 * t) +
        0.28 * Math.exp(-t * decay1 * 2.2) * Math.sin(2 * Math.PI * f2 * t);
      // Short woody click transient at the very front
      const snap = Math.exp(-t * 950) * Math.sin(2 * Math.PI * 3200 * t) * 0.22;
      out[i] = amp * attack * (body + snap);
    }
  } else {
    // Classic 808-style drummer cowbell (two detuned metallic modes)
    const base = role === 'accent' ? 1.18 : role === 'beat' ? 0.94 : 0.78;
    const fA = 545 * base;
    const fB = 815 * base;
    const decay = role === 'accent' ? 58 : 75;
    for (let i = 0; i < len; i++) {
      const t = i / sampleRate;
      const attack = Math.min(1, i / 10);
      const sqA = Math.sin(2 * Math.PI * fA * t) >= 0 ? 1 : -1;
      const sqB = Math.sin(2 * Math.PI * fB * t) >= 0 ? 1 : -1;
      // Softly filtered metallic blend
      const tone = 0.5 * (sqA * 0.55 + sqB * 0.45) + 0.5 * Math.sin(2 * Math.PI * fB * t);
      out[i] = amp * 0.78 * attack * Math.exp(-t * decay) * tone;
    }
  }

  return out;
}

function stampGrain(
  chL: Float32Array,
  chR: Float32Array,
  grain: Float32Array,
  samplePos: number,
  totalSamples: number
): void {
  if (samplePos < 0 || samplePos >= totalSamples) return;
  const end = Math.min(totalSamples, samplePos + grain.length);
  for (let i = samplePos, g = 0; i < end; i++, g++) {
    const v = grain[g];
    chL[i] += v;
    chR[i] += v;
  }
}

/**
 * Generates a full-length sample-accurate stereo Click Track AudioBuffer.
 * - When `settings.followDrums` is true and `trackedBeats` are available, locks every click
 *   directly onto the isolated drum beats (following live drummer micro-timing & tempo drift).
 * - Otherwise synthesizes a strict constant-BPM grid.
 */
export function generateClickBuffer(
  audioCtx: BaseAudioContext,
  durationSeconds: number,
  sampleRate: number,
  settings: ClickSettings,
  trackedBeats?: number[]
): AudioBuffer {
  const totalSamples = Math.max(1, Math.ceil(durationSeconds * sampleRate));
  const buffer = audioCtx.createBuffer(2, totalSamples, sampleRate);
  const chL = buffer.getChannelData(0);
  const chR = buffer.getChannelData(1);

  const beatsPerBar = TIME_SIGNATURE_BEATS[settings.timeSignature] ?? 4;
  const accentGrain = buildClickGrain(sampleRate, settings.sound, 'accent');
  const beatGrain = buildClickGrain(sampleRate, settings.sound, 'beat');
  const subGrain = buildClickGrain(sampleRate, settings.sound, 'sub');

  // Mode A: Dynamic Drum-Locked Click (follows real isolated drum hits across the entire song)
  if (settings.followDrums && trackedBeats && trackedBeats.length >= 4) {
    const nudgeSec = settings.offsetMs / 1000;

    // Anchor Beat-1 to the tracked beat closest to settings.beatOffsetSec
    // (supports both auto-detected downbeat and manual "Imposta 1 qui" alignment!)
    let anchorIdx = 0;
    let minDist = Infinity;
    for (let i = 0; i < trackedBeats.length; i++) {
      const d = Math.abs(trackedBeats[i] - settings.beatOffsetSec);
      if (d < minDist) {
        minDist = d;
        anchorIdx = i;
      }
    }

    const isCompoundEighth =
      settings.timeSignature === '6/8' || settings.timeSignature === '7/8';
    // In compound meters (6/8, 7/8), split each beat into 2 eighth pulses so 6/8 & 7/8 accents feel natural
    const stepsPerTrackedBeat = isCompoundEighth
      ? 2 * settings.subdivision
      : settings.subdivision;
    const totalSubStepsPerBar = beatsPerBar * settings.subdivision;

    for (let i = 0; i < trackedBeats.length; i++) {
      const t0 = trackedBeats[i] + nudgeSec;
      const nextInterval =
        i + 1 < trackedBeats.length
          ? trackedBeats[i + 1] - trackedBeats[i]
          : i > 0
            ? trackedBeats[i] - trackedBeats[i - 1]
            : 60 / Math.max(40, settings.bpm || 120);

      for (let sub = 0; sub < stepsPerTrackedBeat; sub++) {
        const tSec = t0 + (sub / stepsPerTrackedBeat) * nextInterval;
        const samplePos = Math.round(tSec * sampleRate);
        if (samplePos < 0 || samplePos >= totalSamples) continue;

        const globalSubIdx = (i - anchorIdx) * stepsPerTrackedBeat + sub;
        const modBar =
          ((globalSubIdx % totalSubStepsPerBar) + totalSubStepsPerBar) %
          totalSubStepsPerBar;
        const isDownbeat = modBar === 0;
        const isMainBeat = modBar % settings.subdivision === 0;

        const grain =
          isDownbeat && settings.accentDownbeat
            ? accentGrain
            : isMainBeat
              ? beatGrain
              : subGrain;

        stampGrain(chL, chR, grain, samplePos, totalSamples);
      }
    }

    return buffer;
  }

  // Mode B: Fixed Constant-BPM Grid
  const safeBpm = Math.max(40, Math.min(240, settings.bpm || 120));
  const isCompoundEighth =
    settings.timeSignature === '6/8' || settings.timeSignature === '7/8';
  const stepSeconds = isCompoundEighth ? 30 / safeBpm : 60 / safeBpm;
  const subStepSeconds = stepSeconds / settings.subdivision;

  const anchorSec = settings.beatOffsetSec + settings.offsetMs / 1000;
  const firstStepIndex = Math.ceil((0 - anchorSec) / subStepSeconds);
  const lastStepIndex = Math.floor((durationSeconds - anchorSec) / subStepSeconds);
  const stepsPerBar = beatsPerBar * settings.subdivision;

  for (let idx = firstStepIndex; idx <= lastStepIndex; idx++) {
    const tSec = anchorSec + idx * subStepSeconds;
    const samplePos = Math.round(tSec * sampleRate);
    if (samplePos < 0 || samplePos >= totalSamples) continue;

    const modBar = ((idx % stepsPerBar) + stepsPerBar) % stepsPerBar;
    const isMainBeat = modBar % settings.subdivision === 0;
    const isDownbeat = modBar === 0;

    const grain =
      isDownbeat && settings.accentDownbeat
        ? accentGrain
        : isMainBeat
          ? beatGrain
          : subGrain;

    stampGrain(chL, chR, grain, samplePos, totalSamples);
  }

  return buffer;
}
