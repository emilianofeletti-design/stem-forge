import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getCliArg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  const prefix = `${name}=`;
  const eqArg = process.argv.find((a) => a.startsWith(prefix));
  return eqArg ? eqArg.slice(prefix.length) : undefined;
}

const cliPort = Number(getCliArg('--port'));
const PORT =
  Number.isFinite(cliPort) && cliPort > 0
    ? cliPort
    : Number(process.env.PORT) || 3000;
const HOST = getCliArg('--host') || '0.0.0.0';
const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const API_KEY_RE = /^[a-zA-Z0-9_-]{20,80}$/;
const MAX_DURATION_SECONDS = 720; // 12 minutes max for responsive browser STFT decoding
const MAX_AUDIO_BYTES = 24 * 1024 * 1024; // 24 MB safety limit
const CHUNK_SIZE = 512 * 1024; // 512 KB range chunks avoid YouTube CDN throttling

interface InnerTubeClient {
  name: string;
  id: string;
  version: string;
  userAgent: string;
  extraClient?: Record<string, string | number>;
}

const INNERTUBE_CLIENTS: InnerTubeClient[] = [
  {
    name: 'ANDROID_VR',
    id: '28',
    version: '1.61.48',
    userAgent:
      'com.google.android.apps.youtube.vr.oculus/1.61.48 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
    extraClient: {
      deviceMake: 'Oculus',
      deviceModel: 'Quest 3',
      osName: 'Android',
      osVersion: '12L',
      androidSdkVersion: 32,
    },
  },
  {
    name: 'IOS',
    id: '5',
    version: '20.10.4',
    userAgent:
      'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
    extraClient: {
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82',
    },
  },
];

interface AdaptiveFormat {
  itag?: number;
  url?: string;
  mimeType?: string;
  contentLength?: string;
  bitrate?: number;
}

class YouTubeExtractionError extends Error {
  public readonly code: 'BOT_CHECK' | 'UNAVAILABLE' | 'TOO_LONG' | 'FAILED';

  constructor(
    message: string,
    code: 'BOT_CHECK' | 'UNAVAILABLE' | 'TOO_LONG' | 'FAILED' = 'FAILED'
  ) {
    super(message);
    this.name = 'YouTubeExtractionError';
    this.code = code;
  }
}

function isAllowedGoogleVideoUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host.endsWith('.googlevideo.com') && !host.includes('..');
  } catch {
    return false;
  }
}

async function fetchWatchContext(videoId: string): Promise<{
  apiKey: string;
  visitorData: string;
  sts?: number;
  cookies: string;
}> {
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const resp = await fetch(watchUrl, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept-Language': 'it-IT,it;q=0.9,en-US;q=0.8',
    },
  });
  if (!resp.ok) {
    throw new YouTubeExtractionError(
      `Impossibile leggere la pagina YouTube (HTTP ${resp.status}).`,
      'UNAVAILABLE'
    );
  }
  const html = await resp.text();
  const keyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
  const apiKey = keyMatch?.[1];
  if (!apiKey || !API_KEY_RE.test(apiKey)) {
    throw new YouTubeExtractionError(
      'Chiave player YouTube non trovata per questo video.',
      'UNAVAILABLE'
    );
  }

  const visitorData = html.match(/"VISITOR_DATA":"([^"]+)"/)?.[1] || '';
  const stsRaw = html.match(/"STS":(\d+)/)?.[1];
  const setCookies =
    typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [];
  const cookies = setCookies.map((c) => c.split(';')[0]).join('; ');

  return {
    apiKey,
    visitorData,
    sts: stsRaw ? Number(stsRaw) : undefined,
    cookies,
  };
}

async function resolveYouTubeAudioStream(videoId: string): Promise<{
  streamUrl: string;
  mimeType: string;
  contentLength: number;
  userAgent: string;
  title: string;
  author: string;
  durationSeconds: number;
}> {
  const { apiKey, visitorData, sts, cookies } = await fetchWatchContext(videoId);
  let lastReason = 'Flusso audio non disponibile per questo video.';
  let sawBotCheck = false;

  for (const client of INNERTUBE_CLIENTS) {
    const playerRes = await fetch(
      `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(apiKey)}&prettyPrint=false`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': client.userAgent,
          'X-YouTube-Client-Name': client.id,
          'X-YouTube-Client-Version': client.version,
          ...(visitorData ? { 'X-Goog-Visitor-Id': visitorData } : {}),
          ...(cookies ? { Cookie: cookies } : {}),
        },
        body: JSON.stringify({
          videoId,
          racyCheckOk: true,
          contentCheckOk: true,
          context: {
            client: {
              clientName: client.name,
              clientVersion: client.version,
              visitorData,
              hl: 'it',
              gl: 'IT',
              ...(client.extraClient || {}),
            },
          },
          ...(sts ? { playbackContext: { contentPlaybackContext: { signatureTimestamp: sts } } } : {}),
        }),
      }
    );

    if (!playerRes.ok) continue;
    const rawText = await playerRes.text();
    if (!rawText.startsWith('{')) continue;

    const payload = JSON.parse(rawText) as {
      playabilityStatus?: { status?: string; reason?: string };
      videoDetails?: {
        title?: string;
        author?: string;
        lengthSeconds?: string;
        isLiveContent?: boolean;
      };
      streamingData?: { adaptiveFormats?: AdaptiveFormat[] };
    };

    const status = payload.playabilityStatus?.status;
    const reason = payload.playabilityStatus?.reason || '';

    if (status !== 'OK') {
      if (
        status === 'LOGIN_REQUIRED' ||
        /bot|sign in|accedi/i.test(reason)
      ) {
        sawBotCheck = true;
      }
      if (reason) lastReason = reason;
      continue;
    }

    const durationSeconds = Number(payload.videoDetails?.lengthSeconds || 0);
    if (payload.videoDetails?.isLiveContent && durationSeconds === 0) {
      throw new YouTubeExtractionError(
        'Le dirette live non possono essere separate. Inserisci un video o brano registrato.',
        'UNAVAILABLE'
      );
    }
    if (durationSeconds > MAX_DURATION_SECONDS) {
      throw new YouTubeExtractionError(
        `Il video dura ${Math.round(durationSeconds / 60)} minuti. Per la separazione nel browser il limite è ${MAX_DURATION_SECONDS / 60} minuti.`,
        'TOO_LONG'
      );
    }

    const formats = (payload.streamingData?.adaptiveFormats || []).filter(
      (f): f is AdaptiveFormat & { url: string; mimeType: string } =>
        Boolean(f.url && f.mimeType && f.mimeType.startsWith('audio/'))
    );

    if (formats.length === 0) continue;

    const chosen =
      formats.find((f) => f.itag === 140) ||
      formats.find(
        (f) => f.mimeType.includes('audio/mp4') && f.mimeType.includes('mp4a.40.2')
      ) ||
      formats.find((f) => f.mimeType.includes('audio/mp4')) ||
      formats.find((f) => f.mimeType.includes('audio/webm')) ||
      formats[0];

    if (!isAllowedGoogleVideoUrl(chosen.url)) {
      throw new YouTubeExtractionError(
        'Host dello stream audio non consentito.',
        'UNAVAILABLE'
      );
    }

    const contentLength = Number(chosen.contentLength || 0);
    if (contentLength > MAX_AUDIO_BYTES) {
      throw new YouTubeExtractionError(
        'La traccia audio supera il limite massimo di 24 MB.',
        'TOO_LONG'
      );
    }

    return {
      streamUrl: chosen.url,
      mimeType: chosen.mimeType.split(';')[0] || 'audio/mp4',
      contentLength,
      userAgent: client.userAgent,
      title: payload.videoDetails?.title || `YouTube (${videoId})`,
      author: payload.videoDetails?.author || 'YouTube',
      durationSeconds,
    };
  }

  if (sawBotCheck) {
    throw new YouTubeExtractionError(
      'YouTube richiede la verifica anti-bot dal server per questo video. Usa il player integrato qui sotto per catturare l’audio direttamente dal tuo browser oppure carica un file audio.',
      'BOT_CHECK'
    );
  }

  throw new YouTubeExtractionError(lastReason, 'UNAVAILABLE');
}

async function safeGoogleVideoFetch(
  url: string,
  headers: Record<string, string>,
  depth = 0
): Promise<Response> {
  if (depth > 3 || !isAllowedGoogleVideoUrl(url)) {
    throw new Error('Destinazione stream audio non consentita.');
  }
  const res = await fetch(url, { headers, redirect: 'manual' });
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location');
    if (!loc) throw new Error('Reindirizzamento stream non valido.');
    const resolved = new URL(loc, url).toString();
    return safeGoogleVideoFetch(resolved, headers, depth + 1);
  }
  return res;
}

async function downloadChunkedAudio(
  streamUrl: string,
  contentLength: number,
  userAgent: string
): Promise<Buffer> {
  let totalLength = contentLength;
  if (!totalLength || totalLength <= 0) {
    const probe = await safeGoogleVideoFetch(streamUrl, {
      'User-Agent': userAgent,
      Range: 'bytes=0-0',
    });
    const contentRange = probe.headers.get('content-range') || '';
    const match = contentRange.match(/\/(\d+)$/);
    if (match) {
      totalLength = Number(match[1]);
    }
  }

  if (!totalLength || totalLength <= 0) {
    const direct = await safeGoogleVideoFetch(streamUrl, { 'User-Agent': userAgent });
    if (!direct.ok) throw new Error(`Download audio fallito (HTTP ${direct.status}).`);
    const ab = await direct.arrayBuffer();
    if (ab.byteLength > MAX_AUDIO_BYTES) {
      throw new Error('La traccia audio supera il limite massimo consentito.');
    }
    return Buffer.from(ab);
  }

  if (totalLength > MAX_AUDIO_BYTES) {
    throw new Error('La traccia audio supera il limite massimo di 24 MB.');
  }

  const ranges: Array<[number, number]> = [];
  for (let start = 0; start < totalLength; start += CHUNK_SIZE) {
    ranges.push([start, Math.min(totalLength - 1, start + CHUNK_SIZE - 1)]);
  }

  const parts: Buffer[] = new Array(ranges.length);
  let cursor = 0;
  const CONCURRENCY = 4;

  const worker = async () => {
    while (cursor < ranges.length) {
      const idx = cursor++;
      const [start, end] = ranges[idx];
      let attempt = 0;
      let done = false;
      while (attempt < 2 && !done) {
        attempt++;
        const separator = streamUrl.includes('?') ? '&' : '?';
        const chunkUrl = `${streamUrl}${separator}range=${start}-${end}`;
        const res = await safeGoogleVideoFetch(chunkUrl, {
          'User-Agent': userAgent,
        });
        if (res.ok) {
          parts[idx] = Buffer.from(await res.arrayBuffer());
          done = true;
        } else if (attempt >= 2) {
          throw new Error(`Errore download frammento audio (HTTP ${res.status}).`);
        }
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, ranges.length) }, () => worker())
  );

  return Buffer.concat(parts);
}

async function startServer() {
  const app = express();

  app.get('/api/youtube-audio', async (req, res) => {
    const rawId = typeof req.query.id === 'string' ? req.query.id.trim() : '';
    if (!VIDEO_ID_RE.test(rawId)) {
      res.status(400).json({ error: 'ID video YouTube non valido.', code: 'INVALID_ID' });
      return;
    }

    try {
      const streamInfo = await resolveYouTubeAudioStream(rawId);
      const audioBuffer = await downloadChunkedAudio(
        streamInfo.streamUrl,
        streamInfo.contentLength,
        streamInfo.userAgent
      );

      res.setHeader('Content-Type', streamInfo.mimeType);
      res.setHeader('Content-Length', String(audioBuffer.byteLength));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Track-Title', encodeURIComponent(streamInfo.title));
      res.setHeader('X-Track-Author', encodeURIComponent(streamInfo.author));
      res.setHeader('X-Track-Duration', String(streamInfo.durationSeconds));
      res.status(200).send(audioBuffer);
    } catch (err) {
      if (err instanceof YouTubeExtractionError) {
        res.status(422).json({ error: err.message, code: err.code });
        return;
      }
      const msg =
        err instanceof Error
          ? err.message
          : 'Errore durante l’estrazione dell’audio da YouTube.';
      res.status(422).json({ error: msg, code: 'FAILED' });
    }
  });

  const isProduction = process.env.NODE_ENV === 'production';
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build non trovato. Esegui npm run build.');
      }
    });
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`StemForge server attivo su http://${HOST}:${PORT}`);
  });
  server.on('error', (err) => {
    console.error(`Impossibile avviare il server su ${HOST}:${PORT}:`, err);
    process.exit(1);
  });
}

void startServer();
