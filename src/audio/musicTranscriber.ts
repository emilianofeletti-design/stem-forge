/**
 * Client-Side Music Transcription Engine (100% Browser, Zero Cloud Servers)
 * - Instrument-specific DSP pre-filtering (EQ + peak normalization) before AI inference
 * - Melodic & polyphonic instruments: Spotify Basic Pitch (`nmp.onnx`, Apache-2.0) via onnxruntime-web
 *   using Spotify's official overlap-trim windowing (`HOP_SIZE = 36164`), drift-free `modelFrameToTime`,
 *   `getInferredOnsets`, distortion harmonic suppression (+12/+19/+24 st), and monophonic tracking for bass/vocals
 * - Drums: 6-piece multi-band / sub-stem percussion onset & decay classifier (Kick, Snare, Tom, Hi-Hat, Open HH, Crash)
 * - Guitar & Bass Tablature: Viterbi Dynamic Programming fretboard solver with selectable hand zone (MIT)
 */

import type { SeparatedTrack, StemId } from '../types/audio';
import {
  DRUM_PIECE_META,
  FRETBOARD_ZONE_OPTIONS,
  GUITAR_TUNINGS,
  defaultTuningForInstrument,
  stemIdToInstrument,
  type DrumPiece,
  type FretboardZone,
  type GuitarTuningId,
  type InstrumentProfile,
  type StereoFocusMode,
  type TranscribedNote,
  type TranscribedTrackData,
  type TranscriptionProgress,
  type TranscriptionStyleProfile,
} from '../types/transcription';
import { loadOrFetchModelBytes } from './modelCache';
import {
  transcribeAudioOnLocalServer,
  type LocalTranscriptionEngineId,
} from './remoteBackend';

const ORT_WASM_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';

// Official Spotify Basic Pitch windowing constants (from spotify/basic-pitch note_creation.py)
const BASIC_PITCH_SAMPLE_RATE = 22050;
const BASIC_PITCH_WINDOW_SAMPLES = 43844; // ~1.98839 s
const BASIC_PITCH_HOP_SAMPLES = 256;
const BASIC_PITCH_FRAMES_PER_WINDOW = 172;
const BASIC_PITCH_OVERLAP_FRAMES = 30; // 15 frames trimmed on each edge
const BASIC_PITCH_HALF_OVERLAP = 15;
const BASIC_PITCH_USABLE_FRAMES =
  BASIC_PITCH_FRAMES_PER_WINDOW - BASIC_PITCH_OVERLAP_FRAMES; // 142 frames
const BASIC_PITCH_OVERLAP_SAMPLES = BASIC_PITCH_OVERLAP_FRAMES * BASIC_PITCH_HOP_SAMPLES; // 7680
const BASIC_PITCH_WINDOW_STEP_SAMPLES =
  BASIC_PITCH_WINDOW_SAMPLES - BASIC_PITCH_OVERLAP_SAMPLES; // 36164 (exact Spotify HOP_SIZE!)
const BASIC_PITCH_MIN_MIDI = 21; // A0

const BASIC_PITCH_ONNX_URLS = [
  'https://huggingface.co/AEmotionStudio/basic-pitch-onnx-models/resolve/main/nmp.onnx',
  'https://huggingface.co/ossia-music/basic-pitch-onnx/resolve/main/nmp.onnx',
  'https://cdn.jsdelivr.net/gh/spotify/basic-pitch@main/basic_pitch/saved_models/icassp_2022/nmp.onnx',
];

type ResolvedProfile = Exclude<TranscriptionStyleProfile, 'auto'>;
type OrtModule = typeof import('onnxruntime-web/webgpu');

let ortModulePromise: Promise<OrtModule> | null = null;
let cachedBasicPitchSession: import('onnxruntime-web/webgpu').InferenceSession | null = null;
let noteUidCounter = 1;

function nextNoteId(prefix: string): string {
  noteUidCounter += 1;
  return `${prefix}-${noteUidCounter}`;
}

async function loadOrtSafe(): Promise<OrtModule> {
  if (!ortModulePromise) {
    ortModulePromise = import('onnxruntime-web/webgpu').then((ort) => {
      ort.env.wasm.wasmPaths = ORT_WASM_CDN;
      ort.env.wasm.simd = true;
      ort.env.wasm.numThreads = 1;
      ort.env.logLevel = 'error';
      return ort;
    });
  }
  return ortModulePromise;
}

/**
 * Exact drift-free frame-to-seconds mapping matching Spotify's `model_frames_to_time`.
 */
function basicPitchFrameToSec(frameIndex: number): number {
  const windowIdx = Math.floor(frameIndex / BASIC_PITCH_USABLE_FRAMES);
  const localFrame = frameIndex - windowIdx * BASIC_PITCH_USABLE_FRAMES;
  const windowStartSec =
    (windowIdx * BASIC_PITCH_WINDOW_STEP_SAMPLES) / BASIC_PITCH_SAMPLE_RATE;
  const localSec = (localFrame * BASIC_PITCH_HOP_SAMPLES) / BASIC_PITCH_SAMPLE_RATE;
  return Math.max(0, windowStartSec + localSec);
}

async function getBasicPitchSession(
  onProgress?: (p: TranscriptionProgress) => void,
  signal?: AbortSignal
): Promise<{ ort: OrtModule; session: import('onnxruntime-web/webgpu').InferenceSession }> {
  const ort = await loadOrtSafe();
  if (cachedBasicPitchSession) {
    return { ort, session: cachedBasicPitchSession };
  }

  let modelBytes: Uint8Array | null = null;
  let lastErr: unknown = null;

  for (let i = 0; i < BASIC_PITCH_ONNX_URLS.length; i++) {
    try {
      modelBytes = await loadOrFetchModelBytes({
        url: BASIC_PITCH_ONNX_URLS[i],
        cacheKey: 'spotify-basic-pitch-nmp.onnx',
        expectedBytes: 260_000,
        minValidBytes: 100_000,
        signal,
        onProgress: (dl) => {
          const pct = dl.totalBytes > 0 ? (dl.loadedBytes / dl.totalBytes) * 18 : 10;
          onProgress?.({
            label:
              dl.phase === 'cache-hit'
                ? 'Caricamento Basic Pitch AI dalla cache locale...'
                : 'Download modello Basic Pitch (~250 KB, una sola volta)...',
            percent: Math.min(18, Math.max(4, pct)),
          });
        },
      });
      break;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      lastErr = err;
    }
  }

  if (!modelBytes) {
    throw lastErr instanceof Error
      ? lastErr
      : new Error('Modello Basic Pitch ONNX non raggiungibile.');
  }

  const session = await ort.InferenceSession.create(modelBytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  cachedBasicPitchSession = session;
  return { ort, session };
}

/**
 * Resamples any AudioBuffer to mono Float32Array at the target sample rate.
 */
export async function resampleBufferToMono(
  buffer: AudioBuffer,
  targetSampleRate: number
): Promise<Float32Array> {
  const outLength = Math.max(1, Math.ceil(buffer.duration * targetSampleRate));
  const off = new OfflineAudioContext(1, outLength, targetSampleRate);
  const src = off.createBufferSource();
  src.buffer = buffer;
  src.connect(off.destination);
  src.start(0);
  const rendered = await off.startRendering();
  return rendered.getChannelData(0);
}

/**
 * Detects whether a guitar AudioBuffer is heavily distorted/overdriven by measuring active crest factor
 * and high-frequency zero-crossing density (distorted guitars are heavily compressed & harmonically dense).
 */
function detectDistortedGuitar(buffer: AudioBuffer): boolean {
  const ch = buffer.getChannelData(0);
  const len = ch.length;
  if (len < 4096) return false;

  const step = Math.max(1, Math.floor(len / 80_000));
  let sumSq = 0;
  let peak = 0;
  let zcr = 0;
  let activeCount = 0;
  let prev = 0;

  for (let i = 0; i < len; i += step) {
    const v = ch[i];
    const av = Math.abs(v);
    if (av > 0.012) {
      sumSq += v * v;
      if (av > peak) peak = av;
      if ((v >= 0 && prev < 0) || (v < 0 && prev >= 0)) zcr += 1;
      activeCount += 1;
    }
    prev = v;
  }

  if (activeCount < 200 || peak < 0.05) return false;
  const rms = Math.sqrt(sumSq / activeCount);
  const crestFactor = peak / Math.max(1e-6, rms);
  const zcrRate = zcr / activeCount;

  // Distorted/metal guitars typically have low crest factor (< 5.2) and dense upper-harmonic crossings
  return crestFactor < 5.2 || (crestFactor < 6.4 && zcrRate > 0.14);
}

function resolveEffectiveProfile(
  instrument: InstrumentProfile,
  requested: TranscriptionStyleProfile,
  buffer: AudioBuffer,
  targetId?: StemId | 'mix'
): ResolvedProfile {
  if (requested !== 'auto') return requested;
  if (targetId === 'guitarLead') return 'guitar-lead';
  switch (instrument) {
    case 'bass':
      return 'bass-mono';
    case 'vocals':
      return 'vocals-mono';
    case 'guitar':
      return detectDistortedGuitar(buffer) ? 'guitar-distorted' : 'guitar-clean';
    case 'piano':
    default:
      return 'piano-poly';
  }
}

/**
 * In-place radix-2 Cooley-Tukey FFT (power-of-two N) for fast browser spectral stereo focus.
 */
function radix2Fft(re: Float32Array, im: Float32Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (sign * 2 * Math.PI) / len;
    const wLenRe = Math.cos(ang);
    const wLenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextWRe;
      }
    }
  }
  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

/**
 * Phase-coherent STFT stereo focus extractor (Center Lead / Left / Right):
 * Strips hard-panned double-tracked rhythm guitars (uncorrelated L/R) when extracting `center`,
 * or isolates a single hard-panned Left/Right guitar before feeding Basic Pitch!
 */
async function extractStereoFocusAudioBuffer(
  buffer: AudioBuffer,
  stereoFocus: StereoFocusMode,
  sr: number
): Promise<AudioBuffer> {
  const outLength = Math.max(1, Math.ceil(buffer.duration * sr));
  const off2 = new OfflineAudioContext(2, outLength, sr);
  const src2 = off2.createBufferSource();
  src2.buffer = buffer;
  src2.connect(off2.destination);
  src2.start(0);
  const stereo = await off2.startRendering();

  const chL = stereo.getChannelData(0);
  const chR = stereo.getChannelData(1);
  const outBuf = off2.createBuffer(1, outLength, sr);
  const out = outBuf.getChannelData(0);

  const fftSize = 1024;
  const hop = 512;
  const half = (fftSize >> 1) + 1;
  const win = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    win[i] = Math.sin((Math.PI * (i + 0.5)) / fftSize);
  }

  const reL = new Float32Array(fftSize);
  const imL = new Float32Array(fftSize);
  const reR = new Float32Array(fftSize);
  const imR = new Float32Array(fftSize);
  const synRe = new Float32Array(fftSize);
  const synIm = new Float32Array(fftSize);

  const numFrames = Math.ceil((outLength + fftSize) / hop);
  for (let f = 0; f < numFrames; f++) {
    const start = f * hop - hop;
    for (let i = 0; i < fftSize; i++) {
      const idx = start + i;
      const w = win[i];
      if (idx >= 0 && idx < outLength) {
        reL[i] = chL[idx] * w;
        reR[i] = chR[idx] * w;
      } else {
        reL[i] = 0;
        reR[i] = 0;
      }
      imL[i] = 0;
      imR[i] = 0;
    }

    radix2Fft(reL, imL, false);
    radix2Fft(reR, imR, false);

    for (let k = 0; k < half; k++) {
      const lr = reL[k];
      const li = imL[k];
      const rr = reR[k];
      const ri = imR[k];
      const powL = lr * lr + li * li;
      const powR = rr * rr + ri * ri;
      const denom = powL + powR + 1e-10;

      if (stereoFocus === 'center') {
        const dot = lr * rr + li * ri;
        const coh = Math.max(0, (2 * dot) / denom);
        const bal = (2 * Math.sqrt(powL * powR)) / denom;
        const mask = Math.pow(coh * bal, 1.45);
        synRe[k] = 0.5 * (lr + rr) * mask;
        synIm[k] = 0.5 * (li + ri) * mask;
      } else if (stereoFocus === 'left') {
        const sideL = Math.max(0, powL - powR) / denom;
        const mask = Math.pow(sideL, 0.85);
        synRe[k] = lr * mask;
        synIm[k] = li * mask;
      } else {
        const sideR = Math.max(0, powR - powL) / denom;
        const mask = Math.pow(sideR, 0.85);
        synRe[k] = rr * mask;
        synIm[k] = ri * mask;
      }
    }

    for (let k = 1; k < half - 1; k++) {
      synRe[fftSize - k] = synRe[k];
      synIm[fftSize - k] = -synIm[k];
    }

    radix2Fft(synRe, synIm, true);
    for (let i = 0; i < fftSize; i++) {
      const idx = start + i;
      if (idx >= 0 && idx < outLength) {
        out[idx] += synRe[i] * win[i];
      }
    }

    if (f % 180 === 179) {
      await new Promise<void>((r) => window.setTimeout(r, 0));
    }
  }

  return outBuf;
}

/**
 * Instrument-specific Web Audio pre-filtering, optional Stereo Focus isolation,
 * and smooth per-window dynamic RMS leveling before feeding Basic Pitch.
 */
async function preprocessBufferForBasicPitch(
  buffer: AudioBuffer,
  profile: ResolvedProfile,
  stereoFocus: StereoFocusMode = 'full'
): Promise<Float32Array> {
  const sr = BASIC_PITCH_SAMPLE_RATE;
  const sourceBuffer =
    stereoFocus !== 'full' && buffer.numberOfChannels > 1
      ? await extractStereoFocusAudioBuffer(buffer, stereoFocus, sr)
      : buffer;

  const outLength = Math.max(1, Math.ceil(sourceBuffer.duration * sr));
  const off = new OfflineAudioContext(1, outLength, sr);
  const src = off.createBufferSource();
  src.buffer = sourceBuffer;

  let node: AudioNode = src;

  const addFilter = (type: BiquadFilterType, frequency: number, q = 0.72, gain = 0) => {
    const flt = off.createBiquadFilter();
    flt.type = type;
    flt.frequency.value = frequency;
    flt.Q.value = q;
    flt.gain.value = gain;
    node.connect(flt);
    node = flt;
  };

  if (profile === 'guitar-lead') {
    // Strip low rhythm power-chord chugging (<145 Hz), spotlight lead presence (~1.25 kHz), trim fizz (>4.8 kHz)
    addFilter('highpass', 145, 0.75);
    addFilter('peaking', 1250, 0.85, 2.4);
    addFilter('lowpass', 4800, 0.72);
  } else if (profile === 'guitar-distorted') {
    // Strip bass bleed/sub-rumble (<75Hz), clarify fundamentals (~620Hz), tame harsh fuzz (>4.2kHz)
    addFilter('highpass', 75, 0.72);
    addFilter('peaking', 620, 0.85, 1.8);
    addFilter('lowpass', 4200, 0.72);
  } else if (profile === 'guitar-clean') {
    addFilter('highpass', 72, 0.72);
    addFilter('lowpass', 5600, 0.7);
  } else if (profile === 'bass-mono') {
    // Steep 24 dB/oct lowpass below 880 Hz eliminates guitar/snare bleed completely
    addFilter('highpass', 32, 0.72);
    addFilter('lowpass', 880, 0.75);
    addFilter('lowpass', 960, 0.75);
  } else if (profile === 'vocals-mono') {
    addFilter('highpass', 92, 0.72);
    addFilter('lowpass', 4400, 0.7);
  } else {
    addFilter('highpass', 28, 0.7);
  }

  node.connect(off.destination);
  src.start(0);
  const rendered = await off.startRendering();
  const mono = new Float32Array(rendered.getChannelData(0));

  // Smooth per-window dynamic RMS leveling (soft AGC):
  // Ensures quiet clean arpeggio intros AND loud distorted choruses both sit inside Basic Pitch's sweet spot
  // instead of letting a loud chorus push a quiet intro 15 dB below the detection threshold!
  const winLen = Math.round(sr * 1.4); // 1.4 s RMS window
  const hopLen = Math.round(sr * 0.14); // 140 ms gain envelope knots
  const numKnots = Math.max(1, Math.ceil(mono.length / hopLen));
  const knotGain = new Float32Array(numKnots);
  const targetRms = 0.17;
  const silenceGateRms = 0.0045;

  for (let k = 0; k < numKnots; k++) {
    const center = k * hopLen + (hopLen >> 1);
    const start = Math.max(0, center - (winLen >> 1));
    const end = Math.min(mono.length, center + (winLen >> 1));
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const s = mono[i];
      sumSq += s * s;
    }
    const localRms = Math.sqrt(sumSq / Math.max(1, end - start));
    if (localRms < silenceGateRms) {
      // Do not boost silent pauses or low-level stem bleed noise
      knotGain[k] = 1.0;
    } else {
      const rawGain = targetRms / localRms;
      knotGain[k] = Math.max(0.65, Math.min(4.8, rawGain));
    }
  }

  // Smooth gain curve with bidirectional moving average so transitions never create false onsets
  for (let k = 1; k < numKnots; k++) {
    knotGain[k] = knotGain[k - 1] * 0.65 + knotGain[k] * 0.35;
  }
  for (let k = numKnots - 2; k >= 0; k--) {
    knotGain[k] = knotGain[k + 1] * 0.65 + knotGain[k] * 0.35;
  }

  let peak = 0;
  for (let i = 0; i < mono.length; i++) {
    const pos = i / hopLen;
    const idx0 = Math.min(numKnots - 1, Math.floor(pos));
    const idx1 = Math.min(numKnots - 1, idx0 + 1);
    const frac = pos - idx0;
    const g = knotGain[idx0] * (1 - frac) + knotGain[idx1] * frac;
    let v = mono[i] * g;
    // Soft knee ceiling above 0.86 to avoid harsh digital clipping
    const av = Math.abs(v);
    if (av > 0.86) {
      v = Math.sign(v) * (0.86 + 0.12 * Math.tanh((av - 0.86) * 4));
    }
    mono[i] = v;
    const fv = Math.abs(v);
    if (fv > peak) peak = fv;
  }

  if (peak > 0.98) {
    const scale = 0.95 / peak;
    for (let i = 0; i < mono.length; i++) {
      mono[i] *= scale;
    }
  }

  return mono;
}

/**
 * Builds a mono mix AudioBuffer from all active stems in a SeparatedTrack.
 */
export function buildCombinedTrackBuffer(
  track: SeparatedTrack,
  ctx: AudioContext
): AudioBuffer {
  const firstStem =
    track.activeStems
      .map((id) => track.stems[id])
      .find((b): b is AudioBuffer => Boolean(b)) ??
    Object.values(track.stems).find((b): b is AudioBuffer => Boolean(b));

  if (!firstStem) {
    return ctx.createBuffer(1, track.sampleRate, track.sampleRate);
  }

  const len = firstStem.length;
  const mix = ctx.createBuffer(1, len, firstStem.sampleRate);
  const out = mix.getChannelData(0);
  const count = Math.max(1, track.activeStems.length);

  for (const id of track.activeStems) {
    const buf = track.stems[id];
    if (!buf) continue;
    const ch0 = buf.getChannelData(0);
    const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : ch0;
    const limit = Math.min(len, buf.length);
    for (let i = 0; i < limit; i++) {
      out[i] += 0.5 * (ch0[i] + ch1[i]);
    }
  }

  let peak = 0;
  for (let i = 0; i < len; i++) {
    out[i] /= Math.sqrt(count);
    const a = Math.abs(out[i]);
    if (a > peak) peak = a;
  }
  if (peak > 0.98) {
    const scale = 0.95 / peak;
    for (let i = 0; i < len; i++) out[i] *= scale;
  }
  return mix;
}

function getPitchBoundsForProfile(
  profile: ResolvedProfile,
  tuningId?: GuitarTuningId
): [number, number] {
  if (profile === 'bass-mono') {
    const min = tuningId === 'bass-5' ? 23 : 28;
    return [min, 67]; // B0/E1 to G4
  }
  if (profile === 'guitar-lead') {
    return [43, 88]; // G2 to E6 (focused on lead melodies & solos, cuts low chugging rumble)
  }
  if (profile === 'guitar-distorted' || profile === 'guitar-clean') {
    const min = tuningId === 'drop-d' ? 38 : tuningId === 'eb-standard' ? 39 : 40;
    return [min, 86]; // E2/D2 to D6
  }
  if (profile === 'vocals-mono') {
    return [45, 84]; // A2 to C6
  }
  return [21, 103]; // A0 to G7
}

/**
 * Spotify Basic Pitch `getInferredOnsets`: enriches model onsets with positive frame diffs
 * so soft/legato vocal and sustained guitar notes are not missed.
 */
function buildInferredOnsets(
  noteFrames: Float32Array,
  onsetFrames: Float32Array,
  totalFrames: number,
  diffWeight = 0.85
): Float32Array {
  const numPitches = 88;
  const inferred = new Float32Array(totalFrames * numPitches);

  let maxOnset = 0;
  let maxDiff = 0;

  const diffs = new Float32Array(totalFrames * numPitches);
  for (let f = 2; f < totalFrames; f++) {
    for (let p = 0; p < numPitches; p++) {
      const idx = f * numPitches + p;
      const ov = onsetFrames[idx];
      if (ov > maxOnset) maxOnset = ov;

      const cur = noteFrames[idx];
      const prev1 = noteFrames[(f - 1) * numPitches + p];
      const prev2 = noteFrames[(f - 2) * numPitches + p];
      const d = Math.max(0, cur - Math.min(prev1, prev2));
      diffs[idx] = d;
      if (d > maxDiff) maxDiff = d;
    }
  }

  const diffScale = maxDiff > 1e-5 ? (maxOnset * diffWeight) / maxDiff : 0;
  for (let i = 0; i < inferred.length; i++) {
    inferred[i] = Math.max(onsetFrames[i], diffs[i] * diffScale);
  }
  return inferred;
}

/**
 * Enforces clean monophonic melodic line (for Bass / Vocals) by keeping the strongest fundamental
 * note at any instant and trimming overlapping tails cleanly.
 */
function enforceMonophonicNotes(notes: TranscribedNote[]): TranscribedNote[] {
  if (notes.length <= 1) return notes;
  const sorted = [...notes].sort((a, b) => a.startSec - b.startSec || b.confidence - a.confidence);
  const kept: TranscribedNote[] = [];

  for (const n of sorted) {
    // Check if an already kept note starts within 55ms — keep only the stronger fundamental
    const simultaneousIdx = kept.findIndex((k) => Math.abs(k.startSec - n.startSec) < 0.055);
    if (simultaneousIdx >= 0) {
      const existing = kept[simultaneousIdx];
      // Prefer lower fundamental when confidence is close (avoids 2nd harmonic jumping up an octave)
      const isOctaveUp = n.midi === existing.midi + 12;
      const nScore = isOctaveUp ? n.confidence * 0.8 : n.confidence;
      if (nScore > existing.confidence) {
        kept[simultaneousIdx] = n;
      }
      continue;
    }

    // Merge micro-stutter on exact same pitch separated by <45ms (common in vocal vibrato)
    const prev = kept[kept.length - 1];
    if (prev && prev.midi === n.midi && n.startSec - (prev.startSec + prev.durationSec) < 0.045) {
      prev.durationSec = Math.min(4.0, n.startSec + n.durationSec - prev.startSec);
      prev.confidence = Math.max(prev.confidence, n.confidence);
      continue;
    }

    // Trim previous note's tail if it overlaps into the new note's attack
    if (prev && prev.startSec + prev.durationSec > n.startSec) {
      prev.durationSec = Math.max(0.05, n.startSec - prev.startSec);
    }

    kept.push({ ...n });
  }

  return kept;
}

/**
 * Extracts a clean single-voice Lead Guitar melody ("skyline") from polyphonic candidates:
 * prioritizes salient upper lead melody register + smooth melodic continuity over low background rhythm chords.
 */
function extractSalientLeadMelody(notes: TranscribedNote[]): TranscribedNote[] {
  if (notes.length <= 1) return notes;
  const sorted = [...notes].sort((a, b) => a.startSec - b.startSec || b.confidence - a.confidence);

  // Group simultaneous attacks (<= 65ms apart) and pick the single most salient lead melody note
  const groups: TranscribedNote[][] = [];
  let i = 0;
  while (i < sorted.length) {
    const t0 = sorted[i].startSec;
    const grp: TranscribedNote[] = [sorted[i]];
    let j = i + 1;
    while (j < sorted.length && sorted[j].startSec - t0 <= 0.065) {
      grp.push(sorted[j]);
      j += 1;
    }
    groups.push(grp);
    i = j;
  }

  const kept: TranscribedNote[] = [];
  for (const grp of groups) {
    const prev = kept[kept.length - 1];
    let best = grp[0];
    let bestScore = -Infinity;

    for (const cand of grp) {
      // Lead guitar melodies sit prominently in E3–E6 (MIDI 52–88); penalize muddy low rhythm chugs when a higher voice exists
      const leadRegisterBonus = cand.midi >= 52 ? 0.14 : -0.08;
      // Slight preference for the upper melodic voice ("skyline") when confidence is competitive
      const upperVoiceBonus = Math.max(0, Math.min(0.12, (cand.midi - 50) * 0.004));
      // Smooth melodic continuity with the previous lead note (< 10 semitones jump)
      let continuityBonus = 0;
      if (prev && cand.startSec - prev.startSec < 1.2) {
        const jump = Math.abs(cand.midi - prev.midi);
        if (jump <= 7) continuityBonus = 0.09;
        else if (jump <= 12) continuityBonus = 0.03;
        else if (jump > 19) continuityBonus = -0.1;
      }

      const score = cand.confidence + leadRegisterBonus + upperVoiceBonus + continuityBonus;
      if (score > bestScore) {
        bestScore = score;
        best = cand;
      }
    }

    // Merge micro-stutter on exact same pitch (<45ms)
    if (prev && prev.midi === best.midi && best.startSec - (prev.startSec + prev.durationSec) < 0.045) {
      prev.durationSec = Math.min(4.0, best.startSec + best.durationSec - prev.startSec);
      prev.confidence = Math.max(prev.confidence, best.confidence);
      continue;
    }

    // If a lower rhythm note enters while a strong higher lead note is still ringing, skip the background rhythm bleed
    if (
      prev &&
      prev.startSec + prev.durationSec > best.startSec + 0.04 &&
      best.midi < prev.midi - 7 &&
      best.confidence < prev.confidence * 0.92
    ) {
      continue;
    }

    // Trim previous lead note tail cleanly at the next melodic attack
    if (prev && prev.startSec + prev.durationSec > best.startSec) {
      prev.durationSec = Math.max(0.05, best.startSec - prev.startSec);
    }

    kept.push({ ...best });
  }

  return kept;
}

/**
 * Decodes Basic Pitch note & onset probability matrices ([totalFrames, 88]) into discrete notes
 * using Spotify's official `output_to_notes_polyphonic` algorithm:
 *  1) `getInferredOnsets` (n_diff = 2)
 *  2) Backwards onset-seeded tracking with `energy_tol` sustain tolerance
 *  3) Fast indexed `melodia_trick` (tracks remaining sustained peaks forward & backward so legato/arpeggios aren't missed)
 *  4) Adjacent-semitone pitch-bend attenuation, harmonic overtone pruning (+12/+19/+24 st), and mono/lead enforcement.
 */
function decodeBasicPitchFramesToNotes(
  noteFrames: Float32Array,
  onsetFrames: Float32Array,
  totalFrames: number,
  profile: ResolvedProfile,
  tuningId?: GuitarTuningId
): TranscribedNote[] {
  const numPitches = 88;
  const [minMidi, maxMidi] = getPitchBoundsForProfile(profile, tuningId);
  const minPitchIdx = Math.max(0, minMidi - BASIC_PITCH_MIN_MIDI);
  const maxPitchIdx = Math.min(numPitches - 1, maxMidi - BASIC_PITCH_MIN_MIDI);

  const isLead = profile === 'guitar-lead';
  const isDistorted = profile === 'guitar-distorted' || isLead;
  const isMono = profile === 'bass-mono' || profile === 'vocals-mono';

  // Official Spotify `get_inferred_onsets` (gentle weighting on distortion to avoid fuzz double-triggers)
  const enhancedOnsets = buildInferredOnsets(
    noteFrames,
    onsetFrames,
    totalFrames,
    isDistorted ? 0.68 : 0.92
  );

  // Calibrated close to Spotify Basic Pitch official defaults (onset=0.5 / frame=0.3), slightly lower
  // during candidate extraction so the user's real-time Sensitivity slider can dial precision vs recall cleanly
  const onsetThresh = isLead ? 0.34 : isDistorted ? 0.36 : isMono ? 0.32 : 0.30;
  const frameThresh = isLead ? 0.25 : isDistorted ? 0.26 : isMono ? 0.24 : 0.22;
  const melodiaSeedThresh = isDistorted ? 0.33 : 0.28;
  const reArticulateThresh = isDistorted ? 0.50 : 0.44;
  const energyTol = isDistorted ? 7 : 11; // Spotify official energy_tol = 11 frames (~127ms)
  const minNoteFrames = isDistorted || isMono ? 5 : 4; // ~46–58ms
  const maxPolyphony = isMono ? 2 : isDistorted ? 4 : profile === 'piano-poly' ? 7 : 6;

  // Working copy of remaining frame energy within valid instrument pitch bounds
  const remainingEnergy = new Float32Array(totalFrames * numPitches);
  for (let f = 0; f < totalFrames; f++) {
    const rowOff = f * numPitches;
    for (let p = minPitchIdx; p <= maxPitchIdx; p++) {
      remainingEnergy[rowOff + p] = noteFrames[rowOff + p];
    }
  }

  // Zero out tracked note frames and attenuate adjacent semitones where weaker (suppresses vibrato/bend ghosts)
  const consumeEnergyRange = (startF: number, endF: number, p: number) => {
    for (let f = startF; f < endF; f++) {
      const rowOff = f * numPitches;
      const centerVal = noteFrames[rowOff + p];
      remainingEnergy[rowOff + p] = 0;
      if (p - 1 >= minPitchIdx && remainingEnergy[rowOff + p - 1] < centerVal * 0.85) {
        remainingEnergy[rowOff + p - 1] *= 0.25;
      }
      if (p + 1 <= maxPitchIdx && remainingEnergy[rowOff + p + 1] < centerVal * 0.85) {
        remainingEnergy[rowOff + p + 1] *= 0.25;
      }
    }
  };

  const candidates: TranscribedNote[] = [];

  const emitNote = (startFrame: number, endFrame: number, p: number, onsetPeak: number) => {
    const lengthFrames = endFrame - startFrame;
    if (lengthFrames < minNoteFrames) return;

    let peakFrame = 0;
    let sumFrame = 0;
    let maxOnsetInSpan = onsetPeak;
    for (let f = startFrame; f < endFrame; f++) {
      const idx = f * numPitches + p;
      const nv = noteFrames[idx];
      if (nv > peakFrame) peakFrame = nv;
      sumFrame += nv;
      if (f < startFrame + 3) {
        const ov = enhancedOnsets[idx];
        if (ov > maxOnsetInSpan) maxOnsetInSpan = ov;
      }
    }

    const meanFrame = sumFrame / Math.max(1, lengthFrames);
    // Calibrated confidence: genuine notes land in 0.48–0.96, weak bleed ghosts land in 0.22–0.38
    const peakMetric = Math.max(peakFrame, maxOnsetInSpan * 0.92);
    const confidence = Math.min(1, Math.max(0, 0.65 * peakMetric + 0.35 * meanFrame));
    const startSec = basicPitchFrameToSec(startFrame);
    const endSec = basicPitchFrameToSec(endFrame);

    candidates.push({
      id: nextNoteId('bp'),
      midi: BASIC_PITCH_MIN_MIDI + p,
      startSec,
      durationSec: Math.min(4.0, Math.max(0.05, endSec - startSec)),
      velocity: Math.min(1, Math.max(0.28, peakMetric)),
      confidence,
    });
  };

  // PASS 1: Official Spotify backwards onset-seeded note creation
  const onsetPeaks: Array<{ f: number; p: number; val: number }> = [];
  for (let f = 1; f < totalFrames - 1; f++) {
    const prevRow = (f - 1) * numPitches;
    const curRow = f * numPitches;
    const nextRow = (f + 1) * numPitches;
    for (let p = minPitchIdx; p <= maxPitchIdx; p++) {
      const val = enhancedOnsets[curRow + p];
      if (
        val >= onsetThresh &&
        val >= enhancedOnsets[prevRow + p] &&
        val >= enhancedOnsets[nextRow + p]
      ) {
        onsetPeaks.push({ f, p, val });
      }
    }
  }

  // Traverse backwards in time (latest onset to earliest) just like Spotify's `output_to_notes_polyphonic`
  onsetPeaks.sort((a, b) => b.f - a.f || b.val - a.val);

  for (const peak of onsetPeaks) {
    const startFrame = peak.f;
    const p = peak.p;

    // Require non-trivial frame energy at or immediately after the onset
    const initEnergy = Math.max(
      remainingEnergy[startFrame * numPitches + p],
      startFrame + 1 < totalFrames ? remainingEnergy[(startFrame + 1) * numPitches + p] : 0
    );
    if (initEnergy < frameThresh * 0.7) continue;

    let i = startFrame + 1;
    let k = 0;
    while (i < totalFrames && k < energyTol) {
      const idx = i * numPitches + p;
      // Stop cleanly if a strong re-articulated onset occurs on the exact same pitch
      if (
        i - startFrame >= minNoteFrames &&
        onsetFrames[idx] >= reArticulateThresh &&
        onsetFrames[idx] >= onsetFrames[(i - 1) * numPitches + p] &&
        onsetFrames[idx] >= (i + 1 < totalFrames ? onsetFrames[(i + 1) * numPitches + p] : 0)
      ) {
        break;
      }

      if (remainingEnergy[idx] < frameThresh) {
        k += 1;
      } else {
        k = 0;
      }
      i += 1;
    }

    let endFrame = i - k;
    // Trim any trailing frame below frameThresh
    while (endFrame > startFrame + 1 && noteFrames[(endFrame - 1) * numPitches + p] < frameThresh) {
      endFrame -= 1;
    }

    if (endFrame - startFrame >= minNoteFrames) {
      emitNote(startFrame, endFrame, p, peak.val);
      consumeEnergyRange(startFrame, endFrame, p);
    }
  }

  // PASS 2: Official Spotify `melodia_trick` with O(totalFrames) per-row max index (50x faster!)
  // Recovers clean arpeggios, soft sustained chords, and legato melodies whose onset spike was subtle
  const rowMaxVal = new Float32Array(totalFrames);
  const rowMaxPitch = new Int16Array(totalFrames);

  const recomputeRowMax = (f: number) => {
    const rowOff = f * numPitches;
    let bestV = 0;
    let bestP = minPitchIdx;
    for (let p = minPitchIdx; p <= maxPitchIdx; p++) {
      const v = remainingEnergy[rowOff + p];
      if (v > bestV) {
        bestV = v;
        bestP = p;
      }
    }
    rowMaxVal[f] = bestV;
    rowMaxPitch[f] = bestP;
  };

  for (let f = 0; f < totalFrames; f++) {
    recomputeRowMax(f);
  }

  const maxMelodiaIter = Math.min(6000, totalFrames * 2);
  for (let iter = 0; iter < maxMelodiaIter; iter++) {
    let bestVal = 0;
    let bestF = -1;
    for (let f = 0; f < totalFrames; f++) {
      if (rowMaxVal[f] > bestVal) {
        bestVal = rowMaxVal[f];
        bestF = f;
      }
    }
    if (bestF < 0 || bestVal < melodiaSeedThresh) break;

    const p = rowMaxPitch[bestF];
    remainingEnergy[bestF * numPitches + p] = 0;

    // Trace forward from peak
    let i = bestF + 1;
    let k = 0;
    while (i < totalFrames && k < energyTol) {
      const idx = i * numPitches + p;
      if (remainingEnergy[idx] < frameThresh) {
        k += 1;
      } else {
        k = 0;
      }
      i += 1;
    }
    let endFrame = i - k;

    // Trace backward from peak
    let j = bestF - 1;
    let kb = 0;
    while (j >= 0 && kb < energyTol) {
      const idx = j * numPitches + p;
      if (remainingEnergy[idx] < frameThresh) {
        kb += 1;
      } else {
        kb = 0;
      }
      j -= 1;
    }
    let startFrame = j + kb + 1;

    while (startFrame < bestF && noteFrames[startFrame * numPitches + p] < frameThresh) {
      startFrame += 1;
    }
    while (endFrame > bestF + 1 && noteFrames[(endFrame - 1) * numPitches + p] < frameThresh) {
      endFrame -= 1;
    }

    consumeEnergyRange(startFrame, Math.max(startFrame + 1, endFrame), p);
    for (let f = startFrame; f < Math.max(startFrame + 1, endFrame); f++) {
      const mp = rowMaxPitch[f];
      if (mp === p || mp === p - 1 || mp === p + 1) {
        recomputeRowMax(f);
      }
    }

    if (endFrame - startFrame >= minNoteFrames) {
      emitNote(startFrame, endFrame, p, enhancedOnsets[startFrame * numPitches + p]);
    }
  }

  // Merge accidental micro-splits on exact same pitch (<35ms gap without strong re-attack)
  candidates.sort((a, b) => a.midi - b.midi || a.startSec - b.startSec);
  const merged: TranscribedNote[] = [];
  for (const n of candidates) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.midi === n.midi &&
      n.startSec <= prev.startSec + prev.durationSec + 0.032
    ) {
      const newEnd = Math.max(prev.startSec + prev.durationSec, n.startSec + n.durationSec);
      prev.durationSec = Math.min(4.0, newEnd - prev.startSec);
      prev.confidence = Math.max(prev.confidence, n.confidence);
      prev.velocity = Math.max(prev.velocity, n.velocity);
      continue;
    }
    merged.push(n);
  }

  // Sort chronologically and prune harmonic overtone ghosts & adjacent semitone smear
  merged.sort((a, b) => a.startSec - b.startSec || b.confidence - a.confidence);
  const pruned: TranscribedNote[] = [];

  for (const n of merged) {
    const concurrent = pruned.filter(
      (other) =>
        other.startSec <= n.startSec + 0.045 &&
        other.startSec + other.durationSec > n.startSec + 0.02
    );

    const isHarmonicOrBleedGhost = concurrent.some((other) => {
      const interval = n.midi - other.midi;
      const closeAttack = Math.abs(other.startSec - n.startSec) < 0.065;
      if (!closeAttack) return false;
      // 2nd harmonic (+12 st): suppress only when notably weaker than fundamental (preserves real power-chord octaves)
      if (interval === 12) {
        return n.confidence < other.confidence * (isDistorted ? 0.78 : 0.66);
      }
      // 3rd (+19 st) & 4th (+24 st) harmonics on distorted guitar
      if (isDistorted && (interval === 19 || interval === 24)) {
        return n.confidence < other.confidence * 0.76;
      }
      // Adjacent semitone bleed (+1 / -1 st) next to a clearly stronger note (common on bends/vibrato/stems)
      if (Math.abs(interval) === 1 && n.confidence < other.confidence * (isDistorted ? 0.8 : 0.72)) {
        return true;
      }
      return false;
    });
    if (isHarmonicOrBleedGhost) continue;

    if (concurrent.length >= maxPolyphony) {
      const weakest = concurrent.reduce((min, item) =>
        item.confidence < min.confidence ? item : min
      );
      if (n.confidence <= weakest.confidence) continue;
    }

    pruned.push(n);
  }

  if (isLead) return extractSalientLeadMelody(pruned);
  return isMono ? enforceMonophonicNotes(pruned) : pruned;
}

/**
 * Runs Spotify Basic Pitch (`nmp.onnx`) with optional Stereo Focus isolation, instrument-specific DSP pre-filtering,
 * exact overlap-trim windowing, and self-verifying note/onset tensor resolution.
 */
async function transcribeWithBasicPitchOnnx(
  buffer: AudioBuffer,
  profile: ResolvedProfile,
  tuningId: GuitarTuningId | undefined,
  stereoFocus: StereoFocusMode = 'full',
  onProgress?: (p: TranscriptionProgress) => void,
  signal?: AbortSignal
): Promise<TranscribedNote[]> {
  const { ort, session } = await getBasicPitchSession(onProgress, signal);
  if (signal?.aborted) throw new DOMException('Trascrizione annullata', 'AbortError');

  const focusTag =
    stereoFocus === 'center'
      ? ' · Focus Centro (Lead)'
      : stereoFocus === 'left'
        ? ' · Focus Sinistra (L)'
        : stereoFocus === 'right'
          ? ' · Focus Destra (R)'
          : '';

  onProgress?.({
    label:
      profile === 'guitar-lead'
        ? `Isolamento Chitarra Lead (145 Hz–4.8 kHz${focusTag})...`
        : profile === 'guitar-distorted'
          ? `Pre-filtro Chitarra Distorta${focusTag}...`
          : profile === 'bass-mono'
            ? 'Pre-filtro EQ Basso (<880 Hz)...'
            : `Preparazione audio 22.05 kHz${focusTag}...`,
    percent: 22,
  });
  const mono = await preprocessBufferForBasicPitch(buffer, profile, stereoFocus);

  const padSamples = BASIC_PITCH_HALF_OVERLAP * BASIC_PITCH_HOP_SAMPLES; // 3840
  const padded = new Float32Array(mono.length + padSamples * 2 + BASIC_PITCH_WINDOW_SAMPLES);
  padded.set(mono, padSamples);

  const numWindows = Math.max(1, Math.ceil(mono.length / BASIC_PITCH_WINDOW_STEP_SAMPLES));
  const totalFrames = numWindows * BASIC_PITCH_USABLE_FRAMES;
  const noteFrames = new Float32Array(totalFrames * 88);
  const onsetFrames = new Float32Array(totalFrames * 88);

  const inputName = session.inputNames[0];
  const windowBuf = new Float32Array(BASIC_PITCH_WINDOW_SAMPLES);

  for (let w = 0; w < numWindows; w++) {
    if (signal?.aborted) throw new DOMException('Trascrizione annullata', 'AbortError');

    const srcOffset = w * BASIC_PITCH_WINDOW_STEP_SAMPLES;
    windowBuf.fill(0);
    const copyLen = Math.min(BASIC_PITCH_WINDOW_SAMPLES, padded.length - srcOffset);
    if (copyLen > 0) {
      windowBuf.set(padded.subarray(srcOffset, srcOffset + copyLen), 0);
    }

    const inputTensor = new ort.Tensor('float32', windowBuf, [
      1,
      BASIC_PITCH_WINDOW_SAMPLES,
      1,
    ]);
    const results = await session.run({ [inputName]: inputTensor });

    // Official ICASSP 2022 TF->ONNX export (`nmp.onnx`) output order:
    //   StatefulPartitionedCall:0 -> [1, 172, 264] contour
    //   StatefulPartitionedCall:1 -> [1, 172, 88]  onset (sparse attacks!)
    //   StatefulPartitionedCall:2 -> [1, 172, 88]  note  (sustained activations!)
    let noteTensor =
      results['note'] ??
      results['notes'] ??
      results['StatefulPartitionedCall:2'] ??
      null;
    let onsetTensor =
      results['onset'] ??
      results['onsets'] ??
      results['StatefulPartitionedCall:1'] ??
      null;

    if (!noteTensor || !onsetTensor) {
      const eightyEightTensors = session.outputNames
        .map((name) => results[name])
        .filter((t) => t && t.dims[t.dims.length - 1] === 88);
      if (eightyEightTensors.length >= 2) {
        onsetTensor = onsetTensor ?? eightyEightTensors[0];
        noteTensor = noteTensor ?? eightyEightTensors[1];
      } else if (eightyEightTensors.length === 1) {
        noteTensor = eightyEightTensors[0];
        onsetTensor = eightyEightTensors[0];
      }
    }

    if (noteTensor && onsetTensor) {
      const nData = noteTensor.data as Float32Array;
      const oData = onsetTensor.data as Float32Array;
      const framesInOut = noteTensor.dims[1] ?? BASIC_PITCH_FRAMES_PER_WINDOW;
      const startTrim = BASIC_PITCH_HALF_OVERLAP;
      const endTrim = Math.min(framesInOut, startTrim + BASIC_PITCH_USABLE_FRAMES);
      const dstBaseFrame = w * BASIC_PITCH_USABLE_FRAMES;

      for (let localF = startTrim; localF < endTrim; localF++) {
        const globalF = dstBaseFrame + (localF - startTrim);
        if (globalF >= totalFrames) break;
        const srcOff = localF * 88;
        const dstOff = globalF * 88;
        noteFrames.set(nData.subarray(srcOff, srcOff + 88), dstOff);
        onsetFrames.set(oData.subarray(srcOff, srcOff + 88), dstOff);
      }
    }

    const pct = 24 + ((w + 1) / numWindows) * 68;
    onProgress?.({
      label: `Analisi AI Basic Pitch (${w + 1}/${numWindows} finestre)...`,
      percent: Math.min(92, pct),
    });

    if (w % 2 === 1) {
      await new Promise<void>((r) => window.setTimeout(r, 0));
    }
  }

  // Statistical sanity check: sustained note activations always have higher global mean than sparse onsets.
  // Protects automatically against any mirror ONNX export whose output tensor order is reversed!
  let noteSum = 0;
  let onsetSum = 0;
  const checkStep = Math.max(1, Math.floor(noteFrames.length / 20_000));
  for (let i = 0; i < noteFrames.length; i += checkStep) {
    noteSum += noteFrames[i];
    onsetSum += onsetFrames[i];
  }
  const finalNotes = onsetSum > noteSum * 1.15 ? onsetFrames : noteFrames;
  const finalOnsets = onsetSum > noteSum * 1.15 ? noteFrames : onsetFrames;

  onProgress?.({ label: 'Decodifica note e ottimizzazione Viterbi tablatura...', percent: 95 });
  const raw = decodeBasicPitchFramesToNotes(
    finalNotes,
    finalOnsets,
    totalFrames,
    profile,
    tuningId
  );
  return raw.filter((n) => n.startSec < buffer.duration);
}

/**
 * Lightweight 100% offline DSP autocorrelation/pitch fallback (used only if Basic Pitch ONNX is unreachable).
 */
async function transcribeWithDspFallback(
  buffer: AudioBuffer,
  profile: ResolvedProfile,
  tuningId: GuitarTuningId | undefined,
  stereoFocus: StereoFocusMode = 'full',
  onProgress?: (p: TranscriptionProgress) => void
): Promise<TranscribedNote[]> {
  onProgress?.({ label: 'Analisi intonazione DSP offline...', percent: 30 });
  const sr = BASIC_PITCH_SAMPLE_RATE;
  const mono = await preprocessBufferForBasicPitch(buffer, profile, stereoFocus);
  const [minMidi, maxMidi] = getPitchBoundsForProfile(profile, tuningId);
  const hop = 512;
  const winSize = 2048;
  const frameSec = hop / sr;
  const totalFrames = Math.max(1, Math.floor((mono.length - winSize) / hop));
  const minLag = Math.max(16, Math.floor(sr / (440 * Math.pow(2, (maxMidi - 69) / 12))));
  const maxLag = Math.min(
    winSize / 2 - 2,
    Math.ceil(sr / (440 * Math.pow(2, (minMidi - 69) / 12)))
  );

  const rawNotes: TranscribedNote[] = [];
  let activeMidi = -1;
  let activeStart = 0;
  let activePeak = 0;

  for (let f = 0; f < totalFrames; f++) {
    const start = f * hop;
    let rms = 0;
    for (let i = 0; i < winSize; i++) {
      const s = mono[start + i];
      rms += s * s;
    }
    rms = Math.sqrt(rms / winSize);

    let detectedMidi = -1;
    let clarity = 0;

    if (rms > 0.015) {
      let bestLag = -1;
      let bestCorr = 0;
      for (let lag = minLag; lag <= maxLag; lag++) {
        let num = 0;
        let denA = 0;
        let denB = 0;
        for (let i = 0; i < winSize - lag; i += 2) {
          const a = mono[start + i];
          const b = mono[start + i + lag];
          num += a * b;
          denA += a * a;
          denB += b * b;
        }
        const denom = Math.sqrt(denA * denB) + 1e-8;
        const corr = num / denom;
        if (corr > bestCorr) {
          bestCorr = corr;
          bestLag = lag;
        }
      }

      if (bestLag > 0 && bestCorr > 0.62) {
        const freq = sr / bestLag;
        const midi = Math.round(69 + 12 * Math.log2(freq / 440));
        if (midi >= minMidi && midi <= maxMidi) {
          detectedMidi = midi;
          clarity = bestCorr;
        }
      }
    }

    const t = f * frameSec;
    if (detectedMidi !== activeMidi) {
      if (activeMidi >= 0 && t - activeStart >= 0.08) {
        rawNotes.push({
          id: nextNoteId('dsp'),
          midi: activeMidi,
          startSec: activeStart,
          durationSec: Math.min(3.5, t - activeStart),
          velocity: Math.min(1, Math.max(0.3, activePeak)),
          confidence: Math.min(1, activePeak),
        });
      }
      activeMidi = detectedMidi;
      activeStart = t;
      activePeak = clarity;
    } else if (clarity > activePeak) {
      activePeak = clarity;
    }
  }

  return rawNotes;
}

/**
 * 6-Piece Multi-Band / Sub-Stem Drum Onset & Decay Transcriber:
 * Kick, Snare, Tom (165 Hz tonal body), Closed Hi-Hat, Open Hi-Hat (sustained >130ms), and Crash (>240ms + loud).
 */
async function transcribeDrumStem(
  track: SeparatedTrack,
  targetId: StemId,
  onProgress?: (p: TranscriptionProgress) => void
): Promise<TranscribedNote[]> {
  onProgress?.({ label: 'Analisi transienti batteria 6 pezzi (Cassa, Rullante, Tom, Piatti)...', percent: 35 });

  const sr = 22050;
  const hasSubStems = Boolean(track.stems.kick && track.stems.snare && track.stems.hihat);
  const hop = 256;
  const hopSec = hop / sr;

  const extractRmsEnv = (mono: Float32Array): Float32Array => {
    const frames = Math.floor(mono.length / hop);
    const env = new Float32Array(frames);
    for (let f = 0; f < frames; f++) {
      let s = 0;
      const off = f * hop;
      for (let i = 0; i < hop; i++) {
        const v = mono[off + i];
        s += v * v;
      }
      env[f] = Math.sqrt(s / hop);
    }
    return env;
  };

  const measureSustainFrames = (env: Float32Array, peakIdx: number, maxLook: number): number => {
    const peakVal = env[peakIdx] || 1e-6;
    const thresh = peakVal * 0.28;
    let count = 0;
    for (let k = peakIdx + 1; k < Math.min(env.length, peakIdx + maxLook); k++) {
      if (env[k] >= thresh) count += 1;
      else break;
    }
    return count;
  };

  const detectBandPeaks = (
    env: Float32Array,
    piece: DrumPiece,
    minSpacingSec: number,
    thresholdFactor: number,
    classifyCymbalDecay = false
  ): TranscribedNote[] => {
    const n = env.length;
    if (n < 6) return [];

    const win = 16;
    let globalMax = 0;
    for (let i = 0; i < n; i++) if (env[i] > globalMax) globalMax = env[i];
    if (globalMax < 1e-4) return [];

    const flux = new Float32Array(n);
    for (let i = 1; i < n; i++) {
      flux[i] = Math.max(0, env[i] - env[i - 1] * 0.85);
    }

    let fluxMax = 0;
    for (let i = 0; i < n; i++) if (flux[i] > fluxMax) fluxMax = flux[i];
    if (fluxMax < 1e-4) return [];

    const hits: TranscribedNote[] = [];
    let lastHitSec = -1;

    for (let i = 2; i < n - 2; i++) {
      const val = flux[i];
      if (val < flux[i - 1] || val < flux[i + 1]) continue;

      let localSum = 0;
      let localCount = 0;
      for (let j = Math.max(0, i - win); j <= Math.min(n - 1, i + win); j++) {
        localSum += flux[j];
        localCount += 1;
      }
      const localMean = localSum / Math.max(1, localCount);
      const normStrength = val / fluxMax;
      const ratio = val / (localMean + fluxMax * 0.04);

      if (ratio >= thresholdFactor && normStrength >= 0.08) {
        const sec = i * hopSec;
        if (sec - lastHitSec < minSpacingSec) continue;
        lastHitSec = sec;

        let resolvedPiece: DrumPiece = piece;
        if (classifyCymbalDecay) {
          const sustainFrames = measureSustainFrames(env, i, 32);
          const sustainSec = sustainFrames * hopSec;
          if (normStrength > 0.78 && sustainSec >= 0.18) {
            resolvedPiece = 'crash';
          } else if (sustainSec >= 0.12) {
            resolvedPiece = 'openhat';
          } else {
            resolvedPiece = 'hihat';
          }
        }

        const conf = Math.min(
          1,
          Math.max(0.25, normStrength * 0.65 + Math.min(1, ratio / 4.2) * 0.35)
        );
        const meta = DRUM_PIECE_META[resolvedPiece];
        hits.push({
          id: nextNoteId('drm'),
          midi: meta.midi,
          drumPiece: resolvedPiece,
          startSec: sec,
          durationSec: 0.12,
          velocity: Math.min(1, Math.max(0.35, normStrength)),
          confidence: conf,
        });
      }
    }
    return hits;
  };

  const filterBufferMono = async (
    buf: AudioBuffer,
    filterType: BiquadFilterType,
    freq: number,
    q = 1.0
  ): Promise<Float32Array> => {
    const outLen = Math.max(1, Math.ceil(buf.duration * sr));
    const off = new OfflineAudioContext(1, outLen, sr);
    const src = off.createBufferSource();
    src.buffer = buf;
    const flt = off.createBiquadFilter();
    flt.type = filterType;
    flt.frequency.value = freq;
    flt.Q.value = q;
    src.connect(flt);
    flt.connect(off.destination);
    src.start(0);
    const rendered = await off.startRendering();
    return rendered.getChannelData(0);
  };

  const allHits: TranscribedNote[] = [];

  if (targetId === 'kick' && track.stems.kick) {
    const env = extractRmsEnv(await resampleBufferToMono(track.stems.kick, sr));
    allHits.push(...detectBandPeaks(env, 'kick', 0.1, 1.55));
  } else if (targetId === 'snare' && track.stems.snare) {
    const env = extractRmsEnv(await resampleBufferToMono(track.stems.snare, sr));
    allHits.push(...detectBandPeaks(env, 'snare', 0.1, 1.6));
  } else if (targetId === 'hihat' && track.stems.hihat) {
    const env = extractRmsEnv(await resampleBufferToMono(track.stems.hihat, sr));
    allHits.push(...detectBandPeaks(env, 'hihat', 0.08, 1.45, true));
  } else if (hasSubStems && targetId === 'drums') {
    const [kickMono, snareMono, cymMono] = await Promise.all([
      resampleBufferToMono(track.stems.kick!, sr),
      resampleBufferToMono(track.stems.snare!, sr),
      resampleBufferToMono(track.stems.hihat!, sr),
    ]);
    onProgress?.({ label: 'Classificazione Cassa, Rullante, Hi-Hat e Crash...', percent: 72 });
    allHits.push(...detectBandPeaks(extractRmsEnv(kickMono), 'kick', 0.1, 1.55));
    allHits.push(...detectBandPeaks(extractRmsEnv(snareMono), 'snare', 0.11, 1.65));
    allHits.push(...detectBandPeaks(extractRmsEnv(cymMono), 'hihat', 0.08, 1.45, true));
  } else {
    const drumBuf = track.stems.drums ?? track.stems[targetId];
    if (!drumBuf) return [];
    const [lowMono, tomMono, snareSnapMono, highMono] = await Promise.all([
      filterBufferMono(drumBuf, 'lowpass', 115, 0.9),
      filterBufferMono(drumBuf, 'bandpass', 165, 2.2),
      filterBufferMono(drumBuf, 'bandpass', 950, 1.1),
      filterBufferMono(drumBuf, 'highpass', 5800, 0.8),
    ]);
    onProgress?.({ label: 'Classificazione 6 pezzi batteria...', percent: 75 });
    const kickHits = detectBandPeaks(extractRmsEnv(lowMono), 'kick', 0.1, 1.6);
    const snareHits = detectBandPeaks(extractRmsEnv(snareSnapMono), 'snare', 0.12, 1.85);
    const rawTomHits = detectBandPeaks(extractRmsEnv(tomMono), 'tom', 0.14, 2.05);

    // Keep Tom hits only where neither Kick nor Snare fired within ±45ms (eliminates false tom bleed!)
    const tomHits = rawTomHits.filter(
      (t) =>
        !kickHits.some((k) => Math.abs(k.startSec - t.startSec) < 0.045) &&
        !snareHits.some((s) => Math.abs(s.startSec - t.startSec) < 0.045)
    );
    const cymHits = detectBandPeaks(extractRmsEnv(highMono), 'hihat', 0.08, 1.5, true);

    allHits.push(...kickHits, ...snareHits, ...tomHits, ...cymHits);
  }

  allHits.sort((a, b) => a.startSec - b.startSec);
  onProgress?.({ label: 'Trascrizione batteria completata', percent: 100 });
  return allHits;
}

interface TabStateCandidate {
  assignments: Array<{ string: number; fret: number; midi: number }>;
  anchorFret: number;
  avgString: number;
  intrinsicCost: number;
}

/**
 * Generates playable candidate (string, fret) fingerings for a single note or simultaneous chord.
 */
function buildChordFingeringCandidates(
  chord: TranscribedNote[],
  openMidi: number[],
  maxFret: number,
  zoneSpec: { centerFret: number; minFret: number; maxFret: number }
): TabStateCandidate[] {
  const lowestOpen = openMidi[openMidi.length - 1];
  const highestPossible = openMidi[0] + maxFret;
  const clampedNotes = chord.map((n) => {
    let m = n.midi;
    while (m < lowestOpen) m += 12;
    while (m > highestPossible) m -= 12;
    return m;
  });

  // Single note: every valid (string, fret) pair on the fretboard
  if (clampedNotes.length === 1) {
    const midi = clampedNotes[0];
    const out: TabStateCandidate[] = [];
    for (let sIdx = 0; sIdx < openMidi.length; sIdx++) {
      const fret = midi - openMidi[sIdx];
      if (fret < 0 || fret > maxFret) continue;
      const stringNum = sIdx + 1;

      const outsideZonePenalty =
        fret === 0
          ? zoneSpec.minFret > 0
            ? 3.2
            : 0.4
          : fret < zoneSpec.minFret
            ? (zoneSpec.minFret - fret) * 2.2
            : fret > zoneSpec.maxFret
              ? (fret - zoneSpec.maxFret) * 2.2
              : Math.abs(fret - zoneSpec.centerFret) * 0.25;

      const highFretPenalty = fret > 15 ? (fret - 15) * 0.7 : 0;
      out.push({
        assignments: [{ string: stringNum, fret, midi }],
        anchorFret: fret === 0 ? Math.min(3, zoneSpec.centerFret) : fret,
        avgString: stringNum,
        intrinsicCost: outsideZonePenalty + highFretPenalty + fret * 0.04,
      });
    }
    return out.length > 0
      ? out
      : [
          {
            assignments: [{ string: 1, fret: 0, midi: clampedNotes[0] }],
            anchorFret: 0,
            avgString: 1,
            intrinsicCost: 10,
          },
        ];
  }

  // Multi-note chord (up to 6 notes): search up to 14 compact playable fingerings across fretboard anchors
  const perNoteOpts: Array<Array<{ string: number; fret: number; midi: number }>> =
    clampedNotes.map((midi) => {
      const list: Array<{ string: number; fret: number; midi: number }> = [];
      for (let sIdx = 0; sIdx < openMidi.length; sIdx++) {
        const fret = midi - openMidi[sIdx];
        if (fret >= 0 && fret <= maxFret) {
          list.push({ string: sIdx + 1, fret, midi });
        }
      }
      return list;
    });

  const candidates: TabStateCandidate[] = [];
  const usedStrings = new Set<number>();
  const current: Array<{ string: number; fret: number; midi: number }> = [];

  const dfs = (idx: number, minF: number, maxF: number) => {
    if (candidates.length >= 24) return;
    if (idx === perNoteOpts.length) {
      const fretted = current.filter((c) => c.fret > 0);
      const span = fretted.length > 1 ? maxF - minF : 0;
      if (span > 5) return; // unplayable >5-fret hand stretch
      const anchor =
        fretted.length > 0
          ? fretted.reduce((s, c) => s + c.fret, 0) / fretted.length
          : 0;
      const avgStr = current.reduce((s, c) => s + c.string, 0) / current.length;
      const zonePenalty =
        anchor < zoneSpec.minFret
          ? (zoneSpec.minFret - anchor) * 2.0
          : anchor > zoneSpec.maxFret
            ? (anchor - zoneSpec.maxFret) * 2.0
            : Math.abs(anchor - zoneSpec.centerFret) * 0.25;

      candidates.push({
        assignments: current.map((c) => ({ ...c })),
        anchorFret: anchor,
        avgString: avgStr,
        intrinsicCost: zonePenalty + span * 1.1 + anchor * 0.05,
      });
      return;
    }

    for (const opt of perNoteOpts[idx]) {
      if (usedStrings.has(opt.string)) continue;
      const nextMin = opt.fret > 0 ? Math.min(minF, opt.fret) : minF;
      const nextMax = opt.fret > 0 ? Math.max(maxF, opt.fret) : maxF;
      if (nextMax >= 0 && nextMin <= maxFret && nextMax - nextMin > 5) continue;

      usedStrings.add(opt.string);
      current.push(opt);
      dfs(idx + 1, nextMin, nextMax);
      current.pop();
      usedStrings.delete(opt.string);
    }
  };

  dfs(0, maxFret + 1, -1);

  if (candidates.length > 0) {
    candidates.sort((a, b) => a.intrinsicCost - b.intrinsicCost);
    return candidates.slice(0, 10);
  }

  // Fallback greedy assignment if chord has >6 notes or extreme spread
  const fallbackUsed = new Set<number>();
  const fallbackAssign: Array<{ string: number; fret: number; midi: number }> = [];
  for (let idx = 0; idx < perNoteOpts.length; idx++) {
    const pick =
      perNoteOpts[idx].find((o) => !fallbackUsed.has(o.string)) ??
      perNoteOpts[idx][0] ?? { string: 1, fret: 0, midi: clampedNotes[idx] };
    fallbackUsed.add(pick.string);
    fallbackAssign.push(pick);
  }
  return [
    {
      assignments: fallbackAssign,
      anchorFret:
        fallbackAssign.reduce((s, a) => s + a.fret, 0) / Math.max(1, fallbackAssign.length),
      avgString:
        fallbackAssign.reduce((s, a) => s + a.string, 0) / Math.max(1, fallbackAssign.length),
      intrinsicCost: 6,
    },
  ];
}

/**
 * Viterbi Dynamic Programming Guitar / Bass Tablature Solver
 * Globally minimizes left-hand position shifts, awkward string jumps, and unplayable stretches
 * across the entire phrase while respecting the user's preferred fretboard zone!
 */
export function assignErgonomicTabPositions(
  notes: TranscribedNote[],
  tuningId: GuitarTuningId,
  zone: FretboardZone = 'auto'
): TranscribedNote[] {
  if (notes.length === 0) return [];
  const tuning = GUITAR_TUNINGS[tuningId];
  const openMidi = tuning.openMidi;
  const maxFret = tuning.maxFret;
  const zoneSpec =
    FRETBOARD_ZONE_OPTIONS.find((z) => z.id === zone) ?? FRETBOARD_ZONE_OPTIONS[0];

  const sorted = [...notes].sort((a, b) => a.startSec - b.startSec || a.midi - b.midi);

  // Group simultaneous notes (<= 40ms apart) into chord events
  const events: TranscribedNote[][] = [];
  let i = 0;
  while (i < sorted.length) {
    const groupStart = sorted[i].startSec;
    const group: TranscribedNote[] = [sorted[i]];
    let j = i + 1;
    while (j < sorted.length && sorted[j].startSec - groupStart <= 0.04) {
      group.push(sorted[j]);
      j += 1;
    }
    events.push(group);
    i = j;
  }

  const allCandidates: TabStateCandidate[][] = events.map((ev) =>
    buildChordFingeringCandidates(ev, openMidi, maxFret, zoneSpec)
  );

  // Forward Viterbi pass
  const dpCosts: number[][] = allCandidates.map((cands) => new Array(cands.length).fill(Infinity));
  const backPtr: number[][] = allCandidates.map((cands) => new Array(cands.length).fill(0));

  for (let s = 0; s < allCandidates[0].length; s++) {
    dpCosts[0][s] = allCandidates[0][s].intrinsicCost;
  }

  for (let t = 1; t < events.length; t++) {
    const prevTime = events[t - 1][0].startSec;
    const curTime = events[t][0].startSec;
    // Long pauses (>0.9s) allow freer hand repositioning
    const shiftWeight = curTime - prevTime > 0.9 ? 0.35 : 1.0;

    const prevCands = allCandidates[t - 1];
    const curCands = allCandidates[t];

    for (let c = 0; c < curCands.length; c++) {
      let bestCost = Infinity;
      let bestPrev = 0;

      for (let p = 0; p < prevCands.length; p++) {
        const fretShift = Math.abs(curCands[c].anchorFret - prevCands[p].anchorFret);
        const stringJump = Math.abs(curCands[c].avgString - prevCands[p].avgString);
        const transCost = (fretShift * 1.15 + stringJump * 0.35) * shiftWeight;
        const total = dpCosts[t - 1][p] + transCost + curCands[c].intrinsicCost;
        if (total < bestCost) {
          bestCost = total;
          bestPrev = p;
        }
      }

      dpCosts[t][c] = bestCost;
      backPtr[t][c] = bestPrev;
    }
  }

  // Backtrack optimal state sequence
  const chosenIdx = new Array<number>(events.length).fill(0);
  let lastBest = 0;
  let lastMin = Infinity;
  const lastRow = dpCosts[events.length - 1];
  for (let c = 0; c < lastRow.length; c++) {
    if (lastRow[c] < lastMin) {
      lastMin = lastRow[c];
      lastBest = c;
    }
  }
  chosenIdx[events.length - 1] = lastBest;
  for (let t = events.length - 1; t > 0; t--) {
    chosenIdx[t - 1] = backPtr[t][chosenIdx[t]];
  }

  // Map chosen (string, fret) back onto TranscribedNote[]
  const result: TranscribedNote[] = [];
  for (let t = 0; t < events.length; t++) {
    const ev = events[t];
    const state = allCandidates[t][chosenIdx[t]];
    for (let k = 0; k < ev.length; k++) {
      const assign = state.assignments[k] ?? state.assignments[0];
      result.push({
        ...ev[k],
        midi: assign.midi,
        string: assign.string,
        fret: assign.fret,
      });
    }
  }

  return result;
}

/**
 * Moves a guitar/bass tab note onto an adjacent string (-1 = thinner string, +1 = thicker string)
 * while keeping the exact same musical pitch!
 */
export function moveNoteToAdjacentString(
  note: TranscribedNote,
  deltaString: -1 | 1,
  tuningId: GuitarTuningId
): TranscribedNote {
  const tuning = GUITAR_TUNINGS[tuningId];
  const currentString = note.string ?? 1;
  let candidateString = currentString + deltaString;

  while (candidateString >= 1 && candidateString <= tuning.openMidi.length) {
    const newFret = note.midi - tuning.openMidi[candidateString - 1];
    if (newFret >= 0 && newFret <= tuning.maxFret) {
      return { ...note, string: candidateString, fret: newFret };
    }
    candidateString += deltaString;
  }
  return note;
}

/**
 * Filters raw candidate notes by real-time sensitivity (0.25..0.85) and assigns Viterbi ergonomic tab positions.
 */
export function filterNotesBySensitivity(
  rawCandidates: TranscribedNote[],
  sensitivity: number,
  instrument: InstrumentProfile,
  tuningId: GuitarTuningId,
  zone: FretboardZone = 'auto'
): TranscribedNote[] {
  // Calibrated to official Basic Pitch note confidence distribution (default 0.55 -> cutoff ~0.41)
  const cutoff = Math.max(0.18, Math.min(0.82, 0.86 - sensitivity * 0.82));
  const filtered = rawCandidates
    .filter((n) => n.confidence >= cutoff)
    .map((n) => ({ ...n }));

  if (instrument === 'guitar' || instrument === 'bass') {
    return assignErgonomicTabPositions(filtered, tuningId, zone);
  }
  return filtered;
}

/**
 * Main entry point: transcribes either a single stem or the combined mix into a TranscribedTrackData object.
 */
export async function transcribeStemToTrack(params: {
  track: SeparatedTrack;
  targetId: StemId | 'mix';
  label: string;
  color: string;
  ctx: AudioContext;
  sensitivity: number;
  tuningId?: GuitarTuningId;
  styleProfile?: TranscriptionStyleProfile;
  stereoFocus?: StereoFocusMode;
  fretboardZone?: FretboardZone;
  onProgress?: (p: TranscriptionProgress) => void;
  signal?: AbortSignal;
}): Promise<TranscribedTrackData> {
  const {
    track,
    targetId,
    label,
    color,
    ctx,
    sensitivity,
    styleProfile = 'auto',
    stereoFocus = 'full',
    fretboardZone = 'auto',
    onProgress,
    signal,
  } = params;
  const instrument: InstrumentProfile =
    targetId === 'mix' ? 'piano' : stemIdToInstrument(targetId);
  const tuningId = params.tuningId ?? defaultTuningForInstrument(instrument);

  if (instrument === 'drums' && targetId !== 'mix') {
    const raw = await transcribeDrumStem(track, targetId, onProgress);
    const filtered = filterNotesBySensitivity(raw, sensitivity, instrument, tuningId, fretboardZone);
    return {
      id: targetId,
      label,
      color,
      instrument,
      engineUsed: 'drum-onset-dsp',
      styleProfile,
      stereoFocus,
      fretboardZone,
      tuningId,
      notes: filtered,
      rawCandidateNotes: raw,
    };
  }

  const audioBuffer =
    targetId === 'mix'
      ? buildCombinedTrackBuffer(track, ctx)
      : track.stems[targetId];

  if (!audioBuffer) {
    throw new Error(`Audio non disponibile per la traccia ${label}.`);
  }

  const resolvedProfile = resolveEffectiveProfile(instrument, styleProfile, audioBuffer, targetId);
  let rawCandidates: TranscribedNote[];
  let engineUsed: TranscribedTrackData['engineUsed'] = 'basic-pitch-onnx';

  try {
    rawCandidates = await transcribeWithBasicPitchOnnx(
      audioBuffer,
      resolvedProfile,
      tuningId,
      stereoFocus,
      onProgress,
      signal
    );
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    console.warn('[StemForge Transcription] Basic Pitch ONNX non disponibile, uso fallback DSP:', err);
    engineUsed = 'polyphonic-dsp';
    rawCandidates = await transcribeWithDspFallback(
      audioBuffer,
      resolvedProfile,
      tuningId,
      stereoFocus,
      onProgress
    );
  }

  const filtered = filterNotesBySensitivity(
    rawCandidates,
    sensitivity,
    instrument,
    tuningId,
    fretboardZone
  );
  onProgress?.({ label: `Trascrizione ${label} completata`, percent: 100 });

  return {
    id: targetId,
    label,
    color,
    instrument,
    engineUsed,
    styleProfile: resolvedProfile,
    stereoFocus,
    fretboardZone,
    tuningId,
    notes: filtered,
    rawCandidateNotes: rawCandidates,
  };
}

const DETTATO_TRACK_COLORS = [
  '#F59E0B', // Guitar / Lead amber
  '#E85D2A', // Distortion orange
  '#38BDF8', // Clean / Keys sky
  '#10B981', // Bass emerald
  '#A78BFA', // Synth / Strings violet
  '#F43F5E', // Drums rose
];

function mapGmProgramToInstrument(
  program: number,
  isDrum: boolean,
  name: string,
  fallback: InstrumentProfile
): InstrumentProfile {
  if (isDrum) return 'drums';
  const lower = name.toLowerCase();
  if (lower.includes('guitar') || (program >= 24 && program <= 31)) return 'guitar';
  if (lower.includes('bass') || (program >= 32 && program <= 39)) return 'bass';
  if (
    lower.includes('piano') ||
    lower.includes('organ') ||
    lower.includes('keys') ||
    (program >= 0 && program <= 23)
  ) {
    return 'piano';
  }
  if (lower.includes('voice') || lower.includes('vocal') || lower.includes('choir') || (program >= 52 && program <= 55)) {
    return 'vocals';
  }
  return fallback === 'drums' ? 'other' : fallback;
}

function mapGmDrumMidiToPiece(midi: number): DrumPiece {
  if (midi === 35 || midi === 36) return 'kick';
  if (midi === 37 || midi === 38 || midi === 40) return 'snare';
  if (midi === 42 || midi === 44) return 'hihat';
  if (midi === 46) return 'openhat';
  if (midi === 41 || midi === 43 || midi === 45 || midi === 47 || midi === 48 || midi === 50) {
    return 'tom';
  }
  return 'crash';
}

/**
 * Runs SOTA `kobimusic/dettato` (Apache-2.0) on the user's local PC AI server,
 * optionally applying spectral Stereo Focus (Centro Lead / Sinistra / Destra) first,
 * and returns ALL separated neural sub-tracks (e.g. Distortion Guitar, Clean Guitar, Bass, Drums)
 * ready for VexFlow engraving, Viterbi tablature, and live editing!
 */
export async function transcribeWithLocalDettato(params: {
  track: SeparatedTrack;
  targetId: StemId | 'mix';
  label: string;
  color: string;
  ctx: AudioContext;
  serverUrl?: string;
  apiKey?: string;
  localEngine?: LocalTranscriptionEngineId;
  sensitivity: number;
  styleProfile?: TranscriptionStyleProfile;
  stereoFocus?: StereoFocusMode;
  fretboardZone?: FretboardZone;
  onProgress?: (p: TranscriptionProgress) => void;
  signal?: AbortSignal;
}): Promise<TranscribedTrackData[]> {
  const {
    track,
    targetId,
    label,
    color,
    ctx,
    serverUrl,
    apiKey,
    localEngine = 'auto',
    sensitivity,
    styleProfile = 'auto',
    stereoFocus = 'full',
    fretboardZone = 'auto',
    onProgress,
    signal,
  } = params;

  const baseBuffer =
    targetId === 'mix'
      ? buildCombinedTrackBuffer(track, ctx)
      : track.stems[targetId];

  if (!baseBuffer) {
    throw new Error(`Audio non disponibile per la traccia ${label}.`);
  }

  let audioToSend = baseBuffer;
  if (stereoFocus !== 'full' && baseBuffer.numberOfChannels > 1) {
    onProgress?.({
      label:
        stereoFocus === 'center'
          ? 'Pre-isolamento spettrale Centro (Lead) prima dell’AI...'
          : stereoFocus === 'left'
            ? 'Pre-isolamento spettrale Sinistra (L) prima dell’AI...'
            : 'Pre-isolamento spettrale Destra (R) prima dell’AI...',
      percent: 5,
    });
    audioToSend = await extractStereoFocusAudioBuffer(
      baseBuffer,
      stereoFocus,
      Math.min(baseBuffer.sampleRate, 44100)
    );
  }

  const fallbackInst: InstrumentProfile =
    targetId === 'mix' ? 'guitar' : stemIdToInstrument(targetId);

  const response = await transcribeAudioOnLocalServer({
    serverUrl,
    apiKey,
    audioBuffer: audioToSend,
    engine: localEngine,
    onProgress,
    signal,
  });

  const engineUsedTag: TranscribedTrackData['engineUsed'] =
    response.engine === 'yourmt3'
      ? 'yourmt3-local'
      : response.engine === 'mr_mt3'
        ? 'mr-mt3-local'
        : 'dettato-local';
  const engineDisplayName =
    response.engine === 'yourmt3'
      ? 'YourMT3+'
      : response.engine === 'mr_mt3'
        ? 'MR-MT3'
        : 'Dettato AI';

  if (!response.tracks || response.tracks.length === 0) {
    return [
      {
        id: targetId === 'mix' ? `${response.engine}-mix` : `${targetId}-${response.engine}`,
        label: `${label} (${engineDisplayName})`,
        color,
        instrument: fallbackInst,
        engineUsed: engineUsedTag,
        styleProfile,
        stereoFocus,
        fretboardZone,
        tuningId: defaultTuningForInstrument(fallbackInst),
        notes: [],
        rawCandidateNotes: [],
      },
    ];
  }

  const out: TranscribedTrackData[] = response.tracks.map((tr, idx) => {
    const inst = mapGmProgramToInstrument(tr.program, tr.isDrum, tr.name, fallbackInst);
    const tuningId = defaultTuningForInstrument(inst);

    let rawNotes: TranscribedNote[] = tr.notes.map((n) => {
      if (inst === 'drums') {
        const piece = mapGmDrumMidiToPiece(n.midi);
        return {
          id: nextNoteId('ai'),
          midi: DRUM_PIECE_META[piece].midi,
          drumPiece: piece,
          startSec: n.startSec,
          durationSec: n.durationSec,
          velocity: n.velocity,
          confidence: n.confidence,
        };
      }
      return {
        id: nextNoteId('ai'),
        midi: n.midi,
        startSec: n.startSec,
        durationSec: n.durationSec,
        velocity: n.velocity,
        confidence: n.confidence,
      };
    });

    if (inst === 'guitar' && styleProfile === 'guitar-lead') {
      rawNotes = extractSalientLeadMelody(rawNotes);
    } else if (inst === 'bass' && styleProfile === 'bass-mono') {
      rawNotes = enforceMonophonicNotes(rawNotes);
    } else if (inst === 'vocals' && styleProfile === 'vocals-mono') {
      rawNotes = enforceMonophonicNotes(rawNotes);
    }

    const filtered = filterNotesBySensitivity(rawNotes, sensitivity, inst, tuningId, fretboardZone);
    const trackColor =
      response.tracks.length === 1
        ? color
        : DETTATO_TRACK_COLORS[idx % DETTATO_TRACK_COLORS.length];

    const cleanLabel =
      response.tracks.length === 1
        ? `${label} · ${tr.name}`
        : tr.name;

    return {
      id: `${response.engine}-${targetId}-${idx}`,
      label: cleanLabel,
      color: trackColor,
      instrument: inst,
      engineUsed: engineUsedTag,
      styleProfile,
      stereoFocus,
      fretboardZone,
      tuningId,
      notes: filtered,
      rawCandidateNotes: rawNotes,
    };
  });

  onProgress?.({
    label: `${engineDisplayName} completato (${out.length} ${out.length === 1 ? 'traccia' : 'tracce'} in ${response.elapsedSec}s)`,
    percent: 100,
  });

  return out;
}
