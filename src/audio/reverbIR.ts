import type { ReverbPresetId } from '../types/audio';

export interface ReverbPresetConfig {
  id: ReverbPresetId;
  label: string;
  description: string;
  defaultDecay: number;
  defaultDamping: number;
  preDelayMs: number;
  earlyDensity: number;
  stereoWidth: number;
}

export const REVERB_PRESETS: Record<ReverbPresetId, ReverbPresetConfig> = {
  studio: {
    id: 'studio',
    label: 'Studio Intimo',
    description: 'Ambiente controllato con riflessioni vicine',
    defaultDecay: 1.4,
    defaultDamping: 7200,
    preDelayMs: 12,
    earlyDensity: 0.45,
    stereoWidth: 0.72,
  },
  hall: {
    id: 'hall',
    label: 'Sala Concerti',
    description: 'Spazio ampio e naturale per voce e strumenti',
    defaultDecay: 2.8,
    defaultDamping: 5600,
    preDelayMs: 28,
    earlyDensity: 0.35,
    stereoWidth: 0.95,
  },
  plate: {
    id: 'plate',
    label: 'Plate Vintage',
    description: 'Coda densa e brillante tipica da studio analogico',
    defaultDecay: 2.1,
    defaultDamping: 9800,
    preDelayMs: 4,
    earlyDensity: 0.65,
    stereoWidth: 0.88,
  },
  ambient: {
    id: 'ambient',
    label: 'Spazio Ambient',
    description: 'Riverbero esteso e arioso per remix creativi',
    defaultDecay: 4.5,
    defaultDamping: 4800,
    preDelayMs: 42,
    earlyDensity: 0.25,
    stereoWidth: 1.0,
  },
};

/**
 * Generates a realistic stereo impulse response buffer for Web Audio ConvolverNode.
 */
export function buildReverbImpulse(
  ctx: BaseAudioContext,
  presetId: ReverbPresetId,
  decaySeconds: number
): AudioBuffer {
  const cfg = REVERB_PRESETS[presetId] ?? REVERB_PRESETS.studio;
  const sampleRate = ctx.sampleRate;
  const safeDecay = Math.max(0.35, Math.min(6.0, decaySeconds));
  const preDelaySamples = Math.floor((cfg.preDelayMs / 1000) * sampleRate);
  const length = Math.floor(sampleRate * safeDecay) + preDelaySamples;

  const impulse = ctx.createBuffer(2, length, sampleRate);
  const left = impulse.getChannelData(0);
  const right = impulse.getChannelData(1);

  // Deterministic pseudo-random generator for consistent, click-free stereo IRs
  let seedL = 1337 + presetId.charCodeAt(0) * 31;
  let seedR = 7919 + presetId.charCodeAt(1) * 53;
  const nextRandL = () => {
    seedL = (seedL * 1664525 + 1013904223) >>> 0;
    return (seedL / 0xffffffff) * 2 - 1;
  };
  const nextRandR = () => {
    seedR = (seedR * 1664525 + 1013904223) >>> 0;
    return (seedR / 0xffffffff) * 2 - 1;
  };

  // Early reflection taps
  const earlyTaps = [0.008, 0.015, 0.023, 0.031, 0.044, 0.059, 0.076];
  earlyTaps.forEach((sec, idx) => {
    const pos = preDelaySamples + Math.floor(sec * sampleRate);
    if (pos < length) {
      const amp = cfg.earlyDensity * Math.pow(0.74, idx);
      left[pos] += idx % 2 === 0 ? amp : amp * 0.65;
      right[pos] += idx % 2 === 1 ? amp : amp * 0.65;
    }
  });

  // Smooth diffuse exponential tail with subtle 1-pole lowpass softening over time
  let lpL = 0;
  let lpR = 0;
  const decayRate = 6.907755 / safeDecay; // -60 dB at safeDecay

  for (let i = preDelaySamples; i < length; i++) {
    const t = (i - preDelaySamples) / sampleRate;
    const env = Math.exp(-decayRate * t);
    // Gentle fade-in over first 14 ms to prevent harsh initial click
    const attack = Math.min(1, t / 0.014);

    const nL = nextRandL();
    const nR = nextRandR();

    // Progressive air absorption in late tail
    const alpha = Math.max(0.18, 0.82 - (t / safeDecay) * 0.55);
    lpL = lpL + alpha * (nL - lpL);
    lpR = lpR + alpha * (nR - lpR);

    const mid = 0.5 * (lpL + lpR);
    const side = 0.5 * (lpL - lpR) * cfg.stereoWidth;

    left[i] += (mid + side) * env * attack * 0.52;
    right[i] += (mid - side) * env * attack * 0.52;
  }

  return impulse;
}
