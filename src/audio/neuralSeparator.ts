import {
  SEPARATION_MODE_CONFIG,
  createInitialClickSettings,
  type SeparatedTrack,
  type SeparationProgress,
  type Stage1Profile,
  type StemId,
} from '../types/audio';
import { detectBpmAndOffset, generateClickBuffer } from './clickTrack';
import { getMdxCacheStatus, runStage1VocalSeparation } from './mdxSeparator';
import { isModelCachedInOpfs, loadOrFetchModelBytes } from './modelCache';
import {
  ROFORMER_CHUNK_SAMPLES,
  ROFORMER_F,
  ROFORMER_N_FFT,
  ROFORMER_T,
  roformerIstftChannel,
  roformerStftStereo,
} from './roformerStft';
import {
  extractPeaks,
  splitDrumsStem,
  splitGuitarStem,
  type SeparateOptions,
} from './stemSeparator';
import {
  detectSafeWebGpu,
  isWebGpuBroken,
  isWebGpuDeviceLostError,
  markWebGpuBroken,
} from './webgpuState';

export type NeuralModelId = 'cascade-fast' | 'cascade' | 'htdemucs';

// Open-source MIT browser-ready ONNX models on Hugging Face (CORS-enabled)
const ROFORMER_URL =
  'https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx/resolve/main/bs_roformer_sw_6stem_fp16.onnx';
const ROFORMER_CACHE_KEY = 'bs_roformer_sw_6stem_fp16.onnx';
const ROFORMER_BYTES = 352_778_874;

const HTDEMUCS_WEBGPU_URL =
  'https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx/resolve/main/htdemucs_6s.onnx';
const HTDEMUCS_WEBGPU_KEY = 'htdemucs_6s_webgpu.onnx';
const HTDEMUCS_WEBGPU_BYTES = 284_797_240;

const HTDEMUCS_WASM_URL =
  'https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/main/htdemucs_6s_fp16weights.onnx';
const HTDEMUCS_WASM_KEY = 'htdemucs_6s_fp16weights.onnx';
const HTDEMUCS_WASM_BYTES = 136_428_532;

const ORT_WASM_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const MODEL_SAMPLE_RATE = 44100;

// Exact stem ordering per neural architecture
const ROFORMER_SOURCES = ['bass', 'drums', 'other', 'vocals', 'guitar', 'piano'] as const;
const HTDEMUCS_SOURCES = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] as const;
type NeuralSourceKey = (typeof HTDEMUCS_SOURCES)[number];

type NeuralSixStems = {
  sampleRate: number;
  backend: 'webgpu' | 'wasm';
  stems: Record<NeuralSourceKey, AudioBuffer>;
};

type OrtModule = typeof import('onnxruntime-web/webgpu');

let ortModulePromise: Promise<OrtModule> | null = null;
const sessionPool = new Map<
  string,
  { session: import('onnxruntime-web/webgpu').InferenceSession; backend: 'webgpu' | 'wasm' }
>();

// Cache resampled 44.1 kHz buffers so WeakMap caches hit even when source is 48 kHz
const resampled44Cache = new WeakMap<AudioBuffer, AudioBuffer>();
// Separate per-track stem caches so 4/6/8/10 stem re-separation is instant
const roformerTrackCache = new WeakMap<AudioBuffer, NeuralSixStems>();
const htdemucsTrackCache = new WeakMap<AudioBuffer, NeuralSixStems>();
const cascadeTrackCache = new WeakMap<
  AudioBuffer,
  Map<string, NeuralSixStems>
>();
// In-flight model byte fetches so Stage 2 downloads while Stage 1 runs inference
const inflightModelPrefetch = new Map<string, Promise<Uint8Array>>();

async function loadOrt(): Promise<OrtModule> {
  if (!ortModulePromise) {
    ortModulePromise = import('onnxruntime-web/webgpu').then((ort) => {
      ort.env.wasm.wasmPaths = ORT_WASM_CDN;
      ort.env.wasm.simd = true;
      // Only enable multi-threaded WASM when Cross-Origin Isolation is active
      // (keeps GitHub Pages and embedded YouTube iframes working cleanly)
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
  return detectSafeWebGpu();
}

export async function getNeuralCacheStatus(): Promise<{
  roformerCached: boolean;
  htdemucsCached: boolean;
  vocFtCached: boolean;
  metalHq5Cached: boolean;
  hasWebGpu: boolean;
}> {
  const [roformerCached, htdemucsGpuCached, htdemucsWasmCached, mdx, hasWebGpu] =
    await Promise.all([
      sessionPool.has(ROFORMER_CACHE_KEY)
        ? Promise.resolve(true)
        : isModelCachedInOpfs(ROFORMER_CACHE_KEY),
      sessionPool.has(HTDEMUCS_WEBGPU_KEY)
        ? Promise.resolve(true)
        : isModelCachedInOpfs(HTDEMUCS_WEBGPU_KEY),
      sessionPool.has(HTDEMUCS_WASM_KEY)
        ? Promise.resolve(true)
        : isModelCachedInOpfs(HTDEMUCS_WASM_KEY),
      getMdxCacheStatus(),
      detectWebGpuSupport(),
    ]);
  return {
    roformerCached,
    htdemucsCached: htdemucsGpuCached || htdemucsWasmCached,
    vocFtCached: mdx.vocFtCached,
    metalHq5Cached: mdx.metalHq5Cached,
    hasWebGpu,
  };
}

function formatEta(etaSec?: number): string {
  if (!etaSec || !Number.isFinite(etaSec) || etaSec <= 1) return '';
  if (etaSec < 60) return ` · ~${Math.ceil(etaSec)}s`;
  const m = Math.floor(etaSec / 60);
  const s = Math.ceil(etaSec % 60);
  return ` · ~${m}m ${s}s`;
}

async function getOrCreateModelSession(
  modelId: 'roformer' | 'htdemucs',
  onProgress?: (p: SeparationProgress) => void,
  signal?: AbortSignal
): Promise<{
  ort: OrtModule;
  session: import('onnxruntime-web/webgpu').InferenceSession;
  backend: 'webgpu' | 'wasm';
}> {
  const ort = await loadOrt();
  const webgpuAvailable = await detectWebGpuSupport();

  const spec =
    modelId === 'roformer'
      ? {
          title: 'BS-RoFormer-SW 6-Stem',
          url: ROFORMER_URL,
          cacheKey: ROFORMER_CACHE_KEY,
          expectedBytes: ROFORMER_BYTES,
          webgpuOptLevel: 'disabled' as const, // Validated faster & cleaner on WebGPU for BS-RoFormer-SW
        }
      : webgpuAvailable
        ? {
            title: 'HTDemucs 6-Stem',
            url: HTDEMUCS_WEBGPU_URL,
            cacheKey: HTDEMUCS_WEBGPU_KEY,
            expectedBytes: HTDEMUCS_WEBGPU_BYTES,
            webgpuOptLevel: 'all' as const,
          }
        : {
            title: 'HTDemucs 6-Stem',
            url: HTDEMUCS_WASM_URL,
            cacheKey: HTDEMUCS_WASM_KEY,
            expectedBytes: HTDEMUCS_WASM_BYTES,
            webgpuOptLevel: 'all' as const,
          };

  const hit = sessionPool.get(spec.cacheKey);
  if (hit && !(hit.backend === 'webgpu' && (!webgpuAvailable || isWebGpuBroken()))) {
    return { ort, session: hit.session, backend: hit.backend };
  }
  if (hit && hit.backend === 'webgpu') {
    sessionPool.delete(spec.cacheKey);
  }

  // Reuse background prefetched download if Stage 1 already triggered it
  let bytes: Uint8Array;
  const prefetched = inflightModelPrefetch.get(spec.cacheKey);
  if (prefetched) {
    onProgress?.({
      stage: 'downloading',
      label: `Finalizzazione download ${spec.title} (già avviato in background)...`,
      percent: 45,
    });
    bytes = await prefetched;
    inflightModelPrefetch.delete(spec.cacheKey);
  } else {
    bytes = await loadOrFetchModelBytes({
      url: spec.url,
      cacheKey: spec.cacheKey,
      expectedBytes: spec.expectedBytes,
      signal,
      onProgress: (p) => {
        if (p.phase === 'cache-hit') {
          onProgress?.({
            stage: 'downloading',
            label: `Caricamento ${spec.title} dalla cache OPFS locale...`,
            percent: 16,
          });
        } else if (p.phase === 'fetching') {
          const mbDone = (p.loadedBytes / (1024 * 1024)).toFixed(0);
          const mbTot = (p.totalBytes / (1024 * 1024)).toFixed(0);
          const spd = p.speedMbps ? ` · ${p.speedMbps.toFixed(1)} MB/s` : '';
          const frac = Math.min(1, p.loadedBytes / Math.max(1, p.totalBytes));
          onProgress?.({
            stage: 'downloading',
            label: `Download ${spec.title} (${mbDone}/${mbTot} MB${spd}${formatEta(p.etaSec)} · in cache OPFS)...`,
            percent: Math.round(4 + frac * 18),
          });
        }
      },
    });
  }

  if (signal?.aborted) {
    throw new DOMException('Separazione annullata', 'AbortError');
  }

  onProgress?.({
    stage: 'analyzing',
    label: webgpuAvailable
      ? `Compilazione grafo neurale ${spec.title} su WebGPU...`
      : `Inizializzazione grafo neurale ${spec.title} su WASM...`,
    percent: 24,
  });

  if (webgpuAvailable && !isWebGpuBroken()) {
    try {
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: spec.webgpuOptLevel,
        enableMemPattern: false,
      });
      sessionPool.set(spec.cacheKey, { session, backend: 'webgpu' });
      return { ort, session, backend: 'webgpu' };
    } catch {
      markWebGpuBroken();
      onProgress?.({
        stage: 'analyzing',
        label: `WebGPU non compatibile su questa scheda, passaggio a WASM per ${spec.title}...`,
        percent: 25,
      });
    }
  }

  const wasmSession = await ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  sessionPool.set(spec.cacheKey, { session: wasmSession, backend: 'wasm' });
  return { ort, session: wasmSession, backend: 'wasm' };
}

async function resampleTo44100Stereo(source: AudioBuffer): Promise<AudioBuffer> {
  if (source.sampleRate === MODEL_SAMPLE_RATE && source.numberOfChannels >= 2) {
    return source;
  }
  const hit = resampled44Cache.get(source);
  if (hit) return hit;

  const targetLen = Math.max(1, Math.round(source.duration * MODEL_SAMPLE_RATE));
  const offline = new OfflineAudioContext(2, targetLen, MODEL_SAMPLE_RATE);
  const src = offline.createBufferSource();
  src.buffer = source;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  resampled44Cache.set(source, rendered);
  return rendered;
}

/**
 * State-of-the-Art BS-RoFormer-SW 6-Stem inference (4s segments, 25% crossfade overlap,
 * external PyTorch-parity STFT/iSTFT, stems: bass, drums, other, vocals, guitar, piano).
 */
async function runRoformerInference(
  sourceBuffer: AudioBuffer,
  audioCtx: BaseAudioContext,
  onProgress?: (p: SeparationProgress) => void,
  signal?: AbortSignal,
  progressRange: [number, number] = [28, 86],
  labelPrefix = 'BS-RoFormer-SW 6-Stem'
): Promise<NeuralSixStems> {
  const cached = roformerTrackCache.get(sourceBuffer);
  if (cached) {
    onProgress?.({
      stage: 'separating',
      label: 'Riutilizzo stem BS-RoFormer-SW dalla memoria...',
      percent: 84,
    });
    return cached;
  }

  const { ort, session, backend } = await getOrCreateModelSession(
    'roformer',
    onProgress,
    signal
  );

  if (signal?.aborted) {
    throw new DOMException('Separazione annullata', 'AbortError');
  }

  onProgress?.({
    stage: 'analyzing',
    label: 'Preparazione audio stereo 44,1 kHz per BS-RoFormer-SW...',
    percent: 27,
  });

  const stereo44 = await resampleTo44100Stereo(sourceBuffer);
  const inL = stereo44.getChannelData(0);
  const inR = stereo44.numberOfChannels > 1 ? stereo44.getChannelData(1) : inL;
  const total = stereo44.length;

  const OVERLAP = Math.floor(ROFORMER_CHUNK_SAMPLES * 0.25); // 44,100 samples (1.0s)
  const STEP = ROFORMER_CHUNK_SAMPLES - OVERLAP; // 132,300 samples (3.0s)
  const numSegments = Math.max(1, Math.ceil((total - OVERLAP) / STEP));

  const fadeIn = new Float32Array(OVERLAP);
  const fadeOut = new Float32Array(OVERLAP);
  for (let i = 0; i < OVERLAP; i++) {
    fadeIn[i] = i / OVERLAP;
    fadeOut[i] = 1 - i / OVERLAP;
  }

  // Output buffers in ROFORMER_SOURCES order: bass, drums, other, vocals, guitar, piano
  const outL = ROFORMER_SOURCES.map(() => new Float32Array(total));
  const outR = ROFORMER_SOURCES.map(() => new Float32Array(total));

  // Reusable per-chunk buffers (minimal GC pressure)
  const chunkL = new Float32Array(ROFORMER_CHUNK_SAMPLES);
  const chunkR = new Float32Array(ROFORMER_CHUNK_SAMPLES);
  const specReal = new Float32Array(2 * ROFORMER_F * ROFORMER_T);
  const specImag = new Float32Array(2 * ROFORMER_F * ROFORMER_T);
  const scratchRe = new Float32Array(ROFORMER_N_FFT);
  const scratchIm = new Float32Array(ROFORMER_N_FFT);
  const paddedScratch = new Float32Array((ROFORMER_T - 1) * 512 + ROFORMER_N_FFT);
  const stemChanBuf = new Float32Array(ROFORMER_CHUNK_SAMPLES);

  const yieldToUI = (ms = 0) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));
  let avgSegMs = 0;

  try {
    for (let seg = 0; seg < numSegments; seg++) {
      if (signal?.aborted) {
        throw new DOMException('Separazione annullata', 'AbortError');
      }

      const segStart = seg * STEP;
      const segLen = Math.min(ROFORMER_CHUNK_SAMPLES, total - segStart);

      chunkL.fill(0);
      chunkR.fill(0);
      chunkL.set(inL.subarray(segStart, segStart + segLen), 0);
      chunkR.set(inR.subarray(segStart, segStart + segLen), 0);

      const etaStr =
        avgSegMs > 0 ? formatEta(((numSegments - seg) * avgSegMs) / 1000) : '';
      const pct = Math.round(
        progressRange[0] + (seg / numSegments) * (progressRange[1] - progressRange[0])
      );
      onProgress?.({
        stage: 'separating',
        label: `${labelPrefix} · segmento ${seg + 1}/${numSegments} (${backend === 'webgpu' ? 'WebGPU' : 'WASM'}${etaStr})...`,
        percent: pct,
      });
      await yieldToUI(backend === 'webgpu' ? 16 : 0);

      const tSeg0 = performance.now();

      // 1. Exact PyTorch-parity STFT
      roformerStftStereo(chunkL, chunkR, specReal, specImag, scratchRe, scratchIm);

      const tInReal = new ort.Tensor('float32', specReal, [1, 2, ROFORMER_F, ROFORMER_T]);
      const tInImag = new ort.Tensor('float32', specImag, [1, 2, ROFORMER_F, ROFORMER_T]);

      let outRealTensor: import('onnxruntime-web/webgpu').Tensor | null = null;
      let outImagTensor: import('onnxruntime-web/webgpu').Tensor | null = null;

      try {
        const results = await session.run({
          spec_real: tInReal,
          spec_imag: tInImag,
        });
        outRealTensor = results.out_spec_real ?? results[session.outputNames[0]];
        outImagTensor = results.out_spec_imag ?? results[session.outputNames[1]];

        // getData() works safely whether ORT places output tensors in CPU or WebGPU memory
        const outRealData = (await outRealTensor.getData()) as Float32Array;
        const outImagData = (await outImagTensor.getData()) as Float32Array;

        const sliceStride = ROFORMER_F * ROFORMER_T;
        const stemStride = 2 * sliceStride;
        const hasPrevOverlap = seg > 0;
        const hasNextOverlap = seg < numSegments - 1;
        const fadeOutStart = ROFORMER_CHUNK_SAMPLES - OVERLAP;

        // 2. Inverse STFT & linear crossfade overlap-add for all 6 stereo stems
        for (let s = 0; s < 6; s++) {
          const dstL = outL[s];
          const dstR = outR[s];

          // Left channel
          roformerIstftChannel(
            outRealData,
            outImagData,
            s * stemStride,
            stemChanBuf,
            scratchRe,
            scratchIm,
            paddedScratch
          );
          for (let i = 0; i < segLen; i++) {
            let w = 1;
            if (hasPrevOverlap && i < OVERLAP) {
              w = fadeIn[i];
            } else if (hasNextOverlap && i >= fadeOutStart) {
              w = fadeOut[i - fadeOutStart];
            }
            dstL[segStart + i] += stemChanBuf[i] * w;
          }

          // Right channel
          roformerIstftChannel(
            outRealData,
            outImagData,
            s * stemStride + sliceStride,
            stemChanBuf,
            scratchRe,
            scratchIm,
            paddedScratch
          );
          for (let i = 0; i < segLen; i++) {
            let w = 1;
            if (hasPrevOverlap && i < OVERLAP) {
              w = fadeIn[i];
            } else if (hasNextOverlap && i >= fadeOutStart) {
              w = fadeOut[i - fadeOutStart];
            }
            dstR[segStart + i] += stemChanBuf[i] * w;
          }
        }
      } finally {
        tInReal.dispose();
        tInImag.dispose();
        outRealTensor?.dispose();
        outImagTensor?.dispose();
      }

      const segMs = performance.now() - tSeg0;
      avgSegMs = avgSegMs === 0 ? segMs : avgSegMs * 0.75 + segMs * 0.25;
    }
  } catch (err) {
    if (backend === 'webgpu' && isWebGpuDeviceLostError(err)) {
      markWebGpuBroken();
      sessionPool.delete(ROFORMER_CACHE_KEY);
      onProgress?.({
        stage: 'analyzing',
        label: 'WebGPU interrotta, recupero automatico di BS-RoFormer su CPU (WASM)...',
        percent: progressRange[0],
      });
      return runRoformerInference(
        sourceBuffer,
        audioCtx,
        onProgress,
        signal,
        progressRange,
        labelPrefix
      );
    }
    throw err;
  }

  const stems = {} as Record<NeuralSourceKey, AudioBuffer>;
  for (let s = 0; s < 6; s++) {
    const key = ROFORMER_SOURCES[s];
    const buf = audioCtx.createBuffer(2, total, MODEL_SAMPLE_RATE);
    buf.getChannelData(0).set(outL[s]);
    buf.getChannelData(1).set(outR[s]);
    stems[key] = buf;
  }

  const result: NeuralSixStems = {
    sampleRate: MODEL_SAMPLE_RATE,
    backend,
    stems,
  };
  roformerTrackCache.set(sourceBuffer, result);
  return result;
}

function startStage2Prefetch(stage2Model: 'htdemucs' | 'roformer', webgpuAvailable: boolean): void {
  const spec =
    stage2Model === 'roformer'
      ? { url: ROFORMER_URL, cacheKey: ROFORMER_CACHE_KEY, expectedBytes: ROFORMER_BYTES }
      : webgpuAvailable
        ? { url: HTDEMUCS_WEBGPU_URL, cacheKey: HTDEMUCS_WEBGPU_KEY, expectedBytes: HTDEMUCS_WEBGPU_BYTES }
        : { url: HTDEMUCS_WASM_URL, cacheKey: HTDEMUCS_WASM_KEY, expectedBytes: HTDEMUCS_WASM_BYTES };

  if (sessionPool.has(spec.cacheKey) || inflightModelPrefetch.has(spec.cacheKey)) return;

  const p = loadOrFetchModelBytes({
    url: spec.url,
    cacheKey: spec.cacheKey,
    expectedBytes: spec.expectedBytes,
  }).catch((err) => {
    inflightModelPrefetch.delete(spec.cacheKey);
    throw err;
  });
  inflightModelPrefetch.set(spec.cacheKey, p);
}

/**
 * Meta HTDemucs 6-Stem inference (7.8s segments, 25% trapezoid overlap-add,
 * stems: drums, bass, other, vocals, guitar, piano).
 */
async function runHtdemucsInference(
  sourceBuffer: AudioBuffer,
  audioCtx: BaseAudioContext,
  onProgress?: (p: SeparationProgress) => void,
  signal?: AbortSignal,
  progressRange: [number, number] = [28, 86],
  labelPrefix = 'HTDemucs 6-Stem'
): Promise<NeuralSixStems> {
  const cached = htdemucsTrackCache.get(sourceBuffer);
  if (cached) {
    onProgress?.({
      stage: 'separating',
      label: 'Riutilizzo stem HTDemucs dalla memoria...',
      percent: 84,
    });
    return cached;
  }

  const { ort, session, backend } = await getOrCreateModelSession(
    'htdemucs',
    onProgress,
    signal
  );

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

  const SEGMENT_SAMPLES = 343980;
  const OVERLAP_SAMPLES = Math.floor(SEGMENT_SAMPLES / 4);
  const STRIDE_SAMPLES = SEGMENT_SAMPLES - OVERLAP_SAMPLES;
  const nChunks = Math.max(1, Math.ceil((total - OVERLAP_SAMPLES) / STRIDE_SAMPLES));

  const window = new Float32Array(SEGMENT_SAMPLES);
  window.fill(1);
  for (let i = 0; i < OVERLAP_SAMPLES; i++) {
    const ramp = i / Math.max(1, OVERLAP_SAMPLES - 1);
    window[i] = ramp;
    window[SEGMENT_SAMPLES - 1 - i] = ramp;
  }

  const outL = HTDEMUCS_SOURCES.map(() => new Float32Array(total));
  const outR = HTDEMUCS_SOURCES.map(() => new Float32Array(total));
  const weight = new Float32Array(total);
  const chunkInput = new Float32Array(2 * SEGMENT_SAMPLES);

  const inputName = session.inputNames[0] || 'mix';
  const outputName = session.outputNames[0] || 'stems';
  const yieldToUI = (ms = 0) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));

  try {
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

      const pct = Math.round(
        progressRange[0] + (i / nChunks) * (progressRange[1] - progressRange[0])
      );
      onProgress?.({
        stage: 'separating',
        label: `${labelPrefix} · blocco ${i + 1}/${nChunks} (${backend === 'webgpu' ? 'WebGPU' : 'WASM'})...`,
        percent: pct,
      });
      await yieldToUI(backend === 'webgpu' ? 16 : 0);

      const inputTensor = new ort.Tensor('float32', chunkInput, [1, 2, SEGMENT_SAMPLES]);
      let outputTensor: import('onnxruntime-web/webgpu').Tensor | null = null;
      try {
        const results = await session.run({ [inputName]: inputTensor });
        outputTensor = results[outputName];
        const data = (await outputTensor.getData()) as Float32Array;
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
  } catch (err) {
    if (backend === 'webgpu' && isWebGpuDeviceLostError(err)) {
      markWebGpuBroken();
      sessionPool.delete(HTDEMUCS_WEBGPU_KEY);
      sessionPool.delete(HTDEMUCS_WASM_KEY);
      onProgress?.({
        stage: 'analyzing',
        label: 'WebGPU interrotta, recupero automatico di HTDemucs su CPU (WASM)...',
        percent: progressRange[0],
      });
      return runHtdemucsInference(
        sourceBuffer,
        audioCtx,
        onProgress,
        signal,
        progressRange,
        labelPrefix
      );
    }
    throw err;
  }

  const stems = {} as Record<NeuralSourceKey, AudioBuffer>;
  for (let s = 0; s < 6; s++) {
    const key = HTDEMUCS_SOURCES[s];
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
  htdemucsTrackCache.set(sourceBuffer, result);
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
 * Reabsorbs Stage 2's residual `vocals` stem (guitar harmonics / lead bends left on the
 * already vocal-free instrumental) back into `guitar` and `other` using a smooth local
 * energy ratio so zero holes are punched in distorted guitars while keeping Stage 1 vocals pure.
 */
function reabsorbResidualVocals(
  audioCtx: BaseAudioContext,
  residual: AudioBuffer,
  guitar: AudioBuffer,
  other: AudioBuffer
): { guitar: AudioBuffer; other: AudioBuffer } {
  const len = residual.length;
  const sr = residual.sampleRate;
  const rL = residual.getChannelData(0);
  const rR = residual.numberOfChannels > 1 ? residual.getChannelData(1) : rL;
  const gL = guitar.getChannelData(0);
  const gR = guitar.numberOfChannels > 1 ? guitar.getChannelData(1) : gL;
  const oL = other.getChannelData(0);
  const oR = other.numberOfChannels > 1 ? other.getChannelData(1) : oL;

  const newGuitar = audioCtx.createBuffer(2, len, sr);
  const newOther = audioCtx.createBuffer(2, len, sr);
  const ngL = newGuitar.getChannelData(0);
  const ngR = newGuitar.getChannelData(1);
  const noL = newOther.getChannelData(0);
  const noR = newOther.getChannelData(1);

  // Smooth RMS envelope (~25 ms time constant) to route residual stably with zero zipper noise
  const alpha = 1 - Math.exp(-1 / (0.025 * sr));
  let envG = 1e-4;
  let envO = 1e-4;

  for (let i = 0; i < len; i++) {
    const gAmp = 0.5 * (Math.abs(gL[i]) + Math.abs(gR[i]));
    const oAmp = 0.5 * (Math.abs(oL[i]) + Math.abs(oR[i]));
    envG += alpha * (gAmp - envG);
    envO += alpha * (oAmp - envO);

    // Slight bias toward guitar since distorted guitar harmonics are the #1 false-positive vocal bleed
    const wg = envG * 1.35 + 1e-6;
    const wo = envO + 1e-6;
    const ratioG = wg / (wg + wo);
    const ratioO = 1 - ratioG;

    ngL[i] = gL[i] + rL[i] * ratioG;
    ngR[i] = gR[i] + rR[i] * ratioG;
    noL[i] = oL[i] + rL[i] * ratioO;
    noR[i] = oR[i] + rR[i] * ratioO;
  }

  return { guitar: newGuitar, other: newOther };
}

/**
 * MVSEP/UVR5-style Two-Stage Cascaded Pipeline:
 *   Stage 1: Dedicated UVR MDX-Net Vocal/Instrumental isolation (Metal HQ5, Voc_FT, or Ensemble)
 *            producing exact phase-coherent `instrumental = mix - vocals`.
 *            While Stage 1 runs inference, Stage 2 weights are downloaded in the background.
 *   Stage 2: HTDemucs 6-Stem ('cascade-fast', 5-8x faster) OR BS-RoFormer-SW 6-Stem ('cascade', max purity)
 *            runs EXCLUSIVELY on the vocal-free `instrumental`.
 *            Residual "vocal" energy detected on Stage 2 is cleanly reabsorbed into guitar/other.
 */
async function runCascadeInference(
  sourceBuffer: AudioBuffer,
  audioCtx: BaseAudioContext,
  stage1Profile: Stage1Profile,
  stage2Model: 'htdemucs' | 'roformer',
  onProgress?: (p: SeparationProgress) => void,
  signal?: AbortSignal
): Promise<NeuralSixStems> {
  const cacheKey = `${stage2Model}:${stage1Profile}`;
  const cachedMap = cascadeTrackCache.get(sourceBuffer);
  if (cachedMap?.has(cacheKey)) {
    onProgress?.({
      stage: 'separating',
      label: 'Riutilizzo stem dalla memoria...',
      percent: 86,
    });
    return cachedMap.get(cacheKey)!;
  }

  const [ort, webgpuAvailable, stereo44] = await Promise.all([
    loadOrt(),
    detectWebGpuSupport(),
    resampleTo44100Stereo(sourceBuffer),
  ]);

  if (signal?.aborted) {
    throw new DOMException('Separazione annullata', 'AbortError');
  }

  // Stage 1: Dedicated vocal/instrumental isolation + background prefetch of Stage 2
  const stage1 = await runStage1VocalSeparation(
    ort,
    stereo44,
    audioCtx,
    stage1Profile,
    webgpuAvailable,
    [4, 42],
    onProgress,
    signal,
    () => startStage2Prefetch(stage2Model, webgpuAvailable)
  );

  // Stage 2: Separate instruments on the vocal-free instrumental!
  const stage2Title =
    stage2Model === 'roformer' ? 'BS-RoFormer-SW 6-Stem' : 'HTDemucs 6-Stem';
  onProgress?.({
    stage: 'analyzing',
    label: `Stadio 2 · avvio ${stage2Title} sullo strumentale senza voce...`,
    percent: 44,
  });

  const stage2 =
    stage2Model === 'roformer'
      ? await runRoformerInference(
          stage1.instrumental,
          audioCtx,
          onProgress,
          signal,
          [46, 87],
          'Stadio 2 (BS-RoFormer su strumentale)'
        )
      : await runHtdemucsInference(
          stage1.instrumental,
          audioCtx,
          onProgress,
          signal,
          [46, 87],
          'Stadio 2 (HTDemucs su strumentale)'
        );

  // Energy-conserving reabsorption of Stage 2 false-positive vocal harmonics into guitar/other
  const { guitar, other } = reabsorbResidualVocals(
    audioCtx,
    stage2.stems.vocals,
    stage2.stems.guitar,
    stage2.stems.other
  );

  const result: NeuralSixStems = {
    sampleRate: MODEL_SAMPLE_RATE,
    backend: stage1.backend === 'webgpu' && stage2.backend === 'webgpu' ? 'webgpu' : stage2.backend,
    stems: {
      vocals: stage1.vocals,
      drums: stage2.stems.drums,
      bass: stage2.stems.bass,
      guitar,
      piano: stage2.stems.piano,
      other,
    },
  };

  let map = cascadeTrackCache.get(sourceBuffer);
  if (!map) {
    map = new Map();
    cascadeTrackCache.set(sourceBuffer, map);
  }
  map.set(cacheKey, result);
  return result;
}

/**
 * Unified Neural Stem Separator supporting:
 *   - 'cascade-fast' (default): Stage 1 UVR MDX-Net -> Stage 2 HTDemucs 6-Stem (4-8x faster)
 *   - 'cascade': Stage 1 UVR MDX-Net -> Stage 2 BS-RoFormer-SW 6-Stem (max studio quality)
 *   - 'htdemucs': Single-pass Meta HTDemucs 6-Stem
 * With hybrid 8-stem Drum Kit and 10-stem 3-Guitar spatial sub-splitters on the isolated stems.
 */
export async function separateAudioBufferNeural(
  sourceBuffer: AudioBuffer,
  audioCtx: BaseAudioContext,
  modelId: NeuralModelId,
  options: SeparateOptions & { stage1Profile?: Stage1Profile }
): Promise<SeparatedTrack> {
  const { onProgress, signal, mode, stage1Profile = 'metal' } = options;
  const activeStems = SEPARATION_MODE_CONFIG[mode].stems;

  const neural =
    modelId === 'cascade-fast'
      ? await runCascadeInference(
          sourceBuffer,
          audioCtx,
          stage1Profile,
          'htdemucs',
          onProgress,
          signal
        )
      : modelId === 'cascade'
        ? await runCascadeInference(
            sourceBuffer,
            audioCtx,
            stage1Profile,
            'roformer',
            onProgress,
            signal
          )
        : await runHtdemucsInference(sourceBuffer, audioCtx, onProgress, signal);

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
    engineUsed: modelId,
    engineBackend: neural.backend,
    activeStems,
    stems: outBuffers,
    peaks,
    clickBuffer,
    clickPeaks,
    masterPeaks,
  };
}
