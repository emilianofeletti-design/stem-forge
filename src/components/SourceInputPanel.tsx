import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  FileAudio,
  Info,
  Link2,
  Loader2,
  Mic,
  Radio,
  Settings2,
  Square,
  Upload,
  X,
} from 'lucide-react';
import {
  SEPARATION_MODE_CONFIG,
  SEPARATION_MODE_ORDER,
  type SeparationMode,
  type SeparationProgress,
  type YouTubeMetadata,
} from '../types/audio';
import {
  StaticHostingFallbackError,
  YouTubeBotCheckError,
  extractYouTubeId,
  fetchAudioViaCustomEndpoint,
  fetchYouTubeAudioFromApi,
  fetchYouTubeMetadata,
} from '../audio/youtubeHelper';

interface SourceInputPanelProps {
  separationMode: SeparationMode;
  onChangeSeparationMode: (mode: SeparationMode) => void;
  separationProgress: SeparationProgress | null;
  errorMessage: string | null;
  onDismissError: () => void;
  onCancelSeparation: () => void;
  onProcessAudioFile: (
    file: File,
    meta?: {
      title?: string;
      artist?: string;
      sourceUrl?: string;
      thumbnailUrl?: string;
      sourceType?: 'youtube' | 'file' | 'capture';
    }
  ) => void;
  onProcessArrayBuffer: (
    data: ArrayBuffer,
    meta: {
      title: string;
      artist: string;
      sourceType: 'youtube' | 'file' | 'capture';
      sourceUrl?: string;
      thumbnailUrl?: string;
    }
  ) => void;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
}

type InputTab = 'youtube' | 'file';

const ENDPOINT_STORAGE_KEY = 'stemforge_custom_extractor_url';
const ALLOWED_YT_ORIGINS = new Set([
  'https://www.youtube.com',
  'https://www.youtube-nocookie.com',
]);

export const SourceInputPanel: React.FC<SourceInputPanelProps> = ({
  separationMode,
  onChangeSeparationMode,
  separationProgress,
  errorMessage,
  onDismissError,
  onCancelSeparation,
  onProcessAudioFile,
  onProcessArrayBuffer,
  fileInputRef,
}) => {
  const activeModeCfg = SEPARATION_MODE_CONFIG[separationMode];
  const stemCount = activeModeCfg.stems.length;
  const [activeTab, setActiveTab] = useState<InputTab>('youtube');
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [ytLoading, setYtLoading] = useState(false);
  const [ytStatusText, setYtStatusText] = useState<string | null>(null);
  const [ytMeta, setYtMeta] = useState<YouTubeMetadata | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  // Optional self-hosted CORS extractor endpoint (for static GitHub Pages hosting)
  const [showExtractorConfig, setShowExtractorConfig] = useState(false);
  const [customEndpoint, setCustomEndpoint] = useState(() => {
    try {
      return localStorage.getItem(ENDPOINT_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });

  // Real-time browser audio capture state (Auto YouTube Tab Capture OR Loopback/Mic)
  const [captureMode, setCaptureMode] = useState<'tab' | 'mic' | null>(null);
  const [captureSeconds, setCaptureSeconds] = useState(0);
  const [captureLevel, setCaptureLevel] = useState(0);

  const ytIframeRef = useRef<HTMLIFrameElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const captureStreamRef = useRef<MediaStream | null>(null);
  const captureChunksRef = useRef<Blob[]>([]);
  const captureTimerRef = useRef<number | null>(null);
  const meterCtxRef = useRef<AudioContext | null>(null);
  const meterRafRef = useRef<number>(0);

  useEffect(() => {
    try {
      localStorage.setItem(ENDPOINT_STORAGE_KEY, customEndpoint);
    } catch {
      // Ignore storage errors
    }
  }, [customEndpoint]);

  const sendYouTubeCommand = useCallback(
    (func: 'playVideo' | 'pauseVideo' | 'seekTo' | 'unMute', args: unknown[] = []) => {
      const win = ytIframeRef.current?.contentWindow;
      if (!win) return;
      win.postMessage(
        JSON.stringify({ event: 'command', func, args }),
        'https://www.youtube-nocookie.com'
      );
    },
    []
  );

  const registerYouTubeIframeListener = useCallback(() => {
    const win = ytIframeRef.current?.contentWindow;
    if (!win) return;
    // Handshake required by YouTube IFrame postMessage API to receive state change events
    win.postMessage(
      JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }),
      'https://www.youtube-nocookie.com'
    );
  }, []);

  const cleanupMeter = useCallback(() => {
    cancelAnimationFrame(meterRafRef.current);
    setCaptureLevel(0);
    if (meterCtxRef.current) {
      void meterCtxRef.current.close();
      meterCtxRef.current = null;
    }
  }, []);

  const stopAudioCapture = useCallback(() => {
    if (captureTimerRef.current) {
      window.clearInterval(captureTimerRef.current);
      captureTimerRef.current = null;
    }
    cleanupMeter();
    sendYouTubeCommand('pauseVideo');
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    }
    captureStreamRef.current?.getTracks().forEach((t) => t.stop());
    captureStreamRef.current = null;
    setCaptureMode(null);
  }, [cleanupMeter, sendYouTubeCommand]);

  // Listen for YouTube player "ENDED" (state === 0) so capture auto-stops & separates cleanly
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!ALLOWED_YT_ORIGINS.has(event.origin)) return;
      if (typeof event.data !== 'string' || !event.data.startsWith('{')) return;
      try {
        const msg = JSON.parse(event.data) as {
          event?: string;
          info?: { playerState?: number } | number;
        };
        const state =
          msg.event === 'onStateChange' && typeof msg.info === 'number'
            ? msg.info
            : msg.event === 'infoDelivery' &&
                typeof msg.info === 'object' &&
                msg.info !== null &&
                typeof msg.info.playerState === 'number'
              ? msg.info.playerState
              : null;

        // playerState === 0 means YouTube video playback ended
        if (state === 0 && mediaRecorderRef.current?.state === 'recording') {
          stopAudioCapture();
        }
      } catch {
        // Ignore malformed non-JSON messages
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [stopAudioCapture]);

  useEffect(() => {
    return () => {
      if (captureTimerRef.current) window.clearInterval(captureTimerRef.current);
      cleanupMeter();
      captureStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [cleanupMeter]);

  const handleAnalyzeYouTube = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setFallbackNotice(null);
    onDismissError();

    const videoId = extractYouTubeId(youtubeUrl);
    if (!videoId) {
      setLocalError(
        'Link YouTube non riconosciuto. Incolla un URL valido (es. https://www.youtube.com/watch?v=... o youtu.be/...).'
      );
      return;
    }

    setYtLoading(true);
    setYtStatusText('Estrazione audio da YouTube...');

    try {
      const metaPromise = fetchYouTubeMetadata(videoId);

      // 1. If user configured a custom CORS endpoint, use it first
      if (customEndpoint.trim()) {
        const meta = await metaPromise;
        setYtMeta(meta);
        const audioData = await fetchAudioViaCustomEndpoint(customEndpoint, meta.url);
        setYtStatusText(null);
        onProcessArrayBuffer(audioData, {
          title: meta.title,
          artist: meta.author,
          sourceType: 'youtube',
          sourceUrl: meta.url,
          thumbnailUrl: meta.thumbnailUrl,
        });
        return;
      }

      // 2. Try direct extraction via /api/youtube-audio
      try {
        const [meta, extracted] = await Promise.all([
          metaPromise,
          fetchYouTubeAudioFromApi(videoId),
        ]);

        const finalMeta: YouTubeMetadata = {
          ...meta,
          title: extracted.title || meta.title,
          author: extracted.author || meta.author,
        };
        setYtMeta(finalMeta);
        setYtStatusText(null);

        onProcessArrayBuffer(extracted.buffer, {
          title: finalMeta.title,
          artist: `${finalMeta.author} · YouTube`,
          sourceType: 'youtube',
          sourceUrl: finalMeta.url,
          thumbnailUrl: finalMeta.thumbnailUrl,
        });
      } catch (err) {
        const meta = await metaPromise;
        setYtMeta(meta);

        if (err instanceof YouTubeBotCheckError) {
          setFallbackNotice(
            `Player YouTube pronto: premi "Cattura automatica YouTube" e conferma la scheda già pre-selezionata. Il video partirà da solo da 0:00 e al termine verrà separato automaticamente in ${stemCount} stem.`
          );
        } else if (err instanceof StaticHostingFallbackError) {
          setFallbackNotice(
            'Modalità GitHub Pages pronta: premi "Cattura automatica YouTube" e conferma la scheda già pre-selezionata. Il player si avvierà automaticamente in registrazione e si fermerà a fine brano.'
          );
        } else {
          setFallbackNotice(
            err instanceof Error
              ? `${err.message} Premi "Cattura automatica YouTube" per registrare direttamente il player qui a fianco.`
              : 'Premi "Cattura automatica YouTube" per avviare la registrazione sincronizzata del player.'
          );
        }
      }
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Impossibile leggere il link YouTube.'
      );
    } finally {
      setYtLoading(false);
      setYtStatusText(null);
    }
  };

  const beginRecordingStream = (
    fullStream: MediaStream,
    audioOnlyStream: MediaStream,
    mode: 'tab' | 'mic',
    autoPlayYouTube: boolean
  ) => {
    captureStreamRef.current = fullStream;
    captureChunksRef.current = [];

    // Live input RMS level meter
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const meterCtx = new AudioCtx();
      meterCtxRef.current = meterCtx;
      const src = meterCtx.createMediaStreamSource(audioOnlyStream);
      const analyser = meterCtx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      const tickMeter = () => {
        analyser.getFloatTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
        setCaptureLevel(Math.min(1, Math.sqrt(sum / data.length) * 3.2));
        meterRafRef.current = requestAnimationFrame(tickMeter);
      };
      meterRafRef.current = requestAnimationFrame(tickMeter);
    } catch {
      // Meter optional
    }

    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : '';

    const recorder = mimeType
      ? new MediaRecorder(audioOnlyStream, { mimeType })
      : new MediaRecorder(audioOnlyStream);

    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) captureChunksRef.current.push(ev.data);
    };

    recorder.onstop = async () => {
      const blob = new Blob(captureChunksRef.current, {
        type: mimeType || 'audio/webm',
      });
      if (blob.size < 1000) {
        setLocalError(
          'Registrazione troppo breve. Lascia scorrere almeno qualche secondo di audio prima di fermare.'
        );
        return;
      }
      const buf = await blob.arrayBuffer();
      onProcessArrayBuffer(buf, {
        title: ytMeta ? ytMeta.title : 'Audio Catturato dal Browser',
        artist: ytMeta
          ? `${ytMeta.author} · ${mode === 'tab' ? 'YouTube Live Capture' : 'Ingresso Audio'}`
          : 'Cattura Audio Web',
        sourceType: ytMeta ? 'youtube' : 'capture',
        sourceUrl: ytMeta?.url,
        thumbnailUrl: ytMeta?.thumbnailUrl,
      });
    };

    fullStream.getTracks().forEach((track) => {
      track.onended = () => {
        if (mediaRecorderRef.current?.state === 'recording') {
          stopAudioCapture();
        }
      };
    });

    mediaRecorderRef.current = recorder;
    recorder.start(250);
    setCaptureMode(mode);
    setCaptureSeconds(0);
    captureTimerRef.current = window.setInterval(() => {
      setCaptureSeconds((s) => s + 1);
    }, 1000);

    // Automatically jump to 0:00 and start playing the embedded YouTube player!
    if (autoPlayYouTube && ytIframeRef.current) {
      registerYouTubeIframeListener();
      sendYouTubeCommand('unMute');
      sendYouTubeCommand('seekTo', [0, true]);
      sendYouTubeCommand('playVideo');
      // Repeat play trigger slightly later in case iframe just finished initializing
      window.setTimeout(() => {
        if (mediaRecorderRef.current?.state === 'recording') {
          registerYouTubeIframeListener();
          sendYouTubeCommand('playVideo');
        }
      }, 350);
    }
  };

  const startTabCapture = async (autoSelectCurrentTab = true) => {
    setLocalError(null);
    onDismissError();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      setLocalError(
        'La cattura audio da scheda richiede Chrome/Edge in una scheda autonoma (o su GitHub Pages). Usa "Registra ingresso / loopback" oppure carica un file MP3/WAV.'
      );
      return;
    }

    const audioConstraints: MediaTrackConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      // Chrome-specific: keep audio audible locally while capturing tab cleanly
      ...( { suppressLocalAudioPlayback: false } as Record<string, unknown> ),
    };

    let stream: MediaStream;
    try {
      if (autoSelectCurrentTab && ytMeta) {
        // Pre-selects THIS exact browser tab (hosting our embedded YouTube player)
        // in Chromium's picker so the user only confirms once!
        const currentTabOptions = {
          video: true,
          audio: audioConstraints,
          preferCurrentTab: true,
          selfBrowserSurface: 'include',
          surfaceSwitching: 'exclude',
          systemAudio: 'exclude',
        } as DisplayMediaStreamOptions;

        try {
          stream = await navigator.mediaDevices.getDisplayMedia(currentTabOptions);
        } catch (firstErr) {
          // Non-Chromium browsers may reject preferCurrentTab with TypeError -> fallback cleanly
          if (firstErr instanceof TypeError) {
            stream = await navigator.mediaDevices.getDisplayMedia({
              video: true,
              audio: audioConstraints,
            });
          } else {
            throw firstErr;
          }
        }
      } else {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: audioConstraints,
        });
      }

      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) {
        stream.getTracks().forEach((t) => t.stop());
        setLocalError(
          'Nessuna traccia audio rilevata. Nella finestra del browser attiva l’opzione "Condividi anche l’audio della scheda".'
        );
        return;
      }

      beginRecordingStream(
        stream,
        new MediaStream(audioTracks),
        'tab',
        Boolean(autoSelectCurrentTab && ytMeta)
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        setLocalError(
          'Condivisione scheda annullata o bloccata dall’anteprima incorporata. Apri l’app pubblicata su GitHub Pages (o in una scheda separata) per usare la cattura automatica.'
        );
      } else {
        setLocalError(
          'Impossibile avviare la cattura da scheda. Puoi usare "Registra ingresso / loopback" o caricare un file MP3/WAV.'
        );
      }
    }
  };

  const startMicOrLoopbackCapture = async () => {
    setLocalError(null);
    onDismissError();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setLocalError(
        'Ingresso audio non disponibile in questo browser. Carica un file audio locale.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      beginRecordingStream(stream, stream, 'mic', Boolean(ytMeta));
    } catch {
      setLocalError(
        'Permesso microfono/ingresso audio negato. Consenti l’accesso oppure carica un file MP3/WAV.'
      );
    }
  };

  const handleFileChange = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    setLocalError(null);
    setFallbackNotice(null);
    onDismissError();
    onProcessAudioFile(
      file,
      ytMeta
        ? {
            title: ytMeta.title,
            artist: ytMeta.author,
            sourceUrl: ytMeta.url,
            thumbnailUrl: ytMeta.thumbnailUrl,
            sourceType: 'youtube',
          }
        : undefined
    );
  };

  const combinedError = errorMessage || localError;
  const isCapturing = captureMode !== null;
  const isBusy = Boolean(separationProgress) || ytLoading;
  const originParam =
    typeof window !== 'undefined' && window.location.origin.startsWith('http')
      ? `&origin=${encodeURIComponent(window.location.origin)}`
      : '';

  return (
    <section
      aria-label="Sorgente audio"
      className="rounded-xl border border-white/[0.08] bg-[#14171C] p-5 sm:p-6"
    >
      {/* Hidden global file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*,.mp3,.wav,.flac,.ogg,.m4a,.webm"
        onChange={(e) => {
          handleFileChange(e.target.files);
          e.target.value = '';
        }}
        className="hidden"
      />

      {/* Mode Switcher Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F8FAFC] sm:text-2xl">
            Separa fino a 10 stem professionali nel browser
          </h1>
          <p className="mt-1 text-sm text-[#8A94A3]">
            Incolla un link YouTube o carica un brano · EQ Parametrico 6 bande · Pitch &amp; Tonalità in tempo reale
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Scegli sorgente audio"
          className="flex items-center gap-1 self-start rounded-lg bg-[#0D0F12] p-1 sm:self-auto"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'youtube'}
            onClick={() => setActiveTab('youtube')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'youtube'
                ? 'bg-[#22262E] text-white'
                : 'text-[#8A94A3] hover:text-white'
            }`}
          >
            <Link2 className="h-3.5 w-3.5" />
            Link YouTube
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'file'}
            onClick={() => setActiveTab('file')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'file'
                ? 'bg-[#22262E] text-white'
                : 'text-[#8A94A3] hover:text-white'
            }`}
          >
            <FileAudio className="h-3.5 w-3.5" />
            File locale
          </button>
        </div>
      </div>

      {/* Stem Count Mode Selector (4 / 6 / 8 Stem Pro with Drum Kit Split) */}
      <div className="mt-4 flex flex-col gap-2 rounded-lg border border-white/[0.07] bg-[#101318] px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-[#CBD5E1] whitespace-nowrap shrink-0">
            Tracce da estrarre:
          </span>
          <div
            role="radiogroup"
            aria-label="Modalità numero di stem"
            className="flex items-center gap-1 rounded-md bg-[#0B0D10] p-0.5"
          >
            {SEPARATION_MODE_ORDER.map((modeId) => {
              const cfg = SEPARATION_MODE_CONFIG[modeId];
              const active = separationMode === modeId;
              return (
                <button
                  key={modeId}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={isBusy}
                  onClick={() => onChangeSeparationMode(modeId)}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
                    active
                      ? 'bg-[#E85D2A] text-white'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {cfg.label}
                </button>
              );
            })}
          </div>
        </div>
        <span className="text-xs text-[#8A94A3]">{activeModeCfg.description}</span>
      </div>

      {/* Tab 1: YouTube Link Direct Extraction + Auto-Sync Tab Capture */}
      {activeTab === 'youtube' && (
        <div className="mt-5 flex flex-col gap-4">
          <form
            onSubmit={handleAnalyzeYouTube}
            className="flex flex-col gap-2.5 sm:flex-row"
          >
            <div className="relative flex-1">
              <Link2 className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
              <input
                type="text"
                inputMode="url"
                value={youtubeUrl}
                onChange={(e) => setYoutubeUrl(e.target.value)}
                placeholder="Incolla link YouTube (es. https://www.youtube.com/watch?v=... o youtu.be/...)"
                aria-label="Link YouTube"
                disabled={isBusy}
                className="h-11 w-full rounded-lg border border-white/[0.1] bg-[#0D0F12] pr-3 pl-10 text-sm text-[#F8FAFC] placeholder-[#64748B] transition-colors focus:border-[#E85D2A] focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={isBusy}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-[#E85D2A] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#D45121] disabled:opacity-50 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E85D2A]"
            >
              {ytLoading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Estrazione...
                </>
              ) : (
                'Estrai e Separa'
              )}
            </button>

            <button
              type="button"
              onClick={() => setShowExtractorConfig((v) => !v)}
              aria-expanded={showExtractorConfig}
              title="Configura endpoint estrattore opzionale per GitHub Pages"
              className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181C22] px-3.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/20 hover:text-white whitespace-nowrap shrink-0"
            >
              <Settings2 className="h-4 w-4" />
              API opzionale
            </button>
          </form>

          {/* Optional Self-Hosted Extractor Endpoint */}
          {showExtractorConfig && (
            <div className="rounded-lg border border-white/[0.08] bg-[#0F1216] p-3.5 text-xs text-[#94A3B8]">
              <label htmlFor="custom-extractor" className="block font-medium text-[#E2E8F0]">
                Endpoint estrattore audio personale (opzionale)
              </label>
              <p className="mt-0.5 text-[#7E8898]">
                Se ospiti un tuo estrattore Cobalt o yt-dlp compatibile CORS, inseriscilo qui per scaricare qualsiasi video YouTube in un clic anche da GitHub Pages statico.
              </p>
              <input
                id="custom-extractor"
                type="url"
                value={customEndpoint}
                onChange={(e) => setCustomEndpoint(e.target.value)}
                placeholder="https://tuo-estrattore-cors.esempio.it/"
                className="mt-2 h-9 w-full rounded-md border border-white/[0.1] bg-[#14171C] px-3 font-mono text-xs text-[#F1F5F9] placeholder-[#64748B] focus:border-[#E85D2A] focus:outline-none"
              />
            </div>
          )}

          {/* Embedded YouTube Player + Auto-Sync Browser Tab Capture */}
          {ytMeta && fallbackNotice && (
            <div className="grid grid-cols-1 gap-4 rounded-lg border border-white/[0.09] bg-[#0F1216] p-4 lg:grid-cols-[336px_1fr]">
              <div className="overflow-hidden rounded-md border border-white/[0.08] bg-black">
                <iframe
                  ref={ytIframeRef}
                  title={ytMeta.title}
                  onLoad={registerYouTubeIframeListener}
                  src={`https://www.youtube-nocookie.com/embed/${ytMeta.videoId}?enablejsapi=1&rel=0${originParam}`}
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  className="aspect-video w-full"
                />
              </div>

              <div className="flex flex-col justify-between gap-3">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-base font-semibold text-[#F8FAFC]">
                        {ytMeta.title}
                      </h3>
                      <p className="mt-0.5 text-xs text-[#8A94A3]">
                        {ytMeta.author} · ID {ytMeta.videoId}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (isCapturing) stopAudioCapture();
                        setFallbackNotice(null);
                      }}
                      aria-label="Chiudi pannello cattura YouTube"
                      className="text-[#64748B] hover:text-white"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="mt-2.5 flex items-start gap-2 rounded-md border border-[#E85D2A]/30 bg-[#E85D2A]/10 px-3 py-2 text-xs leading-relaxed text-[#FBD3C2]">
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#E85D2A]" />
                    <span>{fallbackNotice}</span>
                  </div>
                </div>

                {/* Live Capture Signal Meter */}
                {isCapturing && (
                  <div className="flex flex-col gap-1.5 rounded-md border border-[#DC2626]/35 bg-[#16191F] px-3 py-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#FCA5A5]">
                        Registrazione sincronizzata ({captureMode === 'tab' ? 'Player YouTube' : 'Ingresso audio'})
                      </span>
                      <span className="font-mono tabular-nums text-[#F8FAFC]">
                        {String(Math.floor(captureSeconds / 60)).padStart(2, '0')}:
                        {String(captureSeconds % 60).padStart(2, '0')}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                      <div
                        className="h-full origin-left rounded-full bg-[#34D399] transition-transform duration-75"
                        style={{ transform: `scaleX(${Math.max(0.03, captureLevel)})` }}
                      />
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  {!isCapturing ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void startTabCapture(true)}
                        disabled={isBusy}
                        className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#E85D2A] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <Radio className="h-4 w-4" />
                        Cattura automatica YouTube
                      </button>

                      <button
                        type="button"
                        onClick={() => void startMicOrLoopbackCapture()}
                        disabled={isBusy}
                        className="inline-flex h-10 items-center gap-2 rounded-lg border border-white/[0.1] bg-[#181C22] px-3.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/20 hover:text-white disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <Mic className="h-3.5 w-3.5" />
                        Ingresso / loopback
                      </button>

                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={isBusy}
                        className="inline-flex h-10 items-center gap-2 rounded-lg border border-white/[0.1] bg-[#181C22] px-3.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/20 hover:text-white disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <Upload className="h-3.5 w-3.5" />
                        Allega MP3 / WAV
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={stopAudioCapture}
                      className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#DC2626] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#B91C1C] whitespace-nowrap shrink-0"
                    >
                      <Square className="h-3.5 w-3.5 fill-current" />
                      Ferma e separa in {stemCount} stem ({captureSeconds}s)
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Secondary utility row when fallback panel is closed */}
          {!fallbackNotice && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3.5 text-xs text-[#8A94A3]">
              <span>
                Supporta youtube.com, youtu.be, YouTube Music e Shorts · Cattura sincronizzata con avvio automatico del player su Chrome/Edge.
              </span>
              <div className="flex items-center gap-3">
                {!isCapturing ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void startTabCapture(false)}
                      disabled={isBusy}
                      className="inline-flex items-center gap-1.5 font-medium text-[#E2E8F0] transition-colors hover:text-[#E85D2A] whitespace-nowrap shrink-0"
                    >
                      <Radio className="h-3.5 w-3.5" />
                      Cattura altra scheda
                    </button>
                    <button
                      type="button"
                      onClick={() => void startMicOrLoopbackCapture()}
                      disabled={isBusy}
                      className="inline-flex items-center gap-1.5 font-medium text-[#CBD5E1] transition-colors hover:text-white whitespace-nowrap shrink-0"
                    >
                      <Mic className="h-3.5 w-3.5" />
                      Ingresso audio
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={stopAudioCapture}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#DC2626] px-3 py-1.5 font-medium text-white whitespace-nowrap shrink-0"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    Ferma e separa ({captureSeconds}s)
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Local Audio File Dropzone */}
      {activeTab === 'file' && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDraggingFile(true);
          }}
          onDragLeave={() => setIsDraggingFile(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDraggingFile(false);
            handleFileChange(e.dataTransfer.files);
          }}
          className={`mt-5 flex flex-col items-center justify-center rounded-lg border border-dashed px-6 py-8 text-center transition-colors ${
            isDraggingFile
              ? 'border-[#E85D2A] bg-[#E85D2A]/10'
              : 'border-white/[0.15] bg-[#0F1216] hover:border-white/25'
          }`}
        >
          <Upload className="h-6 w-6 text-[#E85D2A]" />
          <p className="mt-2.5 text-sm font-medium text-[#F1F5F9]">
            Trascina qui un brano audio oppure selezionalo dal dispositivo
          </p>
          <p className="mt-1 text-xs text-[#8A94A3]">
            Supporta MP3, WAV, FLAC, M4A e OGG · L’audio resta privatamente nel tuo browser
          </p>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => fileInputRef.current?.click()}
            className="mt-4 inline-flex h-10 items-center gap-2 rounded-lg bg-[#E85D2A] px-5 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] disabled:opacity-50"
          >
            Scegli file audio
          </button>
        </div>
      )}

      {/* Live YouTube Download or AI Separation Progress Bar */}
      {(ytStatusText || separationProgress) && (
        <div className="mt-4 rounded-lg border border-[#E85D2A]/35 bg-[#0F1216] p-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-sm font-medium text-[#F8FAFC]">
              <Loader2 className="h-4 w-4 animate-spin text-[#E85D2A]" />
              <span>{separationProgress ? separationProgress.label : ytStatusText}</span>
            </div>
            <div className="flex items-center gap-3">
              {separationProgress && (
                <>
                  <span className="font-mono text-xs font-semibold tabular-nums text-[#E85D2A]">
                    {separationProgress.percent}%
                  </span>
                  <button
                    type="button"
                    onClick={onCancelSeparation}
                    className="text-xs text-[#94A3B8] hover:text-white"
                  >
                    Annulla
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
            <div
              className="h-full origin-left rounded-full bg-[#E85D2A] transition-transform duration-150"
              style={{
                transform: `scaleX(${
                  separationProgress ? separationProgress.percent / 100 : 0.12
                })`,
              }}
            />
          </div>
        </div>
      )}

      {/* Error feedback */}
      {combinedError && (
        <div
          role="alert"
          className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-[#DC2626]/40 bg-[#DC2626]/10 px-4 py-2.5 text-xs text-[#FCA5A5]"
        >
          <span>{combinedError}</span>
          <button
            type="button"
            onClick={() => {
              setLocalError(null);
              onDismissError();
            }}
            aria-label="Chiudi avviso"
            className="text-[#FCA5A5] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </section>
  );
};
