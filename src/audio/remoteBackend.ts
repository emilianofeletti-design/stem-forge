import {
  SEPARATION_MODE_CONFIG,
  createInitialClickSettings,
  type SeparatedTrack,
  type StemId,
} from '../types/audio';
import { detectBpmAndOffset, generateClickBuffer } from './clickTrack';
import {
  extractPeaks,
  splitDrumsStem,
  splitGuitarStem,
  type SeparateOptions,
} from './stemSeparator';
import { encodeAudioBufferToWav } from './wavExporter';

export const SERVER_URL_STORAGE_KEY = 'stemforge_ai_server_url';
export const SERVER_KEY_STORAGE_KEY = 'stemforge_ai_server_key';
export const DEFAULT_LOCAL_SERVER_URL = 'http://localhost:8000';

export type RemotePipeline = 'cascade' | 'cascade-fast' | 'roformer' | 'htdemucs';

export interface RemoteServerHealth {
  ok: boolean;
  device: string;
  cuda: boolean;
  gpuName: string | null;
  loadedModels: string[];
  preloading?: boolean;
  activeJobs?: number;
  localMode?: boolean;
  idleShutdownSec?: number;
  stage1Model?: string;
  stage2Model?: string;
  fastStage2Model?: string;
  latencyMs: number;
  error?: string;
}

export function isLocalServerUrl(rawUrl: string): boolean {
  const normalized = normalizeServerUrl(rawUrl);
  if (!normalized) return false;
  try {
    const parsed = new URL(normalized);
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

interface RemoteSixStems {
  sampleRate: number;
  device: string;
  gpuName: string | null;
  elapsedSec: number;
  stems: Record<'vocals' | 'drums' | 'bass' | 'guitar' | 'piano' | 'other', AudioBuffer>;
}

const SIX_KEYS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'] as const;
type SixKey = (typeof SIX_KEYS)[number];

// Cache decoded 6-stem server outputs per source AudioBuffer + server/pipeline key
// so switching between 4 / 6 / 8 / 10 stems is instantaneous without re-uploading!
const remoteTrackCache = new WeakMap<AudioBuffer, Map<string, RemoteSixStems>>();

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

export function isValidServerUrl(raw: string): boolean {
  const normalized = normalizeServerUrl(raw);
  if (!normalized) return false;
  try {
    const parsed = new URL(normalized);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function getSavedServerConfig(): { url: string; apiKey: string } {
  try {
    return {
      url: localStorage.getItem(SERVER_URL_STORAGE_KEY) || '',
      apiKey: localStorage.getItem(SERVER_KEY_STORAGE_KEY) || '',
    };
  } catch {
    return { url: '', apiKey: '' };
  }
}

export function saveServerConfig(url: string, apiKey: string): void {
  try {
    const cleanUrl = url.trim() ? normalizeServerUrl(url) : '';
    if (cleanUrl) {
      localStorage.setItem(SERVER_URL_STORAGE_KEY, cleanUrl);
    } else {
      localStorage.removeItem(SERVER_URL_STORAGE_KEY);
    }
    const cleanKey = apiKey.trim();
    if (cleanKey) {
      localStorage.setItem(SERVER_KEY_STORAGE_KEY, cleanKey);
    } else {
      localStorage.removeItem(SERVER_KEY_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota/privacy errors
  }
}

export async function checkRemoteServerHealth(
  rawUrl: string,
  timeoutMs = 8000
): Promise<RemoteServerHealth> {
  const base = normalizeServerUrl(rawUrl);
  if (!isValidServerUrl(base)) {
    return {
      ok: false,
      device: 'unknown',
      cuda: false,
      gpuName: null,
      loadedModels: [],
      latencyMs: 0,
      error: 'Inserisci un URL valido (es. https://...modal.run oppure http://localhost:8000).',
    };
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const t0 = performance.now();

  try {
    const res = await fetch(`${base}/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    const latencyMs = Math.round(performance.now() - t0);
    if (!res.ok) {
      return {
        ok: false,
        device: 'unknown',
        cuda: false,
        gpuName: null,
        loadedModels: [],
        latencyMs,
        error: `Il server ha risposto con errore HTTP ${res.status}.`,
      };
    }
    const data = (await res.json()) as {
      status?: string;
      device?: string;
      cuda?: boolean;
      gpuName?: string | null;
      loadedModels?: string[];
      preloading?: boolean;
      activeJobs?: number;
      localMode?: boolean;
      idleShutdownSec?: number;
      stage1Model?: string;
      stage2Model?: string;
      fastStage2Model?: string;
    };
    if (data.status !== 'ok') {
      return {
        ok: false,
        device: data.device || 'unknown',
        cuda: Boolean(data.cuda),
        gpuName: data.gpuName ?? null,
        loadedModels: Array.isArray(data.loadedModels) ? data.loadedModels : [],
        latencyMs,
        error: 'Risposta /health non valida dal server.',
      };
    }
    return {
      ok: true,
      device: data.device || 'cpu',
      cuda: Boolean(data.cuda),
      gpuName: data.gpuName ?? null,
      loadedModels: Array.isArray(data.loadedModels) ? data.loadedModels : [],
      preloading: Boolean(data.preloading),
      activeJobs: typeof data.activeJobs === 'number' ? data.activeJobs : 0,
      localMode: Boolean(data.localMode),
      idleShutdownSec:
        typeof data.idleShutdownSec === 'number' ? data.idleShutdownSec : 0,
      stage1Model: data.stage1Model,
      stage2Model: data.stage2Model,
      fastStage2Model: data.fastStage2Model,
      latencyMs,
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - t0);
    const isTimeout = err instanceof DOMException && err.name === 'AbortError';
    return {
      ok: false,
      device: 'unknown',
      cuda: false,
      gpuName: null,
      loadedModels: [],
      latencyMs,
      error: isTimeout
        ? 'Timeout connessione: il server GPU potrebbe essere in avvio a freddo, riprova tra qualche secondo.'
        : 'Server non raggiungibile. Se usi il PC locale clicca "Avvia Server Locale" oppure verifica URL e CORS.',
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function sendServerHeartbeat(rawUrl: string): Promise<boolean> {
  const base = normalizeServerUrl(rawUrl);
  if (!isValidServerUrl(base)) return false;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(`${base}/heartbeat`, {
      method: 'POST',
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function shutdownLocalServer(
  rawUrl: string,
  apiKey = ''
): Promise<boolean> {
  const base = normalizeServerUrl(rawUrl);
  if (!isValidServerUrl(base)) return false;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 4000);
  try {
    const headers: Record<string, string> = {};
    if (apiKey.trim()) {
      headers.Authorization = `Bearer ${apiKey.trim()}`;
    }
    const res = await fetch(`${base}/api/shutdown`, {
      method: 'POST',
      headers,
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

function sumAudioBuffers(
  audioCtx: BaseAudioContext,
  buffers: AudioBuffer[]
): AudioBuffer {
  const ref = buffers[0];
  const length = ref.length;
  const sampleRate = ref.sampleRate;
  const out = audioCtx.createBuffer(2, length, sampleRate);
  const oL = out.getChannelData(0);
  const oR = out.getChannelData(1);

  for (const buf of buffers) {
    const bL = buf.getChannelData(0);
    const bR = buf.numberOfChannels > 1 ? buf.getChannelData(1) : bL;
    const n = Math.min(length, buf.length);
    for (let i = 0; i < n; i++) {
      oL[i] += bL[i];
      oR[i] += bR[i];
    }
  }
  for (let i = 0; i < length; i++) {
    if (oL[i] > 1) oL[i] = 1;
    else if (oL[i] < -1) oL[i] = -1;
    if (oR[i] > 1) oR[i] = 1;
    else if (oR[i] < -1) oR[i] = -1;
  }
  return out;
}

function postSeparateWithUploadProgress(
  endpointUrl: string,
  formData: FormData,
  apiKey: string,
  signal: AbortSignal | undefined,
  onUploadProgress: (fraction: number) => void,
  onProcessingStart: () => void
): Promise<{
  jobId: string;
  sampleRate: number;
  duration: number;
  elapsedSec: number;
  device: string;
  gpuName: string | null;
  pipeline: string;
  stems: Record<string, string>;
}> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', endpointUrl, true);
    if (apiKey.trim()) {
      xhr.setRequestHeader('Authorization', `Bearer ${apiKey.trim()}`);
    }
    // Allow generous timeout for long tracks / cold GPU start
    xhr.timeout = 10 * 60 * 1000;

    const onAbort = () => xhr.abort();
    if (signal) {
      if (signal.aborted) {
        reject(new DOMException('Separazione annullata', 'AbortError'));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        const frac = Math.min(1, ev.loaded / ev.total);
        onUploadProgress(frac);
        if (frac >= 0.999) {
          onProcessingStart();
        }
      }
    };

    xhr.upload.onload = () => {
      onProcessingStart();
    };

    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch {
          reject(new Error('Risposta JSON non valida dal server AI.'));
        }
        return;
      }
      let detail = `Errore server HTTP ${xhr.status}`;
      try {
        const errJson = JSON.parse(xhr.responseText) as { detail?: string };
        if (errJson.detail) detail = errJson.detail;
      } catch {
        // Keep generic message
      }
      if (xhr.status === 401) {
        detail = 'API key del server AI mancante o non valida.';
      }
      reject(new Error(detail));
    };

    xhr.onerror = () => {
      cleanup();
      reject(
        new Error('Connessione al server AI interrotta. Verifica URL, rete e CORS.')
      );
    };

    xhr.ontimeout = () => {
      cleanup();
      reject(new Error('Timeout dal server AI durante la separazione.'));
    };

    xhr.onabort = () => {
      cleanup();
      reject(new DOMException('Separazione annullata', 'AbortError'));
    };

    xhr.send(formData);
  });
}

export interface RemoteSeparateOptions extends SeparateOptions {
  serverUrl: string;
  apiKey?: string;
  pipeline?: RemotePipeline;
}

export async function separateViaRemoteServer(
  sourceBuffer: AudioBuffer,
  audioCtx: BaseAudioContext,
  options: RemoteSeparateOptions
): Promise<SeparatedTrack> {
  const {
    serverUrl,
    apiKey = '',
    pipeline = 'cascade',
    mode,
    onProgress,
    signal,
  } = options;

  const base = normalizeServerUrl(serverUrl);
  if (!isValidServerUrl(base)) {
    throw new Error(
      'Configura prima l’URL del Server AI (GPU) nel pannello motore qui sopra.'
    );
  }

  const activeStems = SEPARATION_MODE_CONFIG[mode].stems;
  const cacheKey = `${base}|${pipeline}`;

  let trackMap = remoteTrackCache.get(sourceBuffer);
  let sixResult = trackMap?.get(cacheKey);

  if (sixResult) {
    onProgress?.({
      stage: 'finalizing',
      label: `Riconfigurazione istantanea da stem Server AI in memoria (${activeStems.length} stem)...`,
      percent: 78,
    });
  } else {
    onProgress?.({
      stage: 'analyzing',
      label: 'Codifica audio stereo WAV per invio al Server AI...',
      percent: 6,
    });

    const wavBlob = encodeAudioBufferToWav(sourceBuffer);
    const formData = new FormData();
    formData.append('file', wavBlob, 'audio.wav');
    // Always request 6 stems once so switching 4 / 6 / 8 / 10 stems later is instant!
    formData.append('mode', '6-stems');
    formData.append('pipeline', pipeline);

    let processingTimer: number | null = null;
    let fakePct = 28;
    const stopProcessingTicker = () => {
      if (processingTimer !== null) {
        window.clearInterval(processingTimer);
        processingTimer = null;
      }
    };

    try {
      const response = await postSeparateWithUploadProgress(
        `${base}/api/separate`,
        formData,
        apiKey,
        signal,
        (frac) => {
          onProgress?.({
            stage: 'downloading',
            label: `Invio audio al Server AI (${Math.round(frac * 100)}%)...`,
            percent: Math.round(8 + frac * 18),
          });
        },
        () => {
          if (processingTimer !== null) return;
          const pipelineLabel =
            pipeline === 'cascade-fast'
              ? 'Cascata GPU veloce (RoFormer → HTDemucs)'
              : 'Cascata GPU Max (BS-RoFormer ep_317 → BS-RoFormer-SW)';
          onProgress?.({
            stage: 'separating',
            label: `Separazione sul server (${pipelineLabel})...`,
            percent: 28,
          });
          processingTimer = window.setInterval(() => {
            fakePct = Math.min(72, fakePct + 2);
            onProgress?.({
              stage: 'separating',
              label: `Modelli caldi in memoria sul server: elaborazione 6 stem...`,
              percent: fakePct,
            });
          }, 900);
        }
      );

      stopProcessingTicker();

      const missing = SIX_KEYS.filter((k) => !response.stems[k]);
      if (missing.length === SIX_KEYS.length) {
        throw new Error('Il server non ha restituito nessuno stem audio.');
      }

      onProgress?.({
        stage: 'downloading',
        label: `Download stem dal server (${response.elapsedSec}s su ${response.gpuName || response.device.toUpperCase()})...`,
        percent: 76,
      });

      // Download & decode all returned WAV stems in parallel
      const decodedMap: Partial<Record<SixKey, AudioBuffer>> = {};
      let completed = 0;
      const presentKeys = SIX_KEYS.filter((k) => Boolean(response.stems[k]));

      await Promise.all(
        presentKeys.map(async (key) => {
          const stemPath = response.stems[key];
          const url = /^https?:\/\//i.test(stemPath) ? stemPath : `${base}${stemPath}`;
          const res = await fetch(url, { signal });
          if (!res.ok) {
            throw new Error(`Impossibile scaricare lo stem "${key}" dal server (HTTP ${res.status}).`);
          }
          const bytes = await res.arrayBuffer();
          decodedMap[key] = await audioCtx.decodeAudioData(bytes);
          completed += 1;
          onProgress?.({
            stage: 'downloading',
            label: `Decodifica stem dal server (${completed}/${presentKeys.length})...`,
            percent: Math.round(76 + (completed / presentKeys.length) * 14),
          });
        })
      );

      const refBuf =
        decodedMap.vocals ||
        decodedMap.drums ||
        decodedMap.other ||
        sourceBuffer;

      const makeSilent = () =>
        audioCtx.createBuffer(2, refBuf.length, refBuf.sampleRate);

      sixResult = {
        sampleRate: refBuf.sampleRate,
        device: response.device,
        gpuName: response.gpuName,
        elapsedSec: response.elapsedSec,
        stems: {
          vocals: decodedMap.vocals ?? makeSilent(),
          drums: decodedMap.drums ?? makeSilent(),
          bass: decodedMap.bass ?? makeSilent(),
          guitar: decodedMap.guitar ?? makeSilent(),
          piano: decodedMap.piano ?? makeSilent(),
          other: decodedMap.other ?? makeSilent(),
        },
      };

      if (!trackMap) {
        trackMap = new Map();
        remoteTrackCache.set(sourceBuffer, trackMap);
      }
      trackMap.set(cacheKey, sixResult);
    } finally {
      stopProcessingTicker();
    }
  }

  // Assemble requested 4 / 6 / 8 / 10 stem configuration locally (instant!)
  const outBuffers: Partial<Record<StemId, AudioBuffer>> = {};

  if (mode === '4-stems') {
    outBuffers.vocals = sixResult.stems.vocals;
    outBuffers.drums = sixResult.stems.drums;
    outBuffers.bass = sixResult.stems.bass;
    outBuffers.other = sumAudioBuffers(audioCtx, [
      sixResult.stems.other,
      sixResult.stems.guitar,
      sixResult.stems.piano,
    ]);
  } else {
    outBuffers.vocals = sixResult.stems.vocals;
    outBuffers.bass = sixResult.stems.bass;
    outBuffers.piano = sixResult.stems.piano;
    outBuffers.other = sixResult.stems.other;

    if (mode === '8-stems' || mode === '10-stems') {
      onProgress?.({
        stage: 'finalizing',
        label: 'Scomposizione batteria neurale in Cassa, Rullante e Piatti...',
        percent: 91,
      });
      const drumKit = await splitDrumsStem(sixResult.stems.drums, audioCtx, signal);
      outBuffers.kick = drumKit.kick;
      outBuffers.snare = drumKit.snare;
      outBuffers.hihat = drumKit.hihat;
    } else {
      outBuffers.drums = sixResult.stems.drums;
    }

    if (mode === '10-stems') {
      onProgress?.({
        stage: 'finalizing',
        label: 'Scomposizione chitarra neurale in Ritmica L, Ritmica R e Solista...',
        percent: 94,
      });
      const gtrKit = await splitGuitarStem(sixResult.stems.guitar, audioCtx, signal);
      outBuffers.guitarL = gtrKit.guitarL;
      outBuffers.guitarR = gtrKit.guitarR;
      outBuffers.guitarLead = gtrKit.guitarLead;
    } else {
      outBuffers.guitar = sixResult.stems.guitar;
    }
  }

  onProgress?.({
    stage: 'finalizing',
    label: 'Rilevamento BPM, griglia Click e forme d’onda...',
    percent: 97,
  });

  const rhythmRef = outBuffers.drums ?? outBuffers.kick ?? sourceBuffer;
  const { bpm, beatOffset } = detectBpmAndOffset(rhythmRef);
  const initialClick = createInitialClickSettings(bpm, beatOffset);
  const clickBuffer = generateClickBuffer(
    audioCtx,
    sixResult.stems.vocals.duration,
    sixResult.sampleRate,
    initialClick
  );

  const peaks: Partial<Record<StemId, Float32Array>> = {};
  for (const id of activeStems) {
    if (outBuffers[id]) peaks[id] = extractPeaks(outBuffers[id]!);
  }
  const clickPeaks = extractPeaks(clickBuffer);
  const masterPeaks = extractPeaks(sourceBuffer);

  onProgress?.({
    stage: 'finalizing',
    label: `Pronto nel mixer (${sixResult.elapsedSec}s su server)`,
    percent: 100,
  });

  return {
    id: `track_${Date.now()}`,
    title: options.title,
    artist: options.artist,
    sourceType: options.sourceType,
    sourceUrl: options.sourceUrl,
    thumbnailUrl: options.thumbnailUrl,
    duration: sixResult.stems.vocals.duration,
    sampleRate: sixResult.sampleRate,
    bpm,
    beatOffset,
    mode,
    engineUsed: 'server',
    engineBackend: 'server',
    activeStems,
    stems: outBuffers,
    peaks,
    clickBuffer,
    clickPeaks,
    masterPeaks,
  };
}
