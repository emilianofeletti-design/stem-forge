import type { YouTubeMetadata } from '../types/audio';

const YT_PATTERNS = [
  /(?:youtube\.com\/watch\?[^\s]*v=)([a-zA-Z0-9_-]{11})/,
  /(?:youtu\.be\/)([a-zA-Z0-9_-]{11})/,
  /(?:youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
  /(?:youtube\.com\/live\/)([a-zA-Z0-9_-]{11})/,
  /(?:youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/,
  /(?:youtube\.com\/v\/)([a-zA-Z0-9_-]{11})/,
  /(?:music\.youtube\.com\/watch\?[^\s]*v=)([a-zA-Z0-9_-]{11})/,
  /(?:m\.youtube\.com\/watch\?[^\s]*v=)([a-zA-Z0-9_-]{11})/,
];

export class StaticHostingFallbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaticHostingFallbackError';
  }
}

export class YouTubeBotCheckError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'YouTubeBotCheckError';
  }
}

export function extractYouTubeId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  for (const regex of YT_PATTERNS) {
    const match = trimmed.match(regex);
    if (match?.[1]) return match[1];
  }
  return null;
}

export async function fetchYouTubeMetadata(rawUrl: string): Promise<YouTubeMetadata> {
  const videoId = extractYouTubeId(rawUrl);
  if (!videoId) {
    throw new Error(
      'Inserisci un link YouTube valido (es. youtube.com/watch?v=... oppure youtu.be/...).'
    );
  }

  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const fallbackThumb = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  try {
    const resp = await fetch(
      `https://noembed.com/embed?url=${encodeURIComponent(canonicalUrl)}`
    );
    if (resp.ok) {
      const data = await resp.json();
      if (data && !data.error) {
        return {
          videoId,
          url: canonicalUrl,
          title: data.title || `Video YouTube (${videoId})`,
          author: data.author_name || 'YouTube',
          thumbnailUrl: data.thumbnail_url || fallbackThumb,
        };
      }
    }
  } catch {
    // Offline or blocked oEmbed: still return valid parsed video metadata
  }

  return {
    videoId,
    url: canonicalUrl,
    title: `Traccia YouTube · ${videoId}`,
    author: 'YouTube',
    thumbnailUrl: fallbackThumb,
  };
}

export interface ExtractedYouTubeAudio {
  buffer: ArrayBuffer;
  title?: string;
  author?: string;
  durationSeconds?: number;
}

/**
 * Fetches real audio stream via the integrated /api/youtube-audio proxy route.
 * On static-only hosts like GitHub Pages (where /api/* returns 404 or HTML),
 * throws StaticHostingFallbackError so the UI can cleanly fall back to
 * a user-configured endpoint or browser tab audio capture.
 */
export async function fetchYouTubeAudioFromApi(
  videoId: string
): Promise<ExtractedYouTubeAudio> {
  const resp = await fetch(`/api/youtube-audio?id=${encodeURIComponent(videoId)}`);
  const contentType = (resp.headers.get('content-type') || '').toLowerCase();

  // On static hosts (e.g., GitHub Pages), /api/* returns 404 or index.html
  if (resp.status === 404 || contentType.includes('text/html')) {
    throw new StaticHostingFallbackError(
      'Modalità statica (GitHub Pages): usa la cattura scheda browser o un endpoint estrattore personalizzato.'
    );
  }

  if (!resp.ok) {
    let message = `Estrazione audio non riuscita (HTTP ${resp.status}).`;
    let code = '';
    if (contentType.includes('application/json')) {
      try {
        const body = (await resp.json()) as { error?: string; code?: string };
        if (body.error) message = body.error;
        if (body.code) code = body.code;
      } catch {
        // Use fallback error message
      }
    }
    if (code === 'BOT_CHECK' || /bot|accedi|sign in/i.test(message)) {
      throw new YouTubeBotCheckError(message);
    }
    throw new Error(message);
  }

  const rawTitle = resp.headers.get('x-track-title');
  const rawAuthor = resp.headers.get('x-track-author');
  const rawDur = resp.headers.get('x-track-duration');

  const buffer = await resp.arrayBuffer();
  if (buffer.byteLength < 1024) {
    throw new Error('Flusso audio ricevuto vuoto o danneggiato.');
  }

  return {
    buffer,
    title: rawTitle ? decodeURIComponent(rawTitle) : undefined,
    author: rawAuthor ? decodeURIComponent(rawAuthor) : undefined,
    durationSeconds: rawDur ? Number(rawDur) : undefined,
  };
}

/**
 * Optional self-hosted CORS extractor support (e.g. a Cobalt-compatible JSON endpoint
 * or direct audio proxy endpoint configured by the user for static GitHub Pages deploys).
 */
export async function fetchAudioViaCustomEndpoint(
  endpointBase: string,
  youtubeUrl: string
): Promise<ArrayBuffer> {
  const cleanEndpoint = endpointBase.trim().replace(/\/+$/, '');
  if (!cleanEndpoint) {
    throw new Error('Nessun endpoint estrattore configurato.');
  }

  try {
    const res = await fetch(cleanEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        url: youtubeUrl,
        downloadMode: 'audio',
        audioFormat: 'mp3',
      }),
    });

    if (res.ok) {
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const payload = (await res.json()) as { url?: string; audioUrl?: string };
        const streamUrl = payload.url || payload.audioUrl;
        if (streamUrl) {
          const audioResp = await fetch(streamUrl);
          if (!audioResp.ok) throw new Error('Download stream audio fallito.');
          return audioResp.arrayBuffer();
        }
      } else {
        return res.arrayBuffer();
      }
    }
  } catch {
    // Try GET fallback
  }

  const getUrl = `${cleanEndpoint}?url=${encodeURIComponent(youtubeUrl)}`;
  const fallbackRes = await fetch(getUrl);
  if (!fallbackRes.ok) {
    throw new Error(
      'Endpoint estrattore non raggiungibile o bloccato da CORS. Usa la cattura scheda browser o carica un file locale.'
    );
  }
  return fallbackRes.arrayBuffer();
}
