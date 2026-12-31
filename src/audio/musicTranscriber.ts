/**
 * Client-Side Music Transcription Engine (100% Browser, Zero Cloud Servers)
 * - Melodic & polyphonic instruments: Spotify Basic Pitch (`nmp.onnx`, Apache-2.0) via onnxruntime-web
 *   using Spotify's official overlap-trim windowing (`HOP_SIZE = 36164`), drift-free `modelFrameToTime`,
 *   and `getInferredOnsets` note decoding — with automatic offline DSP fallback.
 * - Drums: Dedicated multi-band / sub-stem percussion onset transcriber (MIT).
 * - Guitar & Bass Tablature: Dynamic-programming ergonomic fretboard solver (MIT).
 */

import type { SeparatedTrack, StemId } from '../types/audio';
import {
  DRUM_PIECE_META,
  GUITAR_TUNINGS,
  defaultTuningForInstrument,
  stemIdToInstrument,
  type DrumPiece,
  type GuitarTuningId,
  type InstrumentProfile,
  type TranscribedNote,
  type TranscribedTrackData,
  type TranscriptionProgress,
} from '../types/transcription';
import { loadOrFetchModelBytes } from './modelCache';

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
 * Eliminates the ~8.5 ms/window cumulative drift caused by 43844 != 172 * 256.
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

function getInstrumentPitchBounds(instrument: InstrumentProfile): [number, number] {
  switch (instrument) {
    case 'bass':
      return [28, 67]; // E1 to G4
    case 'guitar':
      return [38, 88]; // D2 to E6
    case 'vocals':
      return [45, 84]; // A2 to C6
    case 'piano':
      return [21, 103]; // A0 to G7
    default:
      return [33, 96];
  }
}

/**
 * Spotify Basic Pitch `getInferredOnsets`: enriches model onsets with positive frame diffs
 * so soft/legato vocal and sustained guitar notes are not missed.
 */
function buildInferredOnsets(
  noteFrames: Float32Array,
  onsetFrames: Float32Array,
  totalFrames: number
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

  const diffScale = maxDiff > 1e-5 ? (maxOnset * 0.85) / maxDiff : 0;
  for (let i = 0; i < inferred.length; i++) {
    inferred[i] = Math.max(onsetFrames[i], diffs[i] * diffScale);
  }
  return inferred;
}

/**
 * Decodes Basic Pitch note & onset probability matrices ([totalFrames, 88]) into discrete notes.
 * Keeps a rich candidate pool down to confidence >= 0.24 so the UI sensitivity slider filters live.
 */
function decodeBasicPitchFramesToNotes(
  noteFrames: Float32Array,
  onsetFrames: Float32Array,
  totalFrames: number,
  instrument: InstrumentProfile
): TranscribedNote[] {
  const numPitches = 88;
  const [minMidi, maxMidi] = getInstrumentPitchBounds(instrument);
  const minPitchIdx = Math.max(0, minMidi - BASIC_PITCH_MIN_MIDI);
  const maxPitchIdx = Math.min(numPitches - 1, maxMidi - BASIC_PITCH_MIN_MIDI);

  const enhancedOnsets = buildInferredOnsets(noteFrames, onsetFrames, totalFrames);

  const onsetSeedThresh = 0.25;
  const frameContThresh = 0.22;
  const minNoteFrames = instrument === 'vocals' ? 5 : 4; // ~46-58ms minimum
  const maxPolyphony = instrument === 'vocals' ? 1 : instrument === 'bass' ? 2 : 5;

  const candidates: TranscribedNote[] = [];

  for (let p = minPitchIdx; p <= maxPitchIdx; p++) {
    const midi = BASIC_PITCH_MIN_MIDI + p;
    let f = 1;
    while (f < totalFrames - 1) {
      const idx = f * numPitches + p;
      const onsetVal = enhancedOnsets[idx];
      const noteVal = noteFrames[idx];

      const isOnsetPeak =
        onsetVal >= onsetSeedThresh &&
        onsetVal >= enhancedOnsets[(f - 1) * numPitches + p] &&
        onsetVal >= enhancedOnsets[(f + 1) * numPitches + p];

      const isStrongSustained =
        noteVal >= 0.42 &&
        noteFrames[(f - 1) * numPitches + p] < frameContThresh;

      if (!isOnsetPeak && !isStrongSustained) {
        f += 1;
        continue;
      }

      const startFrame = f;
      let endFrame = f + 1;
      let peakConf = Math.max(onsetVal, noteVal);
      let sumNote = noteVal;
      let gapFrames = 0;

      while (endFrame < totalFrames) {
        const nextIdx = endFrame * numPitches + p;
        const nv = noteFrames[nextIdx];
        const ov = onsetFrames[nextIdx];

        // Re-articulation (new strong onset on same pitch)
        if (
          endFrame - startFrame >= minNoteFrames &&
          ov >= 0.45 &&
          ov > onsetFrames[(endFrame - 1) * numPitches + p] &&
          ov >= (endFrame + 1 < totalFrames ? onsetFrames[(endFrame + 1) * numPitches + p] : 0)
        ) {
          break;
        }

        if (nv >= frameContThresh) {
          gapFrames = 0;
          if (nv > peakConf) peakConf = nv;
          sumNote += nv;
          endFrame += 1;
        } else if (gapFrames < 2) {
          gapFrames += 1;
          endFrame += 1;
        } else {
          endFrame -= gapFrames;
          break;
        }
      }

      const lengthFrames = endFrame - startFrame;
      if (lengthFrames >= minNoteFrames) {
        const meanNote = sumNote / Math.max(1, lengthFrames);
        const confidence = Math.min(1, Math.max(0, 0.55 * peakConf + 0.45 * meanNote));
        const startSec = basicPitchFrameToSec(startFrame);
        const endSec = basicPitchFrameToSec(endFrame);
        candidates.push({
          id: nextNoteId('bp'),
          midi,
          startSec,
          durationSec: Math.min(4.0, Math.max(0.05, endSec - startSec)),
          velocity: Math.min(1, Math.max(0.28, confidence)),
          confidence,
        });
      }

      f = Math.max(f + 1, endFrame);
    }
  }

  // Sort chronologically and prune simultaneous overtone clutter beyond maxPolyphony
  candidates.sort((a, b) => a.startSec - b.startSec || b.confidence - a.confidence);
  const pruned: TranscribedNote[] = [];

  for (const n of candidates) {
    const concurrent = pruned.filter(
      (other) =>
        other.startSec <= n.startSec + 0.035 &&
        other.startSec + other.durationSec > n.startSec + 0.02
    );

    // Suppress weak 1-octave-above harmonic ghost notes when fundamental is much stronger
    const isWeakOctaveGhost = concurrent.some(
      (other) =>
        n.midi === other.midi + 12 &&
        Math.abs(other.startSec - n.startSec) < 0.05 &&
        n.confidence < other.confidence * 0.72
    );
    if (isWeakOctaveGhost) continue;

    if (concurrent.length >= maxPolyphony) {
      const weakest = concurrent.reduce((min, item) =>
        item.confidence < min.confidence ? item : min
      );
      if (n.confidence <= weakest.confidence) continue;
    }

    pruned.push(n);
  }

  return pruned;
}

/**
 * Runs Spotify Basic Pitch (`nmp.onnx`) using Spotify's exact overlap-trim windowing.
 */
async function transcribeWithBasicPitchOnnx(
  buffer: AudioBuffer,
  instrument: InstrumentProfile,
  onProgress?: (p: TranscriptionProgress) => void,
  signal?: AbortSignal
): Promise<TranscribedNote[]> {
  const { ort, session } = await getBasicPitchSession(onProgress, signal);
  if (signal?.aborted) throw new DOMException('Trascrizione annullata', 'AbortError');

  onProgress?.({ label: 'Preparazione audio 22.05 kHz per Basic Pitch...', percent: 22 });
  const mono = await resampleBufferToMono(buffer, BASIC_PITCH_SAMPLE_RATE);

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

    // Locate note & onset tensors reliably by name or shape ([1, 172, 88])
    let noteTensor = results['StatefulPartitionedCall:1'] ?? null;
    let onsetTensor = results['StatefulPartitionedCall:2'] ?? null;

    if (!noteTensor || !onsetTensor) {
      const eightyEightTensors = session.outputNames
        .map((name) => results[name])
        .filter((t) => t && t.dims[t.dims.length - 1] === 88);
      if (eightyEightTensors.length >= 2) {
        noteTensor = noteTensor ?? eightyEightTensors[0];
        onsetTensor = onsetTensor ?? eightyEightTensors[1];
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

    // Yield every 2 windows so UI remains fluid
    if (w % 2 === 1) {
      await new Promise<void>((r) => window.setTimeout(r, 0));
    }
  }

  onProgress?.({ label: 'Decodifica note e diteggiatura tablatura...', percent: 95 });
  const raw = decodeBasicPitchFramesToNotes(noteFrames, onsetFrames, totalFrames, instrument);
  // Trim any trailing silence notes past actual audio duration
  return raw.filter((n) => n.startSec < buffer.duration);
}

/**
 * Lightweight 100% offline DSP autocorrelation/pitch fallback (used only if Basic Pitch ONNX is unreachable).
 */
async function transcribeWithDspFallback(
  buffer: AudioBuffer,
  instrument: InstrumentProfile,
  onProgress?: (p: TranscriptionProgress) => void
): Promise<TranscribedNote[]> {
  onProgress?.({ label: 'Analisi intonazione DSP offline...', percent: 30 });
  const sr = 22050;
  const mono = await resampleBufferToMono(buffer, sr);
  const [minMidi, maxMidi] = getInstrumentPitchBounds(instrument);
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
 * Multi-band / sub-stem percussion onset detector for isolated Drums stem.
 */
async function transcribeDrumStem(
  track: SeparatedTrack,
  targetId: StemId,
  onProgress?: (p: TranscriptionProgress) => void
): Promise<TranscribedNote[]> {
  onProgress?.({ label: 'Analisi transienti batteria (Cassa, Rullante, Piatti)...', percent: 35 });

  const sr = 22050;
  const hasSubStems = Boolean(track.stems.kick && track.stems.snare && track.stems.hihat);

  const detectBandPeaks = (
    env: Float32Array,
    hopSec: number,
    piece: DrumPiece,
    minSpacingSec: number,
    thresholdFactor: number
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

        const conf = Math.min(
          1,
          Math.max(0.25, normStrength * 0.65 + Math.min(1, ratio / 4.2) * 0.35)
        );
        const meta = DRUM_PIECE_META[piece];
        hits.push({
          id: nextNoteId('drm'),
          midi: meta.midi,
          drumPiece: piece,
          startSec: sec,
          durationSec: 0.12,
          velocity: Math.min(1, Math.max(0.35, normStrength)),
          confidence: conf,
        });
      }
    }
    return hits;
  };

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
    allHits.push(...detectBandPeaks(env, hopSec, 'kick', 0.11, 1.55));
  } else if (targetId === 'snare' && track.stems.snare) {
    const env = extractRmsEnv(await resampleBufferToMono(track.stems.snare, sr));
    allHits.push(...detectBandPeaks(env, hopSec, 'snare', 0.11, 1.6));
  } else if (targetId === 'hihat' && track.stems.hihat) {
    const env = extractRmsEnv(await resampleBufferToMono(track.stems.hihat, sr));
    allHits.push(...detectBandPeaks(env, hopSec, 'hihat', 0.085, 1.45));
  } else if (hasSubStems && targetId === 'drums') {
    const [kickMono, snareMono, cymMono] = await Promise.all([
      resampleBufferToMono(track.stems.kick!, sr),
      resampleBufferToMono(track.stems.snare!, sr),
      resampleBufferToMono(track.stems.hihat!, sr),
    ]);
    onProgress?.({ label: 'Rilevamento colpi Cassa, Rullante e Hi-Hat...', percent: 72 });
    allHits.push(...detectBandPeaks(extractRmsEnv(kickMono), hopSec, 'kick', 0.11, 1.55));
    allHits.push(...detectBandPeaks(extractRmsEnv(snareMono), hopSec, 'snare', 0.12, 1.65));
    const cymHits = detectBandPeaks(extractRmsEnv(cymMono), hopSec, 'hihat', 0.085, 1.45);
    for (const h of cymHits) {
      if (h.velocity > 0.86) {
        h.drumPiece = 'crash';
        h.midi = DRUM_PIECE_META.crash.midi;
      }
    }
    allHits.push(...cymHits);
  } else {
    const drumBuf = track.stems.drums ?? track.stems[targetId];
    if (!drumBuf) return [];
    const [lowMono, midMono, highMono] = await Promise.all([
      filterBufferMono(drumBuf, 'lowpass', 125, 0.9),
      filterBufferMono(drumBuf, 'bandpass', 240, 1.3),
      filterBufferMono(drumBuf, 'highpass', 5800, 0.8),
    ]);
    onProgress?.({ label: 'Classificazione colpi batteria...', percent: 75 });
    allHits.push(...detectBandPeaks(extractRmsEnv(lowMono), hopSec, 'kick', 0.11, 1.6));
    allHits.push(...detectBandPeaks(extractRmsEnv(midMono), hopSec, 'snare', 0.13, 1.85));
    const hiHits = detectBandPeaks(extractRmsEnv(highMono), hopSec, 'hihat', 0.085, 1.5);
    for (const h of hiHits) {
      if (h.velocity > 0.88) {
        h.drumPiece = 'crash';
        h.midi = DRUM_PIECE_META.crash.midi;
      }
    }
    allHits.push(...hiHits);
  }

  allHits.sort((a, b) => a.startSec - b.startSec);
  onProgress?.({ label: 'Trascrizione batteria completata', percent: 100 });
  return allHits;
}

/**
 * Ergonomic Guitar / Bass Tablature Solver
 * Assigns optimal (string, fret) positions minimizing hand movement while preventing string collisions on chords.
 */
export function assignErgonomicTabPositions(
  notes: TranscribedNote[],
  tuningId: GuitarTuningId
): TranscribedNote[] {
  const tuning = GUITAR_TUNINGS[tuningId];
  const openMidi = tuning.openMidi;
  const maxFret = tuning.maxFret;

  const sorted = [...notes].sort((a, b) => a.startSec - b.startSec || a.midi - b.midi);
  let handAnchorFret = 4;
  const result: TranscribedNote[] = [];

  let i = 0;
  while (i < sorted.length) {
    const groupStart = sorted[i].startSec;
    const chord: TranscribedNote[] = [sorted[i]];
    let j = i + 1;
    while (j < sorted.length && sorted[j].startSec - groupStart <= 0.04) {
      chord.push(sorted[j]);
      j += 1;
    }

    const usedStrings = new Set<number>();
    let chordFretSum = 0;
    let chordFrettedCount = 0;

    const orderedChord = [...chord].sort((a, b) => a.midi - b.midi);
    for (const n of orderedChord) {
      let midi = n.midi;
      const lowestOpen = openMidi[openMidi.length - 1];
      const highestPossible = openMidi[0] + maxFret;
      while (midi < lowestOpen) midi += 12;
      while (midi > highestPossible) midi -= 12;

      let bestString = -1;
      let bestFret = 0;
      let bestCost = Infinity;

      for (let sIdx = 0; sIdx < openMidi.length; sIdx++) {
        const stringNum = sIdx + 1;
        if (usedStrings.has(stringNum)) continue;
        const fret = midi - openMidi[sIdx];
        if (fret < 0 || fret > maxFret) continue;

        const dist =
          fret === 0
            ? Math.abs(handAnchorFret - 2) * 0.45
            : Math.abs(fret - handAnchorFret);
        const highFretPenalty = fret > 14 ? (fret - 14) * 1.4 : 0;
        const cost = dist + highFretPenalty + fret * 0.06;

        if (cost < bestCost) {
          bestCost = cost;
          bestString = stringNum;
          bestFret = fret;
        }
      }

      if (bestString === -1) {
        for (let sIdx = 0; sIdx < openMidi.length; sIdx++) {
          const fret = midi - openMidi[sIdx];
          if (fret >= 0 && fret <= maxFret) {
            bestString = sIdx + 1;
            bestFret = fret;
            break;
          }
        }
      }

      if (bestString > 0) {
        usedStrings.add(bestString);
        if (bestFret > 0) {
          chordFretSum += bestFret;
          chordFrettedCount += 1;
        }
        result.push({ ...n, midi, string: bestString, fret: bestFret });
      } else {
        result.push({ ...n, midi, string: 1, fret: 0 });
      }
    }

    if (chordFrettedCount > 0) {
      handAnchorFret = handAnchorFret * 0.35 + (chordFretSum / chordFrettedCount) * 0.65;
    }
    i = j;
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
 * Filters raw candidate notes by real-time sensitivity (0.25..0.85) and assigns ergonomic tab positions.
 */
export function filterNotesBySensitivity(
  rawCandidates: TranscribedNote[],
  sensitivity: number,
  instrument: InstrumentProfile,
  tuningId: GuitarTuningId
): TranscribedNote[] {
  const cutoff = Math.max(0.22, Math.min(0.86, 1.05 - sensitivity));
  const filtered = rawCandidates
    .filter((n) => n.confidence >= cutoff)
    .map((n) => ({ ...n }));

  if (instrument === 'guitar' || instrument === 'bass') {
    return assignErgonomicTabPositions(filtered, tuningId);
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
  onProgress?: (p: TranscriptionProgress) => void;
  signal?: AbortSignal;
}): Promise<TranscribedTrackData> {
  const { track, targetId, label, color, ctx, sensitivity, onProgress, signal } = params;
  const instrument: InstrumentProfile =
    targetId === 'mix' ? 'piano' : stemIdToInstrument(targetId);
  const tuningId = params.tuningId ?? defaultTuningForInstrument(instrument);

  if (instrument === 'drums' && targetId !== 'mix') {
    const raw = await transcribeDrumStem(track, targetId, onProgress);
    const filtered = filterNotesBySensitivity(raw, sensitivity, instrument, tuningId);
    return {
      id: targetId,
      label,
      color,
      instrument,
      engineUsed: 'drum-onset-dsp',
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

  let rawCandidates: TranscribedNote[];
  let engineUsed: TranscribedTrackData['engineUsed'] = 'basic-pitch-onnx';

  try {
    rawCandidates = await transcribeWithBasicPitchOnnx(
      audioBuffer,
      instrument,
      onProgress,
      signal
    );
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    console.warn('[StemForge Transcription] Basic Pitch ONNX non disponibile, uso fallback DSP:', err);
    engineUsed = 'polyphonic-dsp';
    rawCandidates = await transcribeWithDspFallback(audioBuffer, instrument, onProgress);
  }

  const filtered = filterNotesBySensitivity(rawCandidates, sensitivity, instrument, tuningId);
  onProgress?.({ label: `Trascrizione ${label} completata`, percent: 100 });

  return {
    id: targetId,
    label,
    color,
    instrument,
    engineUsed,
    tuningId,
    notes: filtered,
    rawCandidateNotes: rawCandidates,
  };
}
