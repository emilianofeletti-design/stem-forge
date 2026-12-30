import type { SeparationProgress, Stage1Profile } from '../types/audio';
import { isModelCachedInOpfs, loadOrFetchModelBytes } from './modelCache';
import { MdxStftProcessor, type MdxModelSpec } from './mdxStft';
import {
  isWebGpuBroken,
  isWebGpuDeviceLostError,
  markWebGpuBroken,
} from './webgpuState';

type OrtModule = typeof import('onnxruntime-web/webgpu');

interface MdxModelConfig extends MdxModelSpec {
  id: 'voc_ft' | 'inst_hq5_metal';
  title: string;
  url: string;
  cacheKey: string;
  expectedBytes: number;
  primaryStem: 'vocals' | 'instrumental';
}

const MDX_MODELS: Record<'voc_ft' | 'inst_hq5_metal', MdxModelConfig> = {
  voc_ft: {
    id: 'voc_ft',
    title: 'UVR MDX-Net Voc_FT',
    url: 'https://huggingface.co/aaatmy/uvr-mdx-net-onnx/resolve/main/UVR-MDX-NET-Voc_FT.onnx',
    cacheKey: 'UVR-MDX-NET-Voc_FT.onnx',
    expectedBytes: 66_762_490,
    nFft: 7680,
    hop: 1024,
    dimF: 3072,
    dimT: 256,
    compensate: 1.021,
    primaryStem: 'vocals',
  },
  inst_hq5_metal: {
    id: 'inst_hq5_metal',
    title: 'UVR MDX-Net Inst HQ5 Metal',
    url: 'https://huggingface.co/ArtyomSubDiv/UVR_MDX_NET_Inst_HQ_5_FT_Metal/resolve/main/UVR_MDX_NET_Inst_HQ_5_FT_Metal.onnx',
    cacheKey: 'UVR_MDX_NET_Inst_HQ_5_FT_Metal.onnx',
    expectedBytes: 59_088_274,
    nFft: 5120,
    hop: 1024,
    dimF: 2560,
    dimT: 256,
    compensate: 1.01,
    primaryStem: 'instrumental',
  },
};

export interface Stage1SeparationResult {
  vocals: AudioBuffer;
  instrumental: AudioBuffer;
  sampleRate: number;
  backend: 'webgpu' | 'wasm';
  profile: Stage1Profile;
}

const mdxSessionPool = new Map<
  string,
  {
    session: import('onnxruntime-web/webgpu').InferenceSession;
    backend: 'webgpu' | 'wasm';
  }
>();

// Per-track WeakMap cache keyed by sourceBuffer -> profile -> Stage1SeparationResult
const stage1TrackCache = new WeakMap<
  AudioBuffer,
  Partial<Record<Stage1Profile, Stage1SeparationResult>>
>();

function formatEta(etaSec?: number): string {
  if (!etaSec || !Number.isFinite(etaSec) || etaSec <= 1) return '';
  if (etaSec < 60) return ` · ~${Math.ceil(etaSec)}s`;
  const m = Math.floor(etaSec / 60);
  const s = Math.ceil(etaSec % 60);
  return ` · ~${m}m ${s}s`;
}

export async function getMdxCacheStatus(): Promise<{
  vocFtCached: boolean;
  metalHq5Cached: boolean;
}> {
  const [vocFtCached, metalHq5Cached] = await Promise.all([
    mdxSessionPool.has(MDX_MODELS.voc_ft.cacheKey)
      ? Promise.resolve(true)
      : isModelCachedInOpfs(MDX_MODELS.voc_ft.cacheKey),
    mdxSessionPool.has(MDX_MODELS.inst_hq5_metal.cacheKey)
      ? Promise.resolve(true)
      : isModelCachedInOpfs(MDX_MODELS.inst_hq5_metal.cacheKey),
  ]);
  return { vocFtCached, metalHq5Cached };
}

async function getOrCreateMdxSession(
  ort: OrtModule,
  cfg: MdxModelConfig,
  webgpuAvailable: boolean,
  progressRange: [number, number],
  onProgress?: (p: SeparationProgress) => void,
  signal?: AbortSignal
): Promise<{
  session: import('onnxruntime-web/webgpu').InferenceSession;
  backend: 'webgpu' | 'wasm';
}> {
  const hit = mdxSessionPool.get(cfg.cacheKey);
  if (hit && !(hit.backend === 'webgpu' && (!webgpuAvailable || isWebGpuBroken()))) {
    return hit;
  }
  if (hit && hit.backend === 'webgpu') {
    mdxSessionPool.delete(cfg.cacheKey);
  }

  const [pStart, pEnd] = progressRange;
  const bytes = await loadOrFetchModelBytes({
    url: cfg.url,
    cacheKey: cfg.cacheKey,
    expectedBytes: cfg.expectedBytes,
    signal,
    onProgress: (p) => {
      if (p.phase === 'cache-hit') {
        onProgress?.({
          stage: 'downloading',
          label: `Stadio 1 · caricamento ${cfg.title} da cache OPFS...`,
          percent: Math.round(pStart + (pEnd - pStart) * 0.6),
        });
      } else if (p.phase === 'fetching') {
        const mbDone = (p.loadedBytes / (1024 * 1024)).toFixed(0);
        const mbTot = (p.totalBytes / (1024 * 1024)).toFixed(0);
        const spd = p.speedMbps ? ` · ${p.speedMbps.toFixed(1)} MB/s` : '';
        const frac = Math.min(1, p.loadedBytes / Math.max(1, p.totalBytes));
        onProgress?.({
          stage: 'downloading',
          label: `Stadio 1 · download ${cfg.title} (${mbDone}/${mbTot} MB${spd}${formatEta(p.etaSec)})...`,
          percent: Math.round(pStart + frac * (pEnd - pStart)),
        });
      }
    },
  });

  if (signal?.aborted) {
    throw new DOMException('Separazione annullata', 'AbortError');
  }

  onProgress?.({
    stage: 'analyzing',
    label: webgpuAvailable
      ? `Stadio 1 · compilazione ${cfg.title} su WebGPU...`
      : `Stadio 1 · inizializzazione ${cfg.title} su WASM...`,
    percent: Math.round(pEnd),
  });

  const canUseWebGpu = webgpuAvailable && !isWebGpuBroken();
  if (canUseWebGpu) {
    try {
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'basic',
        enableMemPattern: false,
      });
      const entry = { session, backend: 'webgpu' as const };
      mdxSessionPool.set(cfg.cacheKey, entry);
      return entry;
    } catch {
      markWebGpuBroken();
      // Fallback transparently to WASM CPU execution
    }
  }

  const wasmSession = await ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  const entry = { session: wasmSession, backend: 'wasm' as const };
  mdxSessionPool.set(cfg.cacheKey, entry);
  return entry;
}

/**
 * Runs a single UVR MDX-Net ONNX model over a stereo 44.1 kHz signal.
 * Returns the primary stem waveform (scaled by `compensate`), exact length `mixL.length`.
 * Parity verified with `nomadkaraoke/python-audio-separator` (`mdx_separator.py`).
 */
async function runSingleMdxModel(
  ort: OrtModule,
  cfg: MdxModelConfig,
  mixL: Float32Array,
  mixR: Float32Array,
  webgpuAvailable: boolean,
  progressRange: [number, number],
  stageLabelPrefix: string,
  onProgress?: (p: SeparationProgress) => void,
  signal?: AbortSignal,
  enableDenoise = false,
  onModelDownloaded?: () => void
): Promise<{ outL: Float32Array; outR: Float32Array; backend: 'webgpu' | 'wasm' }> {
  const [dlStart, runEnd] = progressRange;
  const dlEnd = dlStart + (runEnd - dlStart) * 0.25;

  const { session, backend } = await getOrCreateMdxSession(
    ort,
    cfg,
    webgpuAvailable,
    [dlStart, dlEnd],
    onProgress,
    signal
  );

  // Trigger Stage 2 background download while Stage 1 computes on GPU/CPU
  onModelDownloaded?.();

  const stft = new MdxStftProcessor(cfg);
  const totalLen = mixL.length;
  const chunkSize = stft.chunkSize; // 261,120 (5.92 s)
  const trim = stft.halfNfft;
  const genSize = chunkSize - 2 * trim;
  const endPad = genSize + trim - (totalLen % genSize);
  const paddedLen = trim + totalLen + endPad;

  const padMixL = new Float32Array(paddedLen);
  const padMixR = new Float32Array(paddedLen);
  padMixL.set(mixL, trim);
  padMixR.set(mixR, trim);

  // 12% overlap cuts chunk count ~15% vs 25% while keeping smooth Hann transitions
  const overlap = 0.12;
  const step = Math.floor((1 - overlap) * chunkSize);
  const numChunks = Math.max(1, Math.ceil(paddedLen / step));

  const accL = new Float32Array(paddedLen);
  const accR = new Float32Array(paddedLen);
  const divider = new Float32Array(paddedLen);

  // Reusable per-chunk buffers
  const chunkL = new Float32Array(chunkSize);
  const chunkR = new Float32Array(chunkSize);
  const specLen = 4 * cfg.dimF * cfg.dimT;
  const specBuf = new Float32Array(specLen);
  const negSpecBuf = new Float32Array(specLen);
  const predSpecBuf = new Float32Array(specLen);
  const predL = new Float32Array(chunkSize);
  const predR = new Float32Array(chunkSize);

  const hannFull = new Float32Array(chunkSize);
  for (let i = 0; i < chunkSize; i++) {
    hannFull[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / Math.max(1, chunkSize - 1)));
  }

  // UVR denoise ((f(+x)-f(-x))/2) doubles runtime; opt-in only for max quality.
  const useDenoise = enableDenoise;
  const inputName = session.inputNames[0] || 'input';
  const outputName = session.outputNames[0] || 'output';
  const yieldToUI = (ms = 0) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));

  try {
    let avgChunkMs = 0;
    let chunkIdx = 0;

    for (let start = 0; start < paddedLen; start += step) {
      if (signal?.aborted) {
        throw new DOMException('Separazione annullata', 'AbortError');
      }

      const end = Math.min(start + chunkSize, paddedLen);
      const actualLen = end - start;
      if (actualLen <= 0) break;

      chunkL.fill(0);
      chunkR.fill(0);
      chunkL.set(padMixL.subarray(start, end), 0);
      chunkR.set(padMixR.subarray(start, end), 0);

      const etaStr =
        avgChunkMs > 0 ? formatEta(((numChunks - chunkIdx) * avgChunkMs) / 1000) : '';
      const pct = Math.round(dlEnd + (chunkIdx / numChunks) * (runEnd - dlEnd));
      onProgress?.({
        stage: 'separating',
        label: `${stageLabelPrefix} · blocco ${chunkIdx + 1}/${numChunks} (${backend === 'webgpu' ? 'WebGPU' : 'WASM'}${useDenoise ? ' · Denoise' : ''}${etaStr})...`,
        percent: pct,
      });
      // Give the GPU driver 16 ms breathing room on WebGPU to prevent Windows TDR resets
      await yieldToUI(backend === 'webgpu' ? 16 : 0);

      const t0 = performance.now();
      stft.forward(chunkL, chunkR, specBuf);

      const posInput = new ort.Tensor('float32', specBuf, [1, 4, cfg.dimF, cfg.dimT]);
      let posOut: import('onnxruntime-web/webgpu').Tensor | null = null;
      try {
        const posRes = await session.run({ [inputName]: posInput });
        posOut = posRes[outputName];
        const posData = (await posOut.getData()) as Float32Array;

        if (useDenoise) {
          for (let k = 0; k < specLen; k++) {
            negSpecBuf[k] = -specBuf[k];
          }
          const negInput = new ort.Tensor('float32', negSpecBuf, [1, 4, cfg.dimF, cfg.dimT]);
          let negOut: import('onnxruntime-web/webgpu').Tensor | null = null;
          try {
            const negRes = await session.run({ [inputName]: negInput });
            negOut = negRes[outputName];
            const negData = (await negOut.getData()) as Float32Array;
            for (let k = 0; k < specLen; k++) {
              predSpecBuf[k] = 0.5 * posData[k] - 0.5 * negData[k];
            }
          } finally {
            negInput.dispose();
            negOut?.dispose();
          }
        } else {
          predSpecBuf.set(posData);
        }
      } finally {
        posInput.dispose();
        posOut?.dispose();
      }

      stft.inverse(predSpecBuf, predL, predR);

      if (actualLen === chunkSize) {
        for (let i = 0; i < actualLen; i++) {
          const w = hannFull[i];
          accL[start + i] += predL[i] * w;
          accR[start + i] += predR[i] * w;
          divider[start + i] += w;
        }
      } else {
        const denom = Math.max(1, actualLen - 1);
        for (let i = 0; i < actualLen; i++) {
          const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
          accL[start + i] += predL[i] * w;
          accR[start + i] += predR[i] * w;
          divider[start + i] += w;
        }
      }

      const ms = performance.now() - t0;
      avgChunkMs = avgChunkMs === 0 ? ms : avgChunkMs * 0.75 + ms * 0.25;
      chunkIdx++;
    }
  } catch (err) {
    if (backend === 'webgpu' && isWebGpuDeviceLostError(err)) {
      markWebGpuBroken();
      mdxSessionPool.delete(cfg.cacheKey);
      onProgress?.({
        stage: 'analyzing',
        label: `WebGPU interrotta (memoria/driver GPU), recupero automatico su CPU (WASM)...`,
        percent: Math.round(dlEnd),
      });
      return runSingleMdxModel(
        ort,
        cfg,
        mixL,
        mixR,
        false,
        progressRange,
        stageLabelPrefix,
        onProgress,
        signal,
        false
      );
    }
    throw err;
  }

  const outL = new Float32Array(totalLen);
  const outR = new Float32Array(totalLen);
  const comp = cfg.compensate;
  for (let i = 0; i < totalLen; i++) {
    const p = trim + i;
    const invW = divider[p] > 1e-8 ? comp / divider[p] : 0;
    outL[i] = accL[p] * invW;
    outR[i] = accR[p] * invW;
  }

  return { outL, outR, backend };
}

/**
 * Stage 1 of the MVSEP/UVR5 Cascaded Pipeline:
 * Dedicated Vocal / Instrumental separation using UVR MDX-Net models.
 * Returns exact phase-coherent `(vocals, instrumental)` where `vocals + instrumental === mix`.
 */
export async function runStage1VocalSeparation(
  ort: OrtModule,
  stereo44: AudioBuffer,
  audioCtx: BaseAudioContext,
  profile: Stage1Profile,
  webgpuAvailable: boolean,
  progressRange: [number, number],
  onProgress?: (p: SeparationProgress) => void,
  signal?: AbortSignal,
  onModelDownloaded?: () => void
): Promise<Stage1SeparationResult> {
  const cachedByProfile = stage1TrackCache.get(stereo44);
  if (cachedByProfile?.[profile]) {
    onProgress?.({
      stage: 'separating',
      label: 'Stadio 1 · riutilizzo Voce/Strumentale dalla memoria...',
      percent: Math.round(progressRange[1]),
    });
    return cachedByProfile[profile]!;
  }

  const inL = stereo44.getChannelData(0);
  const inR = stereo44.numberOfChannels > 1 ? stereo44.getChannelData(1) : inL;
  const totalLen = stereo44.length;

  const vocL = new Float32Array(totalLen);
  const vocR = new Float32Array(totalLen);
  const instL = new Float32Array(totalLen);
  const instR = new Float32Array(totalLen);

  let backend: 'webgpu' | 'wasm' = webgpuAvailable ? 'webgpu' : 'wasm';

  if (profile === 'balanced') {
    const res = await runSingleMdxModel(
      ort,
      MDX_MODELS.voc_ft,
      inL,
      inR,
      webgpuAvailable,
      progressRange,
      'Stadio 1 (UVR Voc_FT)',
      onProgress,
      signal,
      false,
      onModelDownloaded
    );
    backend = res.backend;
    vocL.set(res.outL);
    vocR.set(res.outR);
    for (let i = 0; i < totalLen; i++) {
      instL[i] = inL[i] - vocL[i];
      instR[i] = inR[i] - vocR[i];
    }
  } else if (profile === 'metal') {
    const res = await runSingleMdxModel(
      ort,
      MDX_MODELS.inst_hq5_metal,
      inL,
      inR,
      webgpuAvailable,
      progressRange,
      'Stadio 1 (UVR Metal HQ5)',
      onProgress,
      signal,
      false,
      onModelDownloaded
    );
    backend = res.backend;
    instL.set(res.outL);
    instR.set(res.outR);
    for (let i = 0; i < totalLen; i++) {
      vocL[i] = inL[i] - instL[i];
      vocR[i] = inR[i] - instR[i];
    }
  } else {
    // True UVR5/MVSEP Stage 1 Ensemble: average Voc_FT + Metal HQ5 for minimum vocal/guitar bleed
    const mid = Math.round(progressRange[0] + (progressRange[1] - progressRange[0]) * 0.5);
    const resVoc = await runSingleMdxModel(
      ort,
      MDX_MODELS.voc_ft,
      inL,
      inR,
      webgpuAvailable,
      [progressRange[0], mid],
      'Stadio 1A Ensemble (UVR Voc_FT)',
      onProgress,
      signal,
      false
    );
    const resMetal = await runSingleMdxModel(
      ort,
      MDX_MODELS.inst_hq5_metal,
      inL,
      inR,
      webgpuAvailable,
      [mid, progressRange[1]],
      'Stadio 1B Ensemble (UVR Metal HQ5)',
      onProgress,
      signal,
      false,
      onModelDownloaded
    );
    backend = resVoc.backend === 'webgpu' && resMetal.backend === 'webgpu' ? 'webgpu' : 'wasm';

    for (let i = 0; i < totalLen; i++) {
      // Combine direct vocal estimate from Voc_FT with residual vocal estimate (mix - Inst_HQ5_Metal)
      const vFromMetalL = inL[i] - resMetal.outL[i];
      const vFromMetalR = inR[i] - resMetal.outR[i];
      vocL[i] = 0.5 * resVoc.outL[i] + 0.5 * vFromMetalL;
      vocR[i] = 0.5 * resVoc.outR[i] + 0.5 * vFromMetalR;
      // Phase-coherent instrumental guarantees vocals + instrumental === original mix
      instL[i] = inL[i] - vocL[i];
      instR[i] = inR[i] - vocR[i];
    }
  }

  const vocals = audioCtx.createBuffer(2, totalLen, stereo44.sampleRate);
  vocals.getChannelData(0).set(vocL);
  vocals.getChannelData(1).set(vocR);

  const instrumental = audioCtx.createBuffer(2, totalLen, stereo44.sampleRate);
  instrumental.getChannelData(0).set(instL);
  instrumental.getChannelData(1).set(instR);

  const result: Stage1SeparationResult = {
    vocals,
    instrumental,
    sampleRate: stereo44.sampleRate,
    backend,
    profile,
  };

  const existing = stage1TrackCache.get(stereo44) ?? {};
  existing[profile] = result;
  stage1TrackCache.set(stereo44, existing);
  return result;
}
