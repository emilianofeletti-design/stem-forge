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

/**
 * Estimates musical BPM and Beat-1 phase offset (in seconds) using an energy-flux
 * onset envelope + perceptually weighted autocorrelation + phase grid scoring.
 * Pass the separated drums/kick buffer when available for razor-sharp accuracy.
 */
export function detectBpmAndOffset(buffer: AudioBuffer): {
  bpm: number;
  beatOffset: number;
} {
  const sampleRate = buffer.sampleRate;
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;

  // Analyze up to 75 seconds from start (or skip silent lead-in) for fast & accurate estimation
  const maxSamples = Math.min(buffer.length, Math.floor(sampleRate * 75));
  const hop = 512;
  const numFrames = Math.floor(maxSamples / hop);

  if (numFrames < 64) {
    return { bpm: 120, beatOffset: 0 };
  }

  const fps = sampleRate / hop;
  const energy = new Float32Array(numFrames);

  for (let f = 0; f < numFrames; f++) {
    const start = f * hop;
    const end = Math.min(maxSamples, start + hop);
    let sumSq = 0;
    let samples = 0;
    // Stride-2 (22-24 kHz effective rate) is 2x faster with identical rhythmic onset accuracy
    for (let i = start; i < end; i += 2) {
      const s = 0.5 * (ch0[i] + ch1[i]);
      sumSq += s * s;
      samples++;
    }
    energy[f] = samples > 0 ? Math.sqrt(sumSq / samples) : 0;
  }

  // Half-wave rectified onset strength envelope with local mean subtraction
  const onset = new Float32Array(numFrames);
  let meanOnset = 0;
  for (let f = 1; f < numFrames; f++) {
    const diff = energy[f] - energy[f - 1] * 0.92;
    const val = diff > 0 ? diff : 0;
    onset[f] = val;
    meanOnset += val;
  }
  meanOnset /= numFrames;

  if (meanOnset < 1e-5) {
    return { bpm: 120, beatOffset: 0 };
  }

  // Normalize & threshold quiet noise floor
  for (let f = 0; f < numFrames; f++) {
    onset[f] = Math.max(0, onset[f] - meanOnset * 0.45);
  }

  // Autocorrelation across lags corresponding to 68..188 BPM
  const minBpm = 68;
  const maxBpm = 188;
  const minLag = Math.max(4, Math.floor((60 * fps) / maxBpm));
  const maxLag = Math.min(Math.floor(numFrames / 3), Math.ceil((60 * fps) / minBpm));

  if (maxLag <= minLag) {
    return { bpm: 120, beatOffset: 0 };
  }

  // Cache raw autocorrelation values so lag*2 harmonic lookups reuse already-computed lags
  const rawCorr = new Float32Array(maxLag * 2 + 2);
  rawCorr.fill(-1);
  const computeCorr = (lag: number): number => {
    if (lag >= numFrames - 8) return 0;
    if (rawCorr[lag] >= 0) return rawCorr[lag];
    let corr = 0;
    const count = numFrames - lag;
    for (let i = 0; i < count; i++) {
      corr += onset[i] * onset[i + lag];
    }
    const val = corr / count;
    rawCorr[lag] = val;
    return val;
  };

  const scores = new Float32Array(maxLag + 1);
  let bestLag = minLag;
  let bestScore = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const corr = computeCorr(lag);
    // Also reward strong 2x (two-beat) harmonic reinforcement to prevent 3/2 confusion
    const corr2 = computeCorr(lag * 2);

    const candBpm = (60 * fps) / lag;
    // Gentle perceptual tempo preference centered around 116 BPM
    const tempoPrior =
      0.72 + 0.28 * Math.exp(-Math.pow((candBpm - 116) / 46, 2));
    const score = (corr + 0.45 * corr2) * tempoPrior;
    scores[lag] = score;

    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  // Parabolic interpolation around bestLag for sub-frame precision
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

  let bpm = (60 * fps) / refinedLag;
  // Snap cleanly to integer if very close, otherwise 0.5 BPM resolution
  const nearestInt = Math.round(bpm);
  if (Math.abs(bpm - nearestInt) < 0.28) {
    bpm = nearestInt;
  } else {
    bpm = Math.round(bpm * 2) / 2;
  }
  bpm = Math.max(40, Math.min(240, bpm));

  // Find Beat-1 phase offset in [0, beatPeriod) maximizing onset energy on the beat grid
  const beatFrames = (60 * fps) / bpm;
  const PHASE_STEPS = 48;
  let bestPhase = 0;
  let bestPhaseScore = -1;

  for (let p = 0; p < PHASE_STEPS; p++) {
    const phaseFrame = (p / PHASE_STEPS) * beatFrames;
    let total = 0;
    let hits = 0;
    for (let pos = phaseFrame; pos < numFrames - 2; pos += beatFrames) {
      const idx = Math.round(pos);
      const local =
        onset[idx] +
        0.5 * (onset[Math.max(0, idx - 1)] + onset[Math.min(numFrames - 1, idx + 1)]);
      total += local;
      hits++;
    }
    const avg = hits > 0 ? total / hits : 0;
    if (avg > bestPhaseScore) {
      bestPhaseScore = avg;
      bestPhase = phaseFrame;
    }
  }

  const beatOffset = (bestPhase * hop) / sampleRate;
  return { bpm, beatOffset };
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

/**
 * Generates a full-length sample-accurate stereo Click Track AudioBuffer
 * synchronized to the song's duration, BPM, time signature, subdivision, and phase offset.
 */
export function generateClickBuffer(
  audioCtx: BaseAudioContext,
  durationSeconds: number,
  sampleRate: number,
  settings: ClickSettings
): AudioBuffer {
  const totalSamples = Math.max(1, Math.ceil(durationSeconds * sampleRate));
  const buffer = audioCtx.createBuffer(2, totalSamples, sampleRate);
  const chL = buffer.getChannelData(0);
  const chR = buffer.getChannelData(1);

  const safeBpm = Math.max(40, Math.min(240, settings.bpm || 120));
  const beatsPerBar = TIME_SIGNATURE_BEATS[settings.timeSignature] ?? 4;
  // For compound 6/8 or 7/8, eighth-note grid runs at 2x quarter BPM
  const isCompoundEighth =
    settings.timeSignature === '6/8' || settings.timeSignature === '7/8';
  const stepSeconds = isCompoundEighth ? 30 / safeBpm : 60 / safeBpm;
  const subStepSeconds = stepSeconds / settings.subdivision;

  const accentGrain = buildClickGrain(sampleRate, settings.sound, 'accent');
  const beatGrain = buildClickGrain(sampleRate, settings.sound, 'beat');
  const subGrain = buildClickGrain(sampleRate, settings.sound, 'sub');

  const anchorSec = settings.beatOffsetSec + settings.offsetMs / 1000;
  // Step backwards from anchor so beats before anchor (>= 0) also stay grid-locked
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

    const end = Math.min(totalSamples, samplePos + grain.length);
    for (let i = samplePos, g = 0; i < end; i++, g++) {
      const v = grain[g];
      chL[i] += v;
      chR[i] += v;
    }
  }

  return buffer;
}
