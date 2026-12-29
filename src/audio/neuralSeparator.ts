import {
  SEPARATION_MODE_CONFIG,
  createInitialClickSettings,
  type SeparatedTrack,
  type SeparationProgress,
  type StemId,
} from '../types/audio';
import { detectBpmAndOffset, generateClickBuffer } from './clickTrack';
import {
  extractPeaks,
  splitDrumsStem,
  splitGuitarStem,
  type SeparateOptions,
} from './stemSeparator';

// HTDemucs 6-Stem ONNX models (MIT License, CORS-enabled on Hugging Face)
// WebGPU-compatible constant-folded graph (runs on BOTH WebGPU & WASM)
const WEBGPU_MODEL_URL =
  'https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx/resolve/main/htdemucs_6s.onnx';
// Half-size FP16-weight variant for non-WebGPU browsers (WASM CPU)
const WASM_MODEL_URL =
  'https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/main/htdemucs_6s_fp16weights.onnx';

const MODEL_CACHE_NAME = 'stemforge-htdemucs-6s-v1';
const ORT_WASM_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';

const MODEL_SAMPLE_RATE = 44100;
const SEGMENT_SAMPLES = 343980; // 7.8s @ 44.1 kHz
const OVERLAP_SAMPLES = Math.floor(SEGMENT_SAMPLES / 4); // 85,995
const STRIDE_SAMPLES = SEGMENT_SAMPLES - OVERLAP_SAMPLES; // 257,985

// Exact htdemucs_6s output stem ordering: [0..5]
const NEURAL_SOURCES = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] as const;
type NeuralSourceKey = (typeof NEURAL_SOURCES)[number];

type NeuralSixStems = {
  sampleRate: number;
  backend: 'webgpu' | 'wasm';
  stems: Record<NeuralSourceKey, AudioBuffer>;
};

type OrtModule = typeof import('onnxruntime-web/webgpu');

let ortModulePromise: Promise<OrtModule> | null = null;
let cachedSession: import('onnxruntime-web/webgpu').InferenceSession | null = null;
let cachedSessionBackend: 'webgpu' | 'wasm' = 'wasm';
let cachedSessionUrl: string | null = null;

// Per-track cache so switching between 4 / 6 / 8 / 10 stems on the same song is instant!
const trackNeuralCache = new WeakMap<AudioBuffer, NeuralSixStems>();

async function loadOrt(): Promise<OrtModule> {
  if (!ortModulePromise) {
    ortModulePromise = import('onnxruntime-web/webgpu').then((ort) => {
      ort.env.wasm.wasmPaths = ORT_WASM_CDN;
      ort.env.wasm.simd = true;
      // Only enable multi-threaded WASM when Cross-Origin Isolation is active
      // (avoids SharedArrayBuffer errors on GitHub Pages / embedded YouTube iframes)
      ort.env.wasm.numThreads =
        typeof self !== 'undefined' && self.crossOriginIsolated
          ? Math.min(4, navigator.hardwareConcurrency || 2)
          : 1;
      ort.env.logLevel = 'error';
      return ort;
    });
  }
  return ortModulePromise;
}

export async function detectWebGpuSupport(): Promise<boolean> {
  try {
    const nav = navigator as Navigator & {
      gpu?: { requestAdapter: () => Promise<unknown | null> };
    };
    if (!nav.gpu) return false;
    const adapter = await nav.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

export async function isNeuralModelCached(): Promise<boolean> {
  if (cachedSession) return true;
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open(MODEL_CACHE_NAME);
    const [m1, m2] = await Promise.all([
      cache.match(WEBGPU_MODEL_URL),
      cache.match(WASM_MODEL_URL),
    ]);
    return Boolean(m1 || m2);
  } catch {
    return false;
  }
}

async function fetchModelWithCache(
  url: string,
  expectedMb: number,
  onProgress?: (p: SeparationProgress) => void,
  signal?: AbortSignal
): Promise<Uint8Array> {
  // 1. Check persistent browser Cache API first (zero re-download on repeat visits)
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const hit = await cache.match(url);
      if (hit) {
        onProgress?.({
          stage: 'downloading',
          label: 'Caricamento modello AI HTDemucs 6-Stem dalla cache locale...',
          percent: 12,
        });
        const buf = await hit.arrayBuffer();
        if (buf.byteLength > 50_000_000) {
          return new Uint8Array(buf);
        }
      }
    } catch {
      // Cache API unavailable (e.g. private browsing) -> fetch directly
    }
  }

  onProgress?.({
    stage: 'downloading',
    label: `Download modello AI HTDemucs 6-Stem (0 / ${expectedMb} MB · salvato in cache)...`,
    percent: 4,
  });

  const resp = await fetch(url, { signal, mode: 'cors' });
  if (!resp.ok) {
    throw new Error(`Impossibile scaricare il modello AI HTDemucs (HTTP ${resp.status}).`);
  }

  const totalBytes =
    Number(resp.headers.get('content-length') || 0) || expectedMb * 1024 * 1024;

  let bytes: Uint8Array;
  if (resp.body) {
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    let lastReport = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (signal?.aborted) {
        await reader.cancel();
        throw new DOMException('Separazione annullata', 'AbortError');
      }
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        const now = performance.now();
        if (now - lastReport > 180) {
          lastReport = now;
          const mbDone = (received / (1024 * 1024)).toFixed(0);
          const mbTot = (totalBytes / (1024 * 1024)).toFixed(0);
          const frac = Math.min(1, received / totalBytes);
          onProgress?.({
            stage: 'downloading',
            label: `Download modello AI HTDemucs 6-Stem (${mbDone} / ${mbTot} MB · solo la prima volta)...`,
            percent: Math.round(4 + frac * 18),
          });
        }
      }
    }

    bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    bytes = new Uint8Array(await resp.arrayBuffer());
  }

  // Persist into browser Cache API for instant future runs
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const copy = bytes.slice().buffer;
      await cache.put(
        url,
        new Response(copy, {
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(bytes.byteLength),
          },
        })
      );
    } catch {
      // Ignore quota exceeded; model still runs in memory
    }
  }

  return bytes;
}

async function getOrCreateSession(
  onProgress?: (p: SeparationProgress) => void,
  signal?: AbortSignal
): Promise<{
  ort: OrtModule;
  session: import('onnxruntime-web/webgpu').InferenceSession;
  backend: 'webgpu' | 'wasm';
}> {
  const ort = await loadOrt();
  if (cachedSession && cachedSessionUrl) {
    return { ort, session: cachedSession, backend: cachedSessionBackend };
  }

  const webgpuAvailable = await detectWebGpuSupport();
  const modelUrl = webgpuAvailable ? WEBGPU_MODEL_URL : WASM_MODEL_URL;
  const expectedMb = webgpuAvailable ? 272 : 136;

  const modelBytes = await fetchModelWithCache(modelUrl, expectedMb, onProgress, signal);

  if (signal?.aborted) {
    throw new DOMException('Separazione annullata', 'AbortError');
  }

  onProgress?.({
    stage: 'analyzing',
    label: webgpuAvailable
      ? 'Inizializzazione rete neurale HTDemucs su WebGPU...'
      : 'Inizializzazione rete neurale HTDemucs su WASM...',
    percent: 24,
  });

  if (webgpuAvailable) {
    try {
      const session = await ort.InferenceSession.create(modelBytes, {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'all',
      });
      cachedSession = session;
      cachedSessionBackend = 'webgpu';
      cachedSessionUrl = modelUrl;
      return { ort, session, backend: 'webgpu' };
    } catch {
      // GPU adapter could not allocate graph buffers -> fall back cleanly to WASM CPU
      onProgress?.({
        stage: 'analyzing',
        label: 'WebGPU non compatibile su questa scheda, passaggio a WASM...',
        percent: 25,
      });
    }
  }

  const wasmSession = await ort.InferenceSession.create(modelBytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  cachedSession = wasmSession;
  cachedSessionBackend = 'wasm';
  cachedSessionUrl = modelUrl;
  return { ort, session: wasmSession, backend: 'wasm' };
}

async function resampleTo44100Stereo(source: AudioBuffer): Promise<AudioBuffer> {
  if (source.sampleRate === MODEL_SAMPLE_RATE && source.numberOfChannels >= 2) {
    return source;
  }
  const targetLen = Math.max(1, Math.round(source.duration * MODEL_SAMPLE_RATE));
  const offline = new OfflineAudioContext(2, targetLen, MODEL_SAMPLE_RATE);
  const src = offline.createBufferSource();
  src.buffer = source;
  src.connect(offline.destination);
  src.start(0);
  return offline.startRendering();
}

function makeTrapezoidWindow(n: number, overlap: number): Float32Array {
  const w = new Float32Array(n);
  w.fill(1);
  for (let i = 0; i < overlap; i++) {
    const ramp = i / Math.max(1, overlap - 1);
    w[i] = ramp;
    w[n - 1 - i] = ramp;
  }
  return w;
}

async function runNeuralSixStemInference(
  sourceBuffer: AudioBuffer,
  audioCtx: BaseAudioContext,
  onProgress?: (p: SeparationProgress) => void,
  signal?: AbortSignal
): Promise<NeuralSixStems> {
  const cached = trackNeuralCache.get(sourceBuffer);
  if (cached) {
    onProgress?.({
      stage: 'separating',
      label: 'Riutilizzo stem neurali HTDemucs dalla memoria...',
      percent: 82,
    });
    return cached;
  }

  const { ort, session, backend } = await getOrCreateSession(onProgress, signal);

  if (signal?.aborted) {
    throw new DOMException('Separazione annullata', 'AbortError');
  }

  onProgress?.({
    stage: 'analyzing',
    label: 'Preparazione audio stereo 44,1 kHz per HTDemucs...',
    percent: 27,
  });

  const stereo44 = await resampleTo44100Stereo(sourceBuffer);
  const inL = stereo44.getChannelData(0);
  const inR = stereo44.numberOfChannels > 1 ? stereo44.getChannelData(1) : inL;
  const total = stereo44.length;

  const nChunks = Math.max(1, Math.ceil((total - OVERLAP_SAMPLES) / STRIDE_SAMPLES));
  const window = makeTrapezoidWindow(SEGMENT_SAMPLES, OVERLAP_SAMPLES);

  // Allocate 6 stereo output accumulators
  const outL: Float32Array[] = NEURAL_SOURCES.map(() => new Float32Array(total));
  const outR: Float32Array[] = NEURAL_SOURCES.map(() => new Float32Array(total));
  const weight = new Float32Array(total);
  const chunkInput = new Float32Array(2 * SEGMENT_SAMPLES);

  const inputName = session.inputNames[0] || 'mix';
  const outputName = session.outputNames[0] || 'stems';
  const yieldToUI = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  for (let i = 0; i < nChunks; i++) {
    if (signal?.aborted) {
      throw new DOMException('Separazione annullata', 'AbortError');
    }

    const start = i * STRIDE_SAMPLES;
    const end = Math.min(start + SEGMENT_SAMPLES, total);
    const clen = end - start;

    chunkInput.fill(0);
    chunkInput.set(inL.subarray(start, end), 0);
    chunkInput.set(inR.subarray(start, end), SEGMENT_SAMPLES);

    const pct = Math.round(28 + (i / nChunks) * 58);
    onProgress?.({
      stage: 'separating',
      label: `Separazione AI HTDemucs 6-Stem · blocco ${i + 1}/${nChunks} (${backend === 'webgpu' ? 'WebGPU' : 'WASM'})...`,
      percent: pct,
    });
    await yieldToUI();

    const inputTensor = new ort.Tensor('float32', chunkInput, [1, 2, SEGMENT_SAMPLES]);
    let outputTensor: import('onnxruntime-web/webgpu').Tensor | null = null;
    try {
      const results = await session.run({ [inputName]: inputTensor });
      outputTensor = results[outputName];
      const data = outputTensor.data as Float32Array;
      // Layout: [1, 6, 2, SEGMENT_SAMPLES]
      const stemStride = 2 * SEGMENT_SAMPLES;
      for (let s = 0; s < 6; s++) {
        const baseL = s * stemStride;
        const baseR = baseL + SEGMENT_SAMPLES;
        const dstL = outL[s];
        const dstR = outR[s];
        for (let t = 0; t < clen; t++) {
          const w = window[t];
          dstL[start + t] += data[baseL + t] * w;
          dstR[start + t] += data[baseR + t] * w;
        }
      }
      for (let t = 0; t < clen; t++) {
        weight[start + t] += window[t];
      }
    } finally {
      inputTensor.dispose();
      outputTensor?.dispose();
    }
  }

  // Normalize overlap-add weights and pack into AudioBuffers
  const stems = {} as Record<NeuralSourceKey, AudioBuffer>;
  for (let s = 0; s < 6; s++) {
    const key = NEURAL_SOURCES[s];
    const buf = audioCtx.createBuffer(2, total, MODEL_SAMPLE_RATE);
    const dstL = buf.getChannelData(0);
    const dstR = buf.getChannelData(1);
    const srcL = outL[s];
    const srcR = outR[s];
    for (let t = 0; t < total; t++) {
      const invW = 1 / Math.max(weight[t], 1e-8);
      dstL[t] = srcL[t] * invW;
      dstR[t] = srcR[t] * invW;
    }
    stems[key] = buf;
  }

  const result: NeuralSixStems = {
    sampleRate: MODEL_SAMPLE_RATE,
    backend,
    stems,
  };
  trackNeuralCache.set(sourceBuffer, result);
  return result;
}

function sumStereoBuffers(
  audioCtx: BaseAudioContext,
  buffers: AudioBuffer[]
): AudioBuffer {
  const ref = buffers[0];
  const out = audioCtx.createBuffer(2, ref.length, ref.sampleRate);
  const dstL = out.getChannelData(0);
  const dstR = out.getChannelData(1);
  for (const buf of buffers) {
    const sL = buf.getChannelData(0);
    const sR = buf.numberOfChannels > 1 ? buf.getChannelData(1) : sL;
    for (let i = 0; i < ref.length; i++) {
      dstL[i] += sL[i];
      dstR[i] += sR[i];
    }
  }
  return out;
}

/**
 * Full Hybrid Neural Stem Separator (HTDemucs 6-Stem ONNX + Specialized Sub-Splitters):
 * - 4 Stem: vocals, drums, bass, other (= neural other + guitar + piano)
 * - 6 Stem: vocals, drums, bass, guitar, piano, other (direct HTDemucs 6-Stem!)
 * - 8 Stem: 6-Stem + clean Kick / Snare & Tom / Hi-Hat split on the isolated neural drums stem
 * - 10 Stem Pro: 8-Stem + clean Rhythm L / Rhythm R / Lead split on the isolated neural guitar stem
 */
export async function separateAudioBufferNeural(
  sourceBuffer: AudioBuffer,
  audioCtx: BaseAudioContext,
  options: SeparateOptions
): Promise<SeparatedTrack> {
  const { onProgress, signal, mode } = options;
  const activeStems = SEPARATION_MODE_CONFIG[mode].stems;

  const neural = await runNeuralSixStemInference(
    sourceBuffer,
    audioCtx,
    onProgress,
    signal
  );

  const outBuffers: Partial<Record<StemId, AudioBuffer>> = {};
  outBuffers.vocals = neural.stems.vocals;
  outBuffers.bass = neural.stems.bass;

  if (mode === '4-stems') {
    outBuffers.drums = neural.stems.drums;
    outBuffers.other = sumStereoBuffers(audioCtx, [
      neural.stems.other,
      neural.stems.guitar,
      neural.stems.piano,
    ]);
  } else {
    outBuffers.piano = neural.stems.piano;
    outBuffers.other = neural.stems.other;

    if (mode === '6-stems') {
      outBuffers.drums = neural.stems.drums;
      outBuffers.guitar = neural.stems.guitar;
    } else {
      onProgress?.({
        stage: 'separating',
        label: 'Scomposizione batteria neurale in Cassa, Rullante/Tom e Piatti...',
        percent: 89,
      });
      const drumParts = await splitDrumsStem(neural.stems.drums, audioCtx, signal);
      outBuffers.kick = drumParts.kick;
      outBuffers.snare = drumParts.snare;
      outBuffers.hihat = drumParts.hihat;

      if (mode === '8-stems') {
        outBuffers.guitar = neural.stems.guitar;
      } else {
        onProgress?.({
          stage: 'separating',
          label: 'Separazione spaziale Chitarre (Ritmica L, Ritmica R, Solista)...',
          percent: 93,
        });
        const guitarParts = await splitGuitarStem(neural.stems.guitar, audioCtx, signal);
        outBuffers.guitarL = guitarParts.guitarL;
        outBuffers.guitarR = guitarParts.guitarR;
        outBuffers.guitarLead = guitarParts.guitarLead;
      }
    }
  }

  onProgress?.({
    stage: 'finalizing',
    label: 'Rilevamento BPM, griglia Click e forme d’onda...',
    percent: 96,
  });

  // Use the studio-clean isolated neural drums stem for rock-solid BPM & Beat-1 detection!
  const { bpm, beatOffset } = detectBpmAndOffset(neural.stems.drums);
  const initialClick = createInitialClickSettings(bpm, beatOffset);
  const duration = neural.stems.vocals.duration;
  const clickBuffer = generateClickBuffer(
    audioCtx,
    duration,
    neural.sampleRate,
    initialClick
  );

  const peaks: Partial<Record<StemId, Float32Array>> = {};
  for (const id of activeStems) {
    peaks[id] = extractPeaks(outBuffers[id]!);
  }
  const clickPeaks = extractPeaks(clickBuffer);
  const masterPeaks = extractPeaks(sourceBuffer);

  onProgress?.({
    stage: 'finalizing',
    label: 'Pronto nel mixer',
    percent: 100,
  });

  return {
    id: `track_${Date.now()}`,
    title: options.title,
    artist: options.artist,
    sourceType: options.sourceType,
    sourceUrl: options.sourceUrl,
    thumbnailUrl: options.thumbnailUrl,
    duration,
    sampleRate: neural.sampleRate,
    bpm,
    beatOffset,
    mode,
    engineUsed: 'neural',
    engineBackend: neural.backend,
    activeStems,
    stems: outBuffers,
    peaks,
    clickBuffer,
    clickPeaks,
    masterPeaks,
  };
}
