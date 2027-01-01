import {
  SEPARATION_MODE_CONFIG,
  type SeparatedTrack,
  type StemId,
} from '../types/audio';
import {
  extractPeaks,
  splitDrumsStem,
  splitGuitarStem,
  type SeparateOptions,
} from './stemSeparator';
import { encodeAudioBufferToWav } from './wavExporter';
import { decodeWavFast } from './wavDecoder';
import { encodeAudioBufferToOggOpus } from './opusEncoder';

export const SERVER_URL_STORAGE_KEY = 'stemforge_ai_server_url';
export const SERVER_KEY_STORAGE_KEY = 'stemforge_ai_server_key';
export const DEFAULT_LOCAL_SERVER_URL = 'http://localhost:8000';

export type RemotePipeline = 'cascade' | 'cascade-fast' | 'roformer' | 'htdemucs';

export interface RemoteServerHealth {
  ok: boolean;
  device: string;
  cuda: boolean;
  directml?: boolean;
  onnxProvider?: string | null;
  gpuName: string | null;
  loadedModels: string[];
  preloading?: boolean;
  activeJobs?: number;
  localMode?: boolean;
  idleShutdownSec?: number;
  stage1Model?: string;
  stage2Model?: string;
  fastStage2Model?: string;
  transcriptionReady?: boolean;
  transcriptionEngine?: string | null;
  transcriptionEngines?: string[];
  yourmt3Ready?: boolean;
  dettatoReady?: boolean;
  lyricsReady?: boolean;
  lyricsEngine?: string | null;
  guitarSplitReady?: boolean;
  latencyMs: number;
  error?: string;
}

export type LoopbackPermissionState = 'granted' | 'prompt' | 'denied' | 'unknown';

export const LOOPBACK_DENIED_MESSAGE =
  'Chrome/Edge sta bloccando l’accesso a localhost:8000 (Accesso alla rete locale negato). Clicca l’icona impostazioni a sinistra dell’indirizzo del sito nella barra in alto → attiva "Accesso alla rete locale" (o "App sul dispositivo") su Consenti → ricarica la pagina.';

export async function queryLoopbackPermissionState(): Promise<LoopbackPermissionState> {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) {
    return 'unknown';
  }
  for (const name of ['loopback-network', 'local-network-access'] as const) {
    try {
      const status = await navigator.permissions.query({
        name: name as PermissionName,
      });
      if (
        status.state === 'granted' ||
        status.state === 'prompt' ||
        status.state === 'denied'
      ) {
        return status.state;
      }
    } catch {
      // Browser does not recognize this permission name -> try next
    }
  }
  return 'unknown';
}

export async function watchLoopbackPermission(
  onChange: (state: LoopbackPermissionState) => void
): Promise<() => void> {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) {
    return () => {};
  }
  for (const name of ['loopback-network', 'local-network-access'] as const) {
    try {
      const status = await navigator.permissions.query({
        name: name as PermissionName,
      });
      const handler = () => {
        if (
          status.state === 'granted' ||
          status.state === 'prompt' ||
          status.state === 'denied'
        ) {
          onChange(status.state);
        }
      };
      status.addEventListener('change', handler);
      return () => status.removeEventListener('change', handler);
    } catch {
      // Try next permission name
    }
  }
  return () => {};
}

function withLoopbackFetchInit(url: string, init: RequestInit): RequestInit {
  if (isLocalServerUrl(url)) {
    return {
      ...init,
      targetAddressSpace: 'loopback',
    } as RequestInit;
  }
  return init;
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
  hasSixStems: boolean;
  jobId?: string;
  extraSixStemUrls?: {
    guitar?: string;
    piano?: string;
    other?: string;
  };
  stems: {
    vocals: AudioBuffer;
    drums: AudioBuffer;
    bass: AudioBuffer;
    other: AudioBuffer;
    guitar?: AudioBuffer;
    piano?: AudioBuffer;
  };
}

const SIX_KEYS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'] as const;
type SixKey = (typeof SIX_KEYS)[number];

// Cache decoded 6-stem server outputs per source AudioBuffer + server/pipeline key
// so switching between 4 / 6 / 8 / 10 stems is instantaneous without re-uploading!
const remoteTrackCache = new WeakMap<AudioBuffer, Map<string, RemoteSixStems>>();
const remoteGuitarSplitCache = new WeakMap<
  AudioBuffer,
  { guitarLead: AudioBuffer; guitarL: AudioBuffer; guitarR: AudioBuffer }
>();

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
    const saved = localStorage.getItem(SERVER_URL_STORAGE_KEY) || '';
    if (saved && !isLocalServerUrl(saved)) {
      localStorage.removeItem(SERVER_URL_STORAGE_KEY);
      localStorage.removeItem(SERVER_KEY_STORAGE_KEY);
      return { url: '', apiKey: '' };
    }
    return {
      url: saved,
      apiKey: '',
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
  rawUrl = DEFAULT_LOCAL_SERVER_URL,
  timeoutMs = 8000
): Promise<RemoteServerHealth> {
  const base = normalizeServerUrl(rawUrl || DEFAULT_LOCAL_SERVER_URL);
  if (!isValidServerUrl(base)) {
    return {
      ok: false,
      device: 'unknown',
      cuda: false,
      directml: false,
      gpuName: null,
      loadedModels: [],
      latencyMs: 0,
      error: 'Indirizzo motore locale non valido (atteso http://localhost:8000).',
    };
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const t0 = performance.now();

  try {
    const res = await fetch(
      `${base}/health`,
      withLoopbackFetchInit(base, {
        method: 'GET',
        signal: controller.signal,
      })
    );
    const latencyMs = Math.round(performance.now() - t0);
    if (!res.ok) {
      return {
        ok: false,
        device: 'unknown',
        cuda: false,
        directml: false,
        gpuName: null,
        loadedModels: [],
        latencyMs,
        error: `Il motore PC locale ha risposto con errore HTTP ${res.status}.`,
      };
    }
    const data = (await res.json()) as {
      status?: string;
      device?: string;
      cuda?: boolean;
      directml?: boolean;
      onnxProvider?: string | null;
      gpuName?: string | null;
      loadedModels?: string[];
      preloading?: boolean;
      activeJobs?: number;
      localMode?: boolean;
      idleShutdownSec?: number;
      stage1Model?: string;
      stage2Model?: string;
      fastStage2Model?: string;
      transcriptionReady?: boolean;
      transcriptionEngine?: string | null;
      transcriptionEngines?: string[];
      yourmt3Ready?: boolean;
      dettatoReady?: boolean;
      lyricsReady?: boolean;
      lyricsEngine?: string | null;
      guitarSplitReady?: boolean;
    };
    if (data.status !== 'ok') {
      return {
        ok: false,
        device: data.device || 'unknown',
        cuda: Boolean(data.cuda),
        directml: Boolean(data.directml),
        onnxProvider: data.onnxProvider ?? null,
        gpuName: data.gpuName ?? null,
        loadedModels: Array.isArray(data.loadedModels) ? data.loadedModels : [],
        latencyMs,
        error: 'Risposta /health non valida dal motore PC locale.',
      };
    }
    return {
      ok: true,
      device: data.device || 'cpu',
      cuda: Boolean(data.cuda),
      directml: Boolean(data.directml),
      onnxProvider: data.onnxProvider ?? null,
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
      transcriptionReady: Boolean(data.transcriptionReady),
      transcriptionEngine: data.transcriptionEngine ?? null,
      transcriptionEngines: Array.isArray(data.transcriptionEngines)
        ? data.transcriptionEngines
        : [],
      yourmt3Ready: Boolean(data.yourmt3Ready),
      dettatoReady: Boolean(data.dettatoReady),
      lyricsReady: Boolean(data.lyricsReady),
      lyricsEngine: data.lyricsEngine ?? null,
      guitarSplitReady: Boolean(data.guitarSplitReady),
      latencyMs,
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - t0);
    const isTimeout = err instanceof DOMException && err.name === 'AbortError';
    const perm = !isTimeout && isLocalServerUrl(base)
      ? await queryLoopbackPermissionState()
      : 'unknown';
    return {
      ok: false,
      device: 'unknown',
      cuda: false,
      directml: false,
      gpuName: null,
      loadedModels: [],
      latencyMs,
      error: isTimeout
        ? 'Timeout connessione: il motore PC locale si sta ancora avviando, riprova tra qualche secondo.'
        : perm === 'denied'
          ? LOOPBACK_DENIED_MESSAGE
          : 'Motore PC locale spento o non raggiungibile. Clicca "Avvia PC Locale" qui sopra.',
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
    const res = await fetch(
      `${base}/heartbeat`,
      withLoopbackFetchInit(base, {
        method: 'POST',
        signal: controller.signal,
      })
    );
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
    const res = await fetch(
      `${base}/api/shutdown`,
      withLoopbackFetchInit(base, {
        method: 'POST',
        headers,
        signal: controller.signal,
      })
    );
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

interface RemoteSeparatePayload {
  jobId: string;
  sampleRate: number;
  duration: number;
  elapsedSec: number;
  device: string;
  gpuName: string | null;
  pipeline: string;
  stems: Record<string, string>;
  extraSixStems?: Record<string, string>;
}

interface RemoteJobStatusPayload {
  jobId: string;
  status: 'queued' | 'running' | 'done' | 'error';
  stage?: string;
  stageLabel?: string;
  percent?: number;
  elapsedSec?: number;
  device?: string;
  gpuName?: string | null;
  result?: RemoteSeparatePayload | null;
  error?: string | null;
  errorTrace?: string | null;
}

function debugLog(
  level: 'info' | 'warn' | 'error',
  event: string,
  payload?: Record<string, unknown>
): void {
  const entry = {
    ts: new Date().toISOString(),
    level,
    event,
    ...(payload ?? {}),
  };
  try {
    const win = window as unknown as { __STEMFORGE_DEBUG__?: unknown[] };
    if (!Array.isArray(win.__STEMFORGE_DEBUG__)) {
      win.__STEMFORGE_DEBUG__ = [];
    }
    win.__STEMFORGE_DEBUG__.push(entry);
    if (win.__STEMFORGE_DEBUG__.length > 100) {
      win.__STEMFORGE_DEBUG__.shift();
    }
  } catch {
    // Ignore
  }
  const prefix = `[StemForge Debug] ${event}`;
  if (level === 'error') {
    console.error(prefix, payload ?? '');
  } else if (level === 'warn') {
    console.warn(prefix, payload ?? '');
  } else {
    console.info(prefix, payload ?? '');
  }
}

class HttpStatusError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function formatElapsed(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return mins > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${secs}s`;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Separazione annullata', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      cleanup();
      reject(new DOMException('Separazione annullata', 'AbortError'));
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function fetchYouTubeAudioViaLocalServer(
  rawServerUrl: string,
  apiKey: string,
  youtubeUrl: string,
  signal?: AbortSignal
): Promise<{ buffer: ArrayBuffer; ext: string; mimeType: string }> {
  const base = normalizeServerUrl(rawServerUrl);
  if (!isValidServerUrl(base)) {
    throw new Error('URL server locale non valido.');
  }
  const form = new FormData();
  form.append('url', youtubeUrl);
  const headers: Record<string, string> = {};
  if (apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }
  const res = await fetch(
    `${base}/api/youtube-audio`,
    withLoopbackFetchInit(base, {
      method: 'POST',
      headers,
      body: form,
      signal,
    })
  );
  if (!res.ok) {
    throw new HttpStatusError(`Server yt-dlp HTTP ${res.status}`, res.status);
  }
  const mimeType = res.headers.get('content-type') || 'audio/mp4';
  const headerExt = (res.headers.get('x-audio-ext') || '').trim().toLowerCase();
  const ext =
    headerExt ||
    (mimeType.includes('wav')
      ? '.wav'
      : mimeType.includes('webm')
        ? '.webm'
        : mimeType.includes('ogg')
          ? '.ogg'
          : mimeType.includes('mpeg')
            ? '.mp3'
            : '.m4a');
  const buffer = await res.arrayBuffer();
  return { buffer, ext, mimeType };
}

function postBodyWithUploadProgress<T>(
  endpointUrl: string,
  body: FormData | Blob,
  apiKey: string,
  signal: AbortSignal | undefined,
  onUploadProgress: (fraction: number) => void,
  onUploadComplete: () => void,
  contentType?: string
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', endpointUrl, true);
    if (contentType) {
      xhr.setRequestHeader('Content-Type', contentType);
    }
    if (apiKey.trim()) {
      xhr.setRequestHeader('Authorization', `Bearer ${apiKey.trim()}`);
    }
    // No artificial 10-minute cutoff: CPU-only PCs need 10-25+ min for 8-minute tracks!
    xhr.timeout = 0;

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
          onUploadComplete();
        }
      }
    };

    xhr.upload.onload = () => {
      onUploadComplete();
    };

    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as T);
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
      debugLog('error', `HTTP ${xhr.status} da ${endpointUrl}`, {
        status: xhr.status,
        detail,
        rawResponse: xhr.responseText?.slice(0, 1500),
      });
      reject(new HttpStatusError(detail, xhr.status));
    };

    xhr.onerror = () => {
      cleanup();
      void (async () => {
        const perm = isLocalServerUrl(endpointUrl)
          ? await queryLoopbackPermissionState()
          : 'unknown';
        debugLog('error', `Errore rete XHR verso ${endpointUrl}`, {
          readyState: xhr.readyState,
          status: xhr.status,
          loopbackPermission: perm,
        });
        reject(
          new Error(
            perm === 'denied'
              ? LOOPBACK_DENIED_MESSAGE
              : 'Connessione al motore PC locale interrotta. Verifica che sia attivo ("Avvia PC Locale") e che Chrome consenta "Accesso alla rete locale".'
          )
        );
      })();
    };

    xhr.ontimeout = () => {
      cleanup();
      reject(new Error('Timeout dal server AI durante la separazione.'));
    };

    xhr.onabort = () => {
      cleanup();
      reject(new DOMException('Separazione annullata', 'AbortError'));
    };

    xhr.send(body);
  });
}

async function pollAsyncJobUntilDone(
  base: string,
  jobId: string,
  apiKey: string,
  signal: AbortSignal | undefined,
  onProgress: SeparateOptions['onProgress']
): Promise<RemoteSeparatePayload> {
  const headers: Record<string, string> = {};
  if (apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  let consecutiveErrors = 0;
  let lastPct = 20;
  let lastLoggedStage = '';
  const startedAt = Date.now();

  while (true) {
    await sleepWithAbort(2000, signal);

    try {
      const controller = new AbortController();
      const onOuterAbort = () => controller.abort();
      signal?.addEventListener('abort', onOuterAbort, { once: true });
      const fetchTimer = window.setTimeout(() => controller.abort(), 12000);

      let res: Response;
      try {
        res = await fetch(
          `${base}/api/jobs/${jobId}`,
          withLoopbackFetchInit(base, {
            method: 'GET',
            headers,
            signal: controller.signal,
          })
        );
      } finally {
        window.clearTimeout(fetchTimer);
        signal?.removeEventListener('abort', onOuterAbort);
      }

      if (signal?.aborted) {
        throw new DOMException('Separazione annullata', 'AbortError');
      }

      if (res.status === 404) {
        debugLog('error', `Job ${jobId} non trovato (404)`, { jobId, base });
        throw new Error(
          'Il job sul server è scaduto o il server è stato riavviato durante la separazione.'
        );
      }
      if (!res.ok) {
        throw new Error(`Errore stato job HTTP ${res.status}`);
      }

      const data = (await res.json()) as RemoteJobStatusPayload;
      consecutiveErrors = 0;

      if (data.stage && data.stage !== lastLoggedStage) {
        lastLoggedStage = data.stage;
        debugLog('info', `Server stage -> ${data.stage}`, {
          jobId,
          status: data.status,
          stageLabel: data.stageLabel,
          device: data.device,
          gpuName: data.gpuName,
          elapsedSec: data.elapsedSec,
        });
      }

      if (data.status === 'done' && data.result) {
        debugLog('info', `Job ${jobId} completato`, {
          elapsedSec: data.result.elapsedSec,
          device: data.result.device,
          gpuName: data.result.gpuName,
          pipeline: data.result.pipeline,
          stems: Object.keys(data.result.stems),
        });
        return data.result;
      }
      if (data.status === 'error') {
        debugLog('error', `Job ${jobId} fallito sul server`, {
          error: data.error,
          stage: data.stage,
          device: data.device,
          elapsedSec: data.elapsedSec,
          errorTrace: data.errorTrace || '(nessun traceback — aggiorna il server locale)',
        });
        if (data.errorTrace) {
          console.error(`[StemForge Debug] Server Python Traceback:\n${data.errorTrace}`);
        }
        throw new Error(data.error || 'Errore durante la separazione sul server.');
      }

      const elapsed =
        typeof data.elapsedSec === 'number'
          ? data.elapsedSec
          : (Date.now() - startedAt) / 1000;
      const serverPct = typeof data.percent === 'number' ? data.percent : lastPct;
      // Gently advance visual bar within current stage without ever hitting 100 early
      lastPct = Math.min(
        74,
        Math.max(serverPct, Math.min(serverPct + 14, lastPct + 0.35))
      );
      const isCpu = data.device === 'cpu';
      const stageText =
        data.stageLabel || 'Elaborazione stem sul server AI...';

      onProgress?.({
        stage: 'separating',
        label: `${stageText} (${formatElapsed(elapsed)}${isCpu ? ' · CPU' : ''})`,
        percent: Math.round(lastPct),
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError' && signal?.aborted) {
        throw err;
      }
      // Fatal server-side errors should surface immediately
      if (
        err instanceof Error &&
        (err.message.includes('scaduto') ||
          err.message.includes('Errore durante la separazione') ||
          err.message.includes('Errore separazione server'))
      ) {
        throw err;
      }
      consecutiveErrors += 1;
      if (consecutiveErrors >= 20) {
        throw new Error(
          'Il server AI non risponde più da oltre 40 secondi. Verifica che sia ancora acceso.'
        );
      }
      const elapsed = (Date.now() - startedAt) / 1000;
      onProgress?.({
        stage: 'separating',
        label: `Server occupato al 100% — in attesa di risposta (${formatElapsed(elapsed)})...`,
        percent: Math.round(lastPct),
      });
    }
  }
}

export interface RemoteSeparateOptions extends SeparateOptions {
  serverUrl: string;
  apiKey?: string;
  pipeline?: RemotePipeline;
  /** Optional compact original file/blob (e.g. MP3/M4A/FLAC or pre-encoded WAV) to avoid re-encoding 80 MB WAV! */
  sourceFile?: Blob;
  /** Extension matching sourceFile (e.g. '.mp3', '.m4a', '.wav'). */
  sourceExt?: string;
}

const VALID_UPLOAD_EXTS = new Set([
  '.wav',
  '.mp3',
  '.flac',
  '.m4a',
  '.ogg',
  '.webm',
  '.opus',
  '.aac',
]);

async function fetchAndDecodeStemWav(
  audioCtx: BaseAudioContext,
  base: string,
  stemKey: string,
  stemPath: string,
  signal?: AbortSignal
): Promise<AudioBuffer> {
  const url = /^https?:\/\//i.test(stemPath) ? stemPath : `${base}${stemPath}`;
  let bytes: ArrayBuffer | null = null;
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, withLoopbackFetchInit(url, { signal }));
      if (!res.ok) {
        throw new HttpStatusError(
          `Impossibile scaricare lo stem "${stemKey}" dal server (HTTP ${res.status}).`,
          res.status
        );
      }
      bytes = await res.arrayBuffer();
      break;
    } catch (err) {
      lastErr = err;
      if (signal?.aborted) throw err;
      if (err instanceof HttpStatusError && err.status === 404) throw err;
      if (attempt < 3) {
        debugLog('warn', `Retry download stem "${stemKey}" (tentativo ${attempt + 1}/3)`, {
          url,
        });
        await sleepWithAbort(700, signal);
      }
    }
  }
  if (!bytes) {
    throw lastErr instanceof Error
      ? lastErr
      : new Error(`Impossibile scaricare lo stem "${stemKey}" dal server.`);
  }
  const tDec = performance.now();
  const decoded = await decodeWavFast(audioCtx, bytes);
  debugLog('info', `Stem "${stemKey}" pronto`, {
    sizeMB: Number((bytes.byteLength / (1024 * 1024)).toFixed(2)),
    decodeMs: Math.round(performance.now() - tDec),
  });
  return decoded;
}

function fireAndForgetDeleteServerJob(base: string, jobId: string, apiKey: string): void {
  if (!jobId) return;
  const delHeaders: Record<string, string> = {};
  if (apiKey.trim()) {
    delHeaders.Authorization = `Bearer ${apiKey.trim()}`;
  }
  void fetch(
    `${base}/api/jobs/${jobId}`,
    withLoopbackFetchInit(base, {
      method: 'DELETE',
      headers: delHeaders,
    })
  ).catch(() => {
    // Ignore on older servers; TTL/shutdown cleanup will handle it
  });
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
    sourceFile,
    sourceExt,
  } = options;

  const base = normalizeServerUrl(serverUrl || DEFAULT_LOCAL_SERVER_URL);
  if (!isValidServerUrl(base)) {
    throw new Error(
      'Avvia prima il motore "PC Locale (AI)" nel pannello qui sopra.'
    );
  }

  const activeStems = SEPARATION_MODE_CONFIG[mode].stems;
  const serverMode: '4-stems' | '6-stems' = mode === '4-stems' ? '4-stems' : '6-stems';
  const cacheKey = `${base}|${pipeline}|${serverMode}`;
  const sixCacheKey = `${base}|${pipeline}|6-stems`;
  const fourCacheKey = `${base}|${pipeline}|4-stems`;

  let trackMap = remoteTrackCache.get(sourceBuffer);
  // Reuse cached 6-stem output even when switching down to 4-stems!
  let sixResult = trackMap?.get(sixCacheKey) ?? trackMap?.get(cacheKey);

  // Instant upgrade 4 -> 6/8/10 stems WITHOUT re-uploading or re-running AI:
  // download ONLY guitar, piano, and pure 6-stem other from the already-computed server job!
  if (!sixResult && serverMode === '6-stems') {
    const cachedFour = trackMap?.get(fourCacheKey);
    const extras = cachedFour?.extraSixStemUrls;
    if (cachedFour && extras && (extras.guitar || extras.piano)) {
      const extraEntries = (['guitar', 'piano', 'other'] as const)
        .filter((k) => Boolean(extras[k]))
        .map((k) => [k, extras[k]!] as const);
      try {
        onProgress?.({
          stage: 'downloading',
          label: 'Caricamento istantaneo Chitarra e Piano già separati sul server (nessun nuovo invio)...',
          percent: 65,
        });
        debugLog('info', 'Upgrade 4->6 stem senza reinvio: download soli stem mancanti', {
          jobId: cachedFour.jobId,
          keys: extraEntries.map(([k]) => k),
        });
        const fetched: Partial<Record<'guitar' | 'piano' | 'other', AudioBuffer>> = {};
        let idx = 0;
        for (const [k, path] of extraEntries) {
          if (signal?.aborted) {
            throw new DOMException('Separazione annullata', 'AbortError');
          }
          onProgress?.({
            stage: 'downloading',
            label: `Download stem "${k}" già pronto (${idx + 1}/${extraEntries.length})...`,
            percent: Math.round(68 + (idx / extraEntries.length) * 18),
          });
          fetched[k] = await fetchAndDecodeStemWav(audioCtx, base, k, path, signal);
          idx += 1;
          await sleepWithAbort(16, signal);
        }

        const makeSilent = () =>
          audioCtx.createBuffer(2, cachedFour.stems.vocals.length, cachedFour.sampleRate);

        sixResult = {
          sampleRate: cachedFour.sampleRate,
          device: cachedFour.device,
          gpuName: cachedFour.gpuName,
          elapsedSec: cachedFour.elapsedSec,
          hasSixStems: true,
          stems: {
            vocals: cachedFour.stems.vocals,
            drums: cachedFour.stems.drums,
            bass: cachedFour.stems.bass,
            other: fetched.other ?? cachedFour.stems.other,
            guitar: fetched.guitar ?? makeSilent(),
            piano: fetched.piano ?? makeSilent(),
          },
        };
        trackMap?.set(sixCacheKey, sixResult);
        // All 6 stems are now in browser RAM: free the server's temp WAVs right away!
        if (cachedFour.jobId) {
          fireAndForgetDeleteServerJob(base, cachedFour.jobId, apiKey);
          cachedFour.extraSixStemUrls = undefined;
        }
      } catch (upgradeErr) {
        if (upgradeErr instanceof DOMException && upgradeErr.name === 'AbortError') {
          throw upgradeErr;
        }
        // Server was restarted or job expired -> fall through to run a fresh separation cleanly
        debugLog('warn', 'Stem extra scaduti sul server: rieseguo separazione 6 stem', {
          jobId: cachedFour.jobId,
        });
        cachedFour.extraSixStemUrls = undefined;
      }
    }
  }

  if (sixResult) {
    onProgress?.({
      stage: 'finalizing',
      label: `Riconfigurazione istantanea da stem in memoria (${activeStems.length} stem)...`,
      percent: 78,
    });
  } else {
    const normalizedExt = sourceExt
      ? (sourceExt.startsWith('.') ? sourceExt : `.${sourceExt}`).toLowerCase()
      : '.wav';
    const isAlreadyCompactCompressed =
      Boolean(sourceFile && sourceFile.size > 0 && VALID_UPLOAD_EXTS.has(normalizedExt)) &&
      normalizedExt !== '.wav' &&
      normalizedExt !== '.flac';
    const isSmallWav =
      Boolean(sourceFile && sourceFile.size > 0 && sourceFile.size <= 12 * 1024 * 1024) &&
      normalizedExt === '.wav';

    let uploadBlob: Blob;
    let uploadExt: string;
    let encodeMs = 0;

    if ((isAlreadyCompactCompressed || isSmallWav) && sourceFile) {
      uploadBlob = sourceFile;
      uploadExt = normalizedExt;
      onProgress?.({
        stage: 'downloading',
        label: `Invio audio compatto al PC Locale (${(uploadBlob.size / (1024 * 1024)).toFixed(1)} MB)...`,
        percent: 8,
      });
    } else {
      onProgress?.({
        stage: 'analyzing',
        label: 'Compressione rapida Opus (192 kbps) per invio 8× più veloce...',
        percent: 6,
      });
      await sleepWithAbort(0, signal);

      const compressed = await encodeAudioBufferToOggOpus(sourceBuffer, 192_000, signal);
      if (compressed && compressed.blob.size > 0) {
        uploadBlob = compressed.blob;
        uploadExt = compressed.ext;
        encodeMs = compressed.encodeMs;
      } else if (sourceFile && sourceFile.size > 0 && VALID_UPLOAD_EXTS.has(normalizedExt)) {
        uploadBlob = sourceFile;
        uploadExt = normalizedExt;
      } else {
        const tWav = performance.now();
        uploadBlob = encodeAudioBufferToWav(sourceBuffer);
        uploadExt = '.wav';
        encodeMs = Math.round(performance.now() - tWav);
      }
    }

    const uploadSizeMB = Number((uploadBlob.size / (1024 * 1024)).toFixed(2));
    debugLog('info', 'Avvio separazione Server AI', {
      serverUrl: base,
      pipeline,
      requestedMode: mode,
      serverMode,
      durationSec: Number(sourceBuffer.duration.toFixed(2)),
      sampleRate: sourceBuffer.sampleRate,
      channels: sourceBuffer.numberOfChannels,
      payloadExt: uploadExt,
      payloadSizeMB: uploadSizeMB,
      encodeMs,
      reusedOriginalBlob: isAlreadyCompactCompressed || isSmallWav,
    });

    const makeFormData = () => {
      const fd = new FormData();
      fd.append('file', uploadBlob, `audio${uploadExt}`);
      // Download only 4 stems when 4-stems is selected (saves ~33% transfer & browser RAM on 8-min songs)
      fd.append('mode', serverMode);
      fd.append('pipeline', pipeline);
      return fd;
    };

    let processingTimer: number | null = null;
    const stopProcessingTicker = () => {
      if (processingTimer !== null) {
        window.clearInterval(processingTimer);
        processingTimer = null;
      }
    };

    try {
      let response: RemoteSeparatePayload;

      // 1. Prefer ultra-fast raw binary streaming (POST /api/jobs/raw) which skips python-multipart & %TEMP% spooling!
      //    Automatically falls back to multipart POST /api/jobs on older local servers, and POST /api/separate on legacy servers.
      const tUploadStart = performance.now();
      const rawQuery = new URLSearchParams({
        mode: serverMode,
        pipeline,
        ext: uploadExt,
      }).toString();

      const onUploadProg = (frac: number) => {
        onProgress?.({
          stage: 'downloading',
          label: `Invio audio al PC Locale (${Math.round(frac * 100)}% · ${uploadSizeMB} MB)...`,
          percent: Math.round(8 + frac * 10),
        });
      };
      const onUploadDone = () => {
        onProgress?.({
          stage: 'separating',
          label: 'Audio ricevuto dal PC Locale: avvio separazione...',
          percent: 19,
        });
      };

      try {
        let queued: { jobId: string };
        let uploadMethod: 'raw' | 'multipart' = 'raw';

        try {
          queued = await postBodyWithUploadProgress<{ jobId: string }>(
            `${base}/api/jobs/raw?${rawQuery}`,
            uploadBlob,
            apiKey,
            signal,
            onUploadProg,
            onUploadDone,
            'application/octet-stream'
          );
        } catch (rawErr) {
          if (!(rawErr instanceof HttpStatusError && (rawErr.status === 404 || rawErr.status === 405))) {
            throw rawErr;
          }
          uploadMethod = 'multipart';
          queued = await postBodyWithUploadProgress<{ jobId: string }>(
            `${base}/api/jobs`,
            makeFormData(),
            apiKey,
            signal,
            onUploadProg,
            onUploadDone
          );
        }

        debugLog('info', `Job asincrono accodato (${queued.jobId})`, {
          jobId: queued.jobId,
          uploadMethod,
          payloadSizeMB: uploadSizeMB,
          uploadMs: Math.round(performance.now() - tUploadStart),
        });

        response = await pollAsyncJobUntilDone(
          base,
          queued.jobId,
          apiKey,
          signal,
          onProgress
        );
      } catch (asyncErr) {
        // Backward compatibility: if the user's local server is still on older app.py (no /api/jobs),
        // seamlessly fall back to /api/separate with ZERO client timeout (xhr.timeout = 0).
        if (!(asyncErr instanceof HttpStatusError && asyncErr.status === 404)) {
          throw asyncErr;
        }
        debugLog('warn', 'Server locale senza /api/jobs (versione precedente): uso /api/separate senza timeout', {
          serverUrl: base,
        });

        const startedAt = Date.now();
        let fakePct = 24;
        const pipelineLabel =
          pipeline === 'htdemucs'
            ? 'HTDemucs 1-Pass CPU'
            : pipeline === 'cascade-fast'
              ? 'Cascata Veloce (UVR → HTDemucs)'
              : 'Cascata Max (BS-RoFormer ×2)';

        response = await postBodyWithUploadProgress<RemoteSeparatePayload>(
          `${base}/api/separate`,
          makeFormData(),
          apiKey,
          signal,
          (frac) => {
            onProgress?.({
              stage: 'downloading',
              label: `Invio audio al Server AI (${Math.round(frac * 100)}%)...`,
              percent: Math.round(8 + frac * 16),
            });
          },
          () => {
            if (processingTimer !== null) return;
            onProgress?.({
              stage: 'separating',
              label: `Separazione sul server (${pipelineLabel}) — nessun timeout attivo...`,
              percent: 24,
            });
            processingTimer = window.setInterval(() => {
              const elapsedSec = (Date.now() - startedAt) / 1000;
              fakePct = Math.min(72, fakePct + 0.5);
              onProgress?.({
                stage: 'separating',
                label: `Separazione su server in corso (${pipelineLabel} · ${formatElapsed(elapsedSec)})...`,
                percent: Math.round(fakePct),
              });
            }, 1500);
          }
        );
      }

      stopProcessingTicker();

      const missing = SIX_KEYS.filter((k) => !response.stems[k]);
      if (missing.length === SIX_KEYS.length) {
        throw new Error('Il server non ha restituito nessuno stem audio.');
      }

      onProgress?.({
        stage: 'downloading',
        label: `Caricamento stem nel mixer (${response.elapsedSec}s su ${response.gpuName || response.device.toUpperCase()})...`,
        percent: 76,
      });

      // Download & decode returned WAV stems sequentially to avoid peak RAM spikes on 7-10 min tracks
      const decodedMap: Partial<Record<SixKey, AudioBuffer>> = {};
      let completed = 0;
      const presentKeys = SIX_KEYS.filter((k) => Boolean(response.stems[k]));
      debugLog('info', `Download ${presentKeys.length} stem dal server`, {
        keys: presentKeys,
      });

      for (const key of presentKeys) {
        if (signal?.aborted) {
          throw new DOMException('Separazione annullata', 'AbortError');
        }
        const stemPath = response.stems[key];
        onProgress?.({
          stage: 'downloading',
          label: `Download stem "${key}" (${completed + 1}/${presentKeys.length})...`,
          percent: Math.round(76 + (completed / presentKeys.length) * 14),
        });

        decodedMap[key] = await fetchAndDecodeStemWav(audioCtx, base, key, stemPath, signal);
        completed += 1;
        onProgress?.({
          stage: 'downloading',
          label: `Stem caricati nel mixer (${completed}/${presentKeys.length})...`,
          percent: Math.round(76 + (completed / presentKeys.length) * 14),
        });
        // Yield briefly to UI thread between stems so browser never reports a main-thread violation
        await sleepWithAbort(16, signal);
      }

      debugLog('info', 'Tutti gli stem decodificati, preparazione mixer...', {
        decodedKeys: Object.keys(decodedMap),
        hasExtraSixStemsOnServer: Boolean(response.extraSixStems),
      });

      const hasExtraSixOnServer = Boolean(
        response.extraSixStems &&
          (response.extraSixStems.guitar || response.extraSixStems.piano)
      );

      // Immediately free server temp WAVs once we have all 6 stems (or no extra stems are held for 4->6 upgrade).
      // When extraSixStems is kept for instant 4->6/8/10 upgrade, the server auto-purges it on next track or shutdown!
      if (response.jobId && !hasExtraSixOnServer) {
        fireAndForgetDeleteServerJob(base, response.jobId, apiKey);
      }

      const refBuf =
        decodedMap.vocals ||
        decodedMap.drums ||
        decodedMap.other ||
        sourceBuffer;

      const makeSilent = () =>
        audioCtx.createBuffer(2, refBuf.length, refBuf.sampleRate);

      const hasSixStems = Boolean(decodedMap.guitar || decodedMap.piano);

      sixResult = {
        sampleRate: refBuf.sampleRate,
        device: response.device,
        gpuName: response.gpuName,
        elapsedSec: response.elapsedSec,
        hasSixStems,
        jobId: response.jobId,
        extraSixStemUrls: hasExtraSixOnServer
          ? {
              guitar: response.extraSixStems?.guitar,
              piano: response.extraSixStems?.piano,
              other: response.extraSixStems?.other,
            }
          : undefined,
        stems: {
          vocals: decodedMap.vocals ?? makeSilent(),
          drums: decodedMap.drums ?? makeSilent(),
          bass: decodedMap.bass ?? makeSilent(),
          other: decodedMap.other ?? makeSilent(),
          ...(hasSixStems
            ? {
                guitar: decodedMap.guitar ?? makeSilent(),
                piano: decodedMap.piano ?? makeSilent(),
              }
            : {}),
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
    outBuffers.other =
      sixResult.hasSixStems && (sixResult.stems.guitar || sixResult.stems.piano)
        ? sumAudioBuffers(
            audioCtx,
            [
              sixResult.stems.other,
              sixResult.stems.guitar,
              sixResult.stems.piano,
            ].filter((b): b is AudioBuffer => Boolean(b))
          )
        : sixResult.stems.other;
  } else {
    const fallbackSilent = () =>
      audioCtx.createBuffer(2, sixResult.stems.vocals.length, sixResult.sampleRate);
    const guitarBuf = sixResult.stems.guitar ?? fallbackSilent();
    const pianoBuf = sixResult.stems.piano ?? fallbackSilent();

    outBuffers.vocals = sixResult.stems.vocals;
    outBuffers.bass = sixResult.stems.bass;
    outBuffers.piano = pianoBuf;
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
        label: 'Separazione Chitarra Solista vs Ritmica L/R (4096-pt HPSS su PC Locale)...',
        percent: 94,
      });
      let gtrKit: { guitarL: AudioBuffer; guitarR: AudioBuffer; guitarLead: AudioBuffer };
      try {
        gtrKit = await splitGuitarOnLocalServer({
          serverUrl: base,
          apiKey,
          guitarBuffer: guitarBuf,
          audioCtx,
          signal,
        });
      } catch (splitErr) {
        if (splitErr instanceof DOMException && splitErr.name === 'AbortError') {
          throw splitErr;
        }
        debugLog(
          'warn',
          'Fallback a separazione chitarra browser (server locale non ancora aggiornato o scipy assente)',
          { reason: splitErr instanceof Error ? splitErr.message : String(splitErr) }
        );
        onProgress?.({
          stage: 'finalizing',
          label: 'Scomposizione chitarra in Ritmica L, Ritmica R e Solista...',
          percent: 94,
        });
        gtrKit = await splitGuitarStem(guitarBuf, audioCtx, signal);
      }
      outBuffers.guitarL = gtrKit.guitarL;
      outBuffers.guitarR = gtrKit.guitarR;
      outBuffers.guitarLead = gtrKit.guitarLead;
    } else {
      outBuffers.guitar = guitarBuf;
    }
  }

  onProgress?.({
    stage: 'finalizing',
    label: 'Generazione forme d’onda e caricamento mixer...',
    percent: 97,
  });

  const peaks: Partial<Record<StemId, Float32Array>> = {};
  for (const id of activeStems) {
    if (outBuffers[id]) peaks[id] = extractPeaks(outBuffers[id]!);
  }
  const masterPeaks = extractPeaks(sourceBuffer);

  onProgress?.({
    stage: 'finalizing',
    label: `Pronto nel mixer (${sixResult.elapsedSec}s su PC Locale)`,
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
    bpm: null,
    beatOffset: 0,
    mode,
    engineUsed: 'server',
    engineBackend: 'server',
    activeStems,
    stems: outBuffers,
    peaks,
    clickBuffer: null,
    clickPeaks: null,
    masterPeaks,
  };
}

export interface LocalDettatoNote {
  midi: number;
  startSec: number;
  durationSec: number;
  velocity: number;
  confidence: number;
}

export interface LocalDettatoTrack {
  name: string;
  program: number;
  isDrum: boolean;
  notes: LocalDettatoNote[];
}

export type LocalTranscriptionEngineId = 'auto' | 'yourmt3' | 'mr_mt3' | 'dettato';

export interface LocalDettatoResponse {
  engine: 'yourmt3' | 'mr_mt3' | 'dettato';
  device: string;
  elapsedSec: number;
  tracks: LocalDettatoTrack[];
}

/**
 * Sends an AudioBuffer to the user's local PC AI server (`/api/transcribe/jobs/raw`)
 * running YourMT3+ / MR-MT3 (Transformer MoE) or Dettato AI (Apache-2.0)
 * and polls asynchronously with zero HTTP timeouts even on CPU-only PCs.
 */
export async function transcribeAudioOnLocalServer(params: {
  serverUrl?: string;
  apiKey?: string;
  audioBuffer: AudioBuffer;
  engine?: LocalTranscriptionEngineId;
  onProgress?: (p: { label: string; percent: number }) => void;
  signal?: AbortSignal;
}): Promise<LocalDettatoResponse> {
  const { audioBuffer, apiKey, engine = 'auto', onProgress, signal } = params;
  const base = normalizeServerUrl(params.serverUrl || DEFAULT_LOCAL_SERVER_URL);
  if (!isValidServerUrl(base)) {
    throw new Error('URL motore PC Locale non valido.');
  }

  if (signal?.aborted) throw new DOMException('Trascrizione annullata', 'AbortError');
  const engineTag =
    engine === 'yourmt3'
      ? 'YourMT3+'
      : engine === 'mr_mt3'
        ? 'MR-MT3'
        : engine === 'dettato'
          ? 'Dettato AI'
          : 'AI Pro';
  onProgress?.({ label: `Invio audio al motore ${engineTag} sul PC Locale...`, percent: 8 });

  const wavBlob = encodeAudioBufferToWav(audioBuffer);
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
  };
  if (apiKey?.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  const qs = new URLSearchParams({
    ext: '.wav',
    engine,
  }).toString();

  const startRes = await fetch(
    `${base}/api/transcribe/jobs/raw?${qs}`,
    withLoopbackFetchInit(base, {
      method: 'POST',
      headers,
      body: wavBlob,
      signal,
    })
  );

  if (!startRes.ok) {
    let detail = `Errore HTTP ${startRes.status}`;
    try {
      const errJson = (await startRes.json()) as { detail?: string };
      if (errJson?.detail) detail = errJson.detail;
    } catch {
      // ignore non-JSON body
    }
    throw new Error(detail);
  }

  const startData = (await startRes.json()) as { jobId: string; device?: string };
  const jobId = startData.jobId;
  if (!jobId) {
    throw new Error('Risposta non valida dal server locale durante avvio trascrizione.');
  }

  const pollHeaders: Record<string, string> = {};
  if (apiKey?.trim()) pollHeaders.Authorization = `Bearer ${apiKey.trim()}`;

  while (true) {
    if (signal?.aborted) throw new DOMException('Trascrizione annullata', 'AbortError');
    await sleepWithAbort(650, signal);

    const pollRes = await fetch(
      `${base}/api/transcribe/jobs/${jobId}`,
      withLoopbackFetchInit(base, {
        method: 'GET',
        headers: pollHeaders,
        signal,
      })
    );
    if (!pollRes.ok) {
      throw new Error(`Errore monitoraggio Dettato AI (HTTP ${pollRes.status}).`);
    }

    const snap = (await pollRes.json()) as {
      status: 'queued' | 'running' | 'done' | 'error';
      stageLabel?: string;
      percent?: number;
      elapsedSec?: number;
      result?: LocalDettatoResponse | null;
      error?: string | null;
    };

    const elapsedTag =
      typeof snap.elapsedSec === 'number' && snap.elapsedSec > 1
        ? ` · ${Math.round(snap.elapsedSec)}s`
        : '';

    onProgress?.({
      label: `${snap.stageLabel || 'Elaborazione Dettato AI sul PC Locale...'}${elapsedTag}`,
      percent: Math.min(98, Math.max(12, snap.percent ?? 45)),
    });

    if (snap.status === 'done' && snap.result) {
      return snap.result;
    }
    if (snap.status === 'error') {
      throw new Error(snap.error || 'Errore durante la trascrizione Dettato AI.');
    }
  }
}

/**
 * Splits a stereo/mono guitar stem on the user's local PC server using high-resolution
 * 4096-pt STFT + 2D HPSS + Phase-Coherent Center/Side Wiener masks into clean
 * `guitarLead`, `guitarL`, and `guitarR` stems (cached per AudioBuffer).
 */
export async function splitGuitarOnLocalServer(params: {
  serverUrl?: string;
  apiKey?: string;
  guitarBuffer: AudioBuffer;
  audioCtx: BaseAudioContext;
  signal?: AbortSignal;
}): Promise<{ guitarLead: AudioBuffer; guitarL: AudioBuffer; guitarR: AudioBuffer }> {
  const { guitarBuffer, audioCtx, apiKey = '', signal } = params;
  const cached = remoteGuitarSplitCache.get(guitarBuffer);
  if (cached) return cached;

  const base = normalizeServerUrl(params.serverUrl || DEFAULT_LOCAL_SERVER_URL);
  if (!isValidServerUrl(base)) {
    throw new Error('URL motore PC Locale non valido.');
  }

  if (signal?.aborted) throw new DOMException('Separazione annullata', 'AbortError');

  const wavBlob = encodeAudioBufferToWav(guitarBuffer);
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
  };
  if (apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  const res = await fetch(
    `${base}/api/split-guitar/raw?ext=.wav`,
    withLoopbackFetchInit(base, {
      method: 'POST',
      headers,
      body: wavBlob,
      signal,
    })
  );

  if (!res.ok) {
    throw new HttpStatusError(`Split chitarra locale HTTP ${res.status}`, res.status);
  }

  const payload = (await res.json()) as {
    jobId: string;
    elapsedSec?: number;
    stems: {
      guitarLead: string;
      guitarL: string;
      guitarR: string;
    };
  };

  if (!payload?.jobId || !payload?.stems?.guitarLead) {
    throw new Error('Risposta non valida dal separatore chitarra locale.');
  }

  try {
    const [guitarLead, guitarL, guitarR] = await Promise.all([
      fetchAndDecodeStemWav(audioCtx, base, 'guitarLead', payload.stems.guitarLead, signal),
      fetchAndDecodeStemWav(audioCtx, base, 'guitarL', payload.stems.guitarL, signal),
      fetchAndDecodeStemWav(audioCtx, base, 'guitarR', payload.stems.guitarR, signal),
    ]);
    const out = { guitarLead, guitarL, guitarR };
    remoteGuitarSplitCache.set(guitarBuffer, out);
    debugLog('info', 'Separazione Lead/Ritmica 4096-pt completata su PC Locale', {
      elapsedSec: payload.elapsedSec,
    });
    return out;
  } finally {
    fireAndForgetDeleteServerJob(base, payload.jobId, apiKey);
  }
}

export interface LocalLyricsWordPayload {
  text: string;
  startSec: number;
  endSec: number;
}

export interface LocalLyricsResponse {
  engine: 'faster-whisper';
  model: string;
  language: string;
  elapsedSec: number;
  words: LocalLyricsWordPayload[];
}

/**
 * Runs Faster-Whisper (MIT, CTranslate2) on the user's local PC server with VAD filtering
 * and word-level timestamps for crisp karaoke lyrics.
 */
export async function transcribeLyricsOnLocalServer(params: {
  serverUrl?: string;
  apiKey?: string;
  audioBuffer: AudioBuffer;
  language?: string;
  model?: 'tiny' | 'base' | 'small' | 'medium';
  onProgress?: (p: { label: string; percent: number }) => void;
  signal?: AbortSignal;
}): Promise<LocalLyricsResponse> {
  const {
    audioBuffer,
    apiKey = '',
    language = 'auto',
    model = 'small',
    onProgress,
    signal,
  } = params;

  const base = normalizeServerUrl(params.serverUrl || DEFAULT_LOCAL_SERVER_URL);
  if (!isValidServerUrl(base)) {
    throw new Error('URL motore PC Locale non valido.');
  }

  if (signal?.aborted) throw new DOMException('Trascrizione annullata', 'AbortError');
  onProgress?.({
    label: `Invio voce a Faster-Whisper (${model}) sul PC Locale...`,
    percent: 8,
  });

  const wavBlob = encodeAudioBufferToWav(audioBuffer);
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
  };
  if (apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  const qs = new URLSearchParams({
    ext: '.wav',
    language: language || 'auto',
    model,
  }).toString();

  const startRes = await fetch(
    `${base}/api/lyrics/jobs/raw?${qs}`,
    withLoopbackFetchInit(base, {
      method: 'POST',
      headers,
      body: wavBlob,
      signal,
    })
  );

  if (!startRes.ok) {
    let detail = `Errore HTTP ${startRes.status}`;
    try {
      const errJson = (await startRes.json()) as { detail?: string };
      if (errJson?.detail) detail = errJson.detail;
    } catch {
      // ignore non-JSON body
    }
    throw new HttpStatusError(detail, startRes.status);
  }

  const startData = (await startRes.json()) as { jobId: string };
  const jobId = startData.jobId;
  if (!jobId) {
    throw new Error('Risposta non valida dal server locale durante avvio Faster-Whisper.');
  }

  const pollHeaders: Record<string, string> = {};
  if (apiKey.trim()) pollHeaders.Authorization = `Bearer ${apiKey.trim()}`;

  while (true) {
    if (signal?.aborted) throw new DOMException('Trascrizione annullata', 'AbortError');
    await sleepWithAbort(650, signal);

    const pollRes = await fetch(
      `${base}/api/lyrics/jobs/${jobId}`,
      withLoopbackFetchInit(base, {
        method: 'GET',
        headers: pollHeaders,
        signal,
      })
    );
    if (!pollRes.ok) {
      throw new Error(`Errore monitoraggio Faster-Whisper (HTTP ${pollRes.status}).`);
    }

    const snap = (await pollRes.json()) as {
      status: 'queued' | 'running' | 'done' | 'error';
      stageLabel?: string;
      percent?: number;
      elapsedSec?: number;
      result?: LocalLyricsResponse | null;
      error?: string | null;
    };

    const elapsedTag =
      typeof snap.elapsedSec === 'number' && snap.elapsedSec > 1
        ? ` · ${Math.round(snap.elapsedSec)}s`
        : '';

    onProgress?.({
      label: `${snap.stageLabel || 'Trascrizione testo Faster-Whisper sul PC Locale...'}${elapsedTag}`,
      percent: Math.min(98, Math.max(12, snap.percent ?? 48)),
    });

    if (snap.status === 'done' && snap.result) {
      return snap.result;
    }
    if (snap.status === 'error') {
      throw new Error(snap.error || 'Errore durante la trascrizione testo Faster-Whisper.');
    }
  }
}
