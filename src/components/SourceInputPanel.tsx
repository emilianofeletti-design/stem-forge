import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Cpu,
  Download,
  FileAudio,
  Info,
  Layers,
  Link2,
  Loader2,
  Mic,
  Power,
  Radio,
  RefreshCw,
  RotateCcw,
  Scissors,
  Server,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import {
  SEPARATION_MODE_CONFIG,
  SEPARATION_MODE_ORDER,
  type SeparationEngine,
  type SeparationMode,
  type SeparationProgress,
  type Stage1Profile,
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
import { StereoPcmRecorder } from '../audio/pcmRecorder';
import { getNeuralCacheStatus } from '../audio/neuralSeparator';
import { clearOpfsModelCache } from '../audio/modelCache';
import {
  detectUserOs,
  downloadStandaloneLocalInstaller,
  downloadStandaloneLocalUninstaller,
  type LocalInstallerOs,
} from '../audio/localLauncher';
import {
  DEFAULT_LOCAL_SERVER_URL,
  fetchYouTubeAudioViaLocalServer,
  type RemotePipeline,
  type RemoteServerHealth,
} from '../audio/remoteBackend';
import type { SavedSourceMeta } from '../audio/sourceBackup';

interface SourceInputPanelProps {
  separationMode: SeparationMode;
  onChangeSeparationMode: (mode: SeparationMode) => void;
  separationEngine: SeparationEngine;
  onChangeSeparationEngine: (engine: SeparationEngine) => void;
  stage1Profile: Stage1Profile;
  onChangeStage1Profile: (profile: Stage1Profile) => void;
  trimBeforeSeparate: boolean;
  onChangeTrimBeforeSeparate: (trim: boolean) => void;
  serverPipeline: RemotePipeline;
  serverHealth: RemoteServerHealth | null;
  serverChecking: boolean;
  localLaunching: boolean;
  localLaunchHint: string | null;
  onChangeServerPipeline: (pipeline: RemotePipeline) => void;
  onCheckServer: () => void;
  onLaunchLocalServer: () => void;
  onShutdownLocalServer: () => void;
  onClearLocalServerConfig: () => void;
  separationProgress: SeparationProgress | null;
  savedSourceInfo: SavedSourceMeta | null;
  hasActiveTrack: boolean;
  onRetrySeparation: () => void;
  onOpenTrimSavedSource: () => void;
  onDownloadSavedSource: () => void;
  onDiscardSavedSource: () => void;
  errorMessage: string | null;
  onDismissError: () => void;
  onCancelSeparation: () => void;
  ensureAudioContext: () => BaseAudioContext;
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
      rawExt?: string;
      rawMimeType?: string;
    }
  ) => void;
  onProcessAudioBuffer: (
    buffer: AudioBuffer,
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
  separationEngine,
  onChangeSeparationEngine,
  stage1Profile,
  onChangeStage1Profile,
  trimBeforeSeparate,
  onChangeTrimBeforeSeparate,
  serverPipeline,
  serverHealth,
  serverChecking,
  localLaunching,
  localLaunchHint,
  onChangeServerPipeline,
  onCheckServer,
  onLaunchLocalServer,
  onShutdownLocalServer,
  onClearLocalServerConfig,
  separationProgress,
  savedSourceInfo,
  hasActiveTrack,
  onRetrySeparation,
  onOpenTrimSavedSource,
  onDownloadSavedSource,
  onDiscardSavedSource,
  errorMessage,
  onDismissError,
  onCancelSeparation,
  ensureAudioContext,
  onProcessAudioFile,
  onProcessArrayBuffer,
  onProcessAudioBuffer,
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
  const [detectedOs] = useState<LocalInstallerOs>(() => detectUserOs());
  const [showAllOsInstallers, setShowAllOsInstallers] = useState(false);
  const [showUninstallPanel, setShowUninstallPanel] = useState(false);
  const [cacheClearedNotice, setCacheClearedNotice] = useState<string | null>(null);

  // Optional self-hosted CORS extractor endpoint (for static GitHub Pages hosting)
  const [showExtractorConfig, setShowExtractorConfig] = useState(false);
  const [customEndpoint, setCustomEndpoint] = useState(() => {
    try {
      return localStorage.getItem(ENDPOINT_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });

  // Real-time lossless Stereo PCM browser audio capture state
  const [captureMode, setCaptureMode] = useState<'tab' | 'mic' | null>(null);
  const [captureSeconds, setCaptureSeconds] = useState(0);
  const [captureLevelL, setCaptureLevelL] = useState(0);
  const [captureLevelR, setCaptureLevelR] = useState(0);
  const [captureIsStereo, setCaptureIsStereo] = useState(true);

  const [roformerCached, setRoformerCached] = useState(false);
  const [htdemucsCached, setHtdemucsCached] = useState(false);
  const [vocFtCached, setVocFtCached] = useState(false);
  const [metalHq5Cached, setMetalHq5Cached] = useState(false);
  const [hasWebGpu, setHasWebGpu] = useState<boolean | null>(null);

  const ytIframeRef = useRef<HTMLIFrameElement | null>(null);
  const pcmRecorderRef = useRef<StereoPcmRecorder | null>(null);
  const captureStreamRef = useRef<MediaStream | null>(null);
  const captureTimerRef = useRef<number | null>(null);
  const captureModeRef = useRef<'tab' | 'mic' | null>(null);

  const refreshNeuralCache = useCallback(() => {
    void getNeuralCacheStatus().then(
      ({ roformerCached: rf, htdemucsCached: hd, vocFtCached: vf, metalHq5Cached: mh, hasWebGpu: gpu }) => {
        setRoformerCached(rf);
        setHtdemucsCached(hd);
        setVocFtCached(vf);
        setMetalHq5Cached(mh);
        setHasWebGpu(gpu);
      }
    );
  }, []);

  const isSeparatingNow = Boolean(separationProgress);
  useEffect(() => {
    if (!isSeparatingNow) {
      refreshNeuralCache();
    }
  }, [isSeparatingNow, refreshNeuralCache]);

  const handleClearBrowserCache = async () => {
    const ok = await clearOpfsModelCache();
    refreshNeuralCache();
    setCacheClearedNotice(
      ok
        ? 'Cache modelli AI del browser svuotata (spazio su disco liberato).'
        : 'Nessun modello AI del browser trovato nella cache OPFS.'
    );
    window.setTimeout(() => setCacheClearedNotice(null), 5000);
  };

  const anyBrowserModelCached =
    roformerCached || htdemucsCached || vocFtCached || metalHq5Cached;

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

  const stopAudioCapture = useCallback(() => {
    if (captureTimerRef.current) {
      window.clearInterval(captureTimerRef.current);
      captureTimerRef.current = null;
    }
    sendYouTubeCommand('pauseVideo');

    const activeMode = captureModeRef.current;
    captureModeRef.current = null;
    setCaptureMode(null);
    setCaptureLevelL(0);
    setCaptureLevelR(0);

    captureStreamRef.current?.getTracks().forEach((t) => t.stop());
    captureStreamRef.current = null;

    const recorder = pcmRecorderRef.current;
    pcmRecorderRef.current = null;
    if (recorder) {
      const ctx = ensureAudioContext();
      const recordedBuffer = recorder.stopAndBuildBuffer(ctx);
      if (!recordedBuffer) {
        setLocalError(
          'Registrazione troppo breve. Lascia scorrere almeno qualche secondo di audio prima di fermare.'
        );
        return;
      }
      onProcessAudioBuffer(recordedBuffer, {
        title: ytMeta ? ytMeta.title : 'Audio Catturato dal Browser',
        artist: ytMeta
          ? `${ytMeta.author} · ${activeMode === 'tab' ? 'YouTube Stereo PCM' : 'Ingresso Audio'}`
          : 'Cattura Stereo PCM',
        sourceType: ytMeta ? 'youtube' : 'capture',
        sourceUrl: ytMeta?.url,
        thumbnailUrl: ytMeta?.thumbnailUrl,
      });
    }
  }, [ensureAudioContext, onProcessAudioBuffer, sendYouTubeCommand, ytMeta]);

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
        if (state === 0 && captureModeRef.current !== null) {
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
      pcmRecorderRef.current?.dispose();
      captureStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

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

      // 1b. If the user's local PC engine is online (has yt-dlp built in!), download original stereo audio in ~3s!
      if (serverHealth?.ok) {
        try {
          setYtStatusText('Download diretto audio da YouTube tramite PC Locale...');
          const meta = await metaPromise;
          setYtMeta(meta);
          const downloaded = await fetchYouTubeAudioViaLocalServer(
            DEFAULT_LOCAL_SERVER_URL,
            '',
            meta.url
          );
          setYtStatusText(null);
          onProcessArrayBuffer(downloaded.buffer, {
            title: meta.title,
            artist: `${meta.author} · YouTube`,
            sourceType: 'youtube',
            sourceUrl: meta.url,
            thumbnailUrl: meta.thumbnailUrl,
            rawExt: downloaded.ext,
            rawMimeType: downloaded.mimeType,
          });
          return;
        } catch {
          // Older local engine without /api/youtube-audio or yt-dlp blocked -> fall through cleanly
          setYtStatusText('Estrazione audio da YouTube...');
        }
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

  const beginRecordingStream = async (
    fullStream: MediaStream,
    audioOnlyStream: MediaStream,
    mode: 'tab' | 'mic',
    autoPlayYouTube: boolean
  ) => {
    captureStreamRef.current = fullStream;
    captureModeRef.current = mode;

    const recorder = new StereoPcmRecorder();
    pcmRecorderRef.current = recorder;

    await recorder.start(audioOnlyStream, ({ left, right, isStereo }) => {
      setCaptureLevelL(left);
      setCaptureLevelR(right);
      setCaptureIsStereo(isStereo);
    });

    fullStream.getTracks().forEach((track) => {
      track.onended = () => {
        if (captureModeRef.current !== null) {
          stopAudioCapture();
        }
      };
    });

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
        if (captureModeRef.current !== null) {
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
      channelCount: { ideal: 2 },
      sampleRate: { ideal: 48000 },
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      // Chrome-specific: keep audio audible locally while capturing tab cleanly in Stereo
      ...({ suppressLocalAudioPlayback: false } as Record<string, unknown>),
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

      await beginRecordingStream(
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
          channelCount: { ideal: 2 },
          sampleRate: { ideal: 48000 },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      await beginRecordingStream(stream, stream, 'mic', Boolean(ytMeta));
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

      {/* Stem Count Mode + AI Neural Engine Selector */}
      <div className="mt-4 flex flex-col gap-2.5 rounded-lg border border-white/[0.07] bg-[#101318] px-3.5 py-2.5">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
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
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-[#CBD5E1] whitespace-nowrap shrink-0">
                Tratto:
              </span>
              <div
                role="radiogroup"
                aria-label="Scegli se separare il brano intero o ritagliare prima un tratto"
                className="flex items-center gap-1 rounded-md bg-[#0B0D10] p-0.5"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={!trimBeforeSeparate}
                  disabled={isBusy}
                  onClick={() => onChangeTrimBeforeSeparate(false)}
                  className={`rounded px-2 py-1 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                    !trimBeforeSeparate
                      ? 'bg-[#22262E] text-white'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  Intero
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={trimBeforeSeparate}
                  disabled={isBusy}
                  onClick={() => onChangeTrimBeforeSeparate(true)}
                  title="Scegli Inizio e Fine del tratto prima di avviare la separazione (molto più veloce sui brani lunghi)"
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                    trimBeforeSeparate
                      ? 'bg-[#E85D2A]/25 text-[#FBD3C2] ring-1 ring-[#E85D2A]/60'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  <Scissors className="h-3 w-3" />
                  Taglia prima
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-[#CBD5E1] whitespace-nowrap shrink-0">
              Motore:
            </span>
            <div
              role="radiogroup"
              aria-label="Motore di separazione audio"
              className="flex flex-wrap items-center gap-1 rounded-md bg-[#0B0D10] p-0.5"
            >
              <button
                type="button"
                role="radio"
                aria-checked={separationEngine === 'server'}
                disabled={isBusy}
                onClick={() => onChangeSeparationEngine('server')}
                title="Motore AI sul tuo PC (CPU multi-core, GPU Windows DirectML o NVIDIA CUDA): zero download nel browser, nessun server esterno"
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                  separationEngine === 'server'
                    ? 'bg-[#10B981]/25 text-[#A7F3D0] ring-1 ring-[#10B981]/60'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                <Server className="h-3.5 w-3.5" />
                PC Locale (AI)
                {serverHealth?.ok && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-[#34D399]"
                    aria-label="PC Locale attivo"
                  />
                )}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={separationEngine === 'cascade-fast'}
                disabled={isBusy}
                onClick={() => onChangeSeparationEngine('cascade-fast')}
                title="Consigliato locale: Stadio 1 UVR MDX-Net (59 MB) → Stadio 2 HTDemucs sulla base senza voce (4-8× più veloce di RoFormer)"
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                  separationEngine === 'cascade-fast'
                    ? 'bg-[#E85D2A]/25 text-[#FBD3C2] ring-1 ring-[#E85D2A]/60'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                Cascata Veloce
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={separationEngine === 'cascade'}
                disabled={isBusy}
                onClick={() => onChangeSeparationEngine('cascade')}
                title="Massima qualità per GPU dedicate: Stadio 1 UVR → Stadio 2 BS-RoFormer-SW (336 MB, più lento)"
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                  separationEngine === 'cascade'
                    ? 'bg-[#10B981]/25 text-[#6EE7B7] ring-1 ring-[#10B981]/50'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                Cascata Max
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={separationEngine === 'htdemucs'}
                disabled={isBusy}
                onClick={() => onChangeSeparationEngine('htdemucs')}
                title="Passata singola Meta HTDemucs 6-Stem (solo 1 modello, veloce)"
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                  separationEngine === 'htdemucs'
                    ? 'bg-[#38BDF8]/20 text-[#7DD3FC] ring-1 ring-[#38BDF8]/45'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                <Cpu className="h-3.5 w-3.5" />
                HTDemucs
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={separationEngine === 'fast'}
                disabled={isBusy}
                onClick={() => onChangeSeparationEngine('fast')}
                title="Separazione spettrale istantanea (~2 sec, zero download)"
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                  separationEngine === 'fast'
                    ? 'bg-[#22262E] text-white'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                <Zap className="h-3.5 w-3.5" />
                DSP (~2s)
              </button>
            </div>
          </div>
        </div>

        {/* Stage 1 UVR MDX-Net profile selector when either cascade engine is active */}
        {(separationEngine === 'cascade-fast' || separationEngine === 'cascade') && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.05] pt-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-medium text-[#CBD5E1] whitespace-nowrap shrink-0">
                Stadio 1 (Voce):
              </span>
              <div
                role="radiogroup"
                aria-label="Profilo Stadio 1 separazione voce"
                className="flex flex-wrap items-center gap-1 rounded-md bg-[#0B0D10] p-0.5"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={stage1Profile === 'metal'}
                  disabled={isBusy}
                  onClick={() => onChangeStage1Profile('metal')}
                  title="Veloce (59 MB): UVR MDX-Net Inst HQ5 FT Metal, ottimizzato per chitarre distorte rock/metal"
                  className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                    stage1Profile === 'metal'
                      ? 'bg-[#22262E] text-white ring-1 ring-[#E85D2A]/45'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  Rock / Metal (59 MB)
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={stage1Profile === 'balanced'}
                  disabled={isBusy}
                  onClick={() => onChangeStage1Profile('balanced')}
                  title="Veloce (66 MB): UVR MDX-Net Voc_FT classico MIT"
                  className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                    stage1Profile === 'balanced'
                      ? 'bg-[#22262E] text-white ring-1 ring-white/25'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  Voce (66 MB)
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={stage1Profile === 'ensemble'}
                  disabled={isBusy}
                  onClick={() => onChangeStage1Profile('ensemble')}
                  title="2× più lento: esegue sia Voc_FT che Metal HQ5 e li media"
                  className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                    stage1Profile === 'ensemble'
                      ? 'bg-[#22262E] text-white ring-1 ring-white/25'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  Ensemble (2× lento)
                </button>
              </div>
            </div>
            <span className="text-[11px] text-[#7E8898]">
              1° Voce isolata · 2° {separationEngine === 'cascade-fast' ? 'HTDemucs veloce' : 'BS-RoFormer'} (scaricato in background)
            </span>
          </div>
        )}

        {/* Inline Local PC AI Engine (1-Click On-Demand, Zero Cloud Servers) */}
        {separationEngine === 'server' && (
          <div className="flex flex-col gap-3 border-t border-white/[0.06] pt-2.5">
            {/* Row 1: On-Demand Local PC Engine (Zero PowerShell, Zero Auto-Start, Auto-Shutdown) */}
            <div className="flex flex-col gap-2 rounded-md border border-white/[0.07] bg-[#0B0D10] p-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                {!serverHealth?.ok ? (
                  <>
                    <button
                      type="button"
                      disabled={localLaunching || isBusy}
                      onClick={onLaunchLocalServer}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#10B981] px-3 text-xs font-semibold text-[#052E16] transition-colors hover:bg-[#34D399] disabled:opacity-60 whitespace-nowrap shrink-0"
                    >
                      {localLaunching ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          Avvio PC Locale...
                        </>
                      ) : (
                        <>
                          <Power className="h-3.5 w-3.5" />
                          Avvia PC Locale
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={serverChecking || localLaunching}
                      onClick={onCheckServer}
                      title="Controlla se il motore AI locale è già attivo sul tuo computer"
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#181C22] px-2.5 text-[11px] font-medium text-[#E2E8F0] transition-colors hover:border-[#10B981]/50 hover:text-white disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      {serverChecking ? (
                        <Loader2 className="h-3 w-3 animate-spin text-[#34D399]" />
                      ) : (
                        <RefreshCw className="h-3 w-3 text-[#94A3B8]" />
                      )}
                      Verifica
                    </button>
                  </>
                ) : (
                  <>
                    <span className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#10B981]/15 px-2.5 text-xs font-medium text-[#6EE7B7] ring-1 ring-[#10B981]/40 whitespace-nowrap shrink-0">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#34D399]" />
                      {serverHealth.preloading
                        ? 'PC Locale: caricamento modelli in memoria...'
                        : 'PC Locale pronto'}
                    </span>
                    {serverHealth.localMode && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={onShutdownLocalServer}
                        title="Spegni subito il motore locale per liberare RAM/GPU (altrimenti si spegne da solo 20 min dopo la chiusura)"
                        className="inline-flex h-8 items-center gap-1 rounded-md border border-white/[0.1] bg-[#14171C] px-2.5 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:border-white/25 hover:text-white disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <Power className="h-3 w-3" />
                        Spegni
                      </button>
                    )}
                  </>
                )}

                <span className="text-[11px] text-[#8A94A3]">
                  Gira solo sul tuo PC · nessun avvio automatico · si spegne da solo dopo 20 min.
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-[#7E8898] whitespace-nowrap shrink-0">
                  Setup PC:
                </span>
                <button
                  type="button"
                  onClick={() => downloadStandaloneLocalInstaller(detectedOs)}
                  title="Scarica un singolo file da aprire con doppio clic: configura Python, DirectML/CUDA e link stemforge:// una sola volta"
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#181C22] px-2.5 text-[11px] font-medium text-[#E2E8F0] transition-colors hover:border-[#10B981]/50 hover:text-white whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5 text-[#34D399]" />
                  {detectedOs === 'windows'
                    ? 'Installa Windows (.bat)'
                    : detectedOs === 'mac'
                      ? 'Installa Mac (.command)'
                      : 'Installa Linux (.sh)'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowAllOsInstallers((v) => !v);
                    setShowUninstallPanel(false);
                  }}
                  className="h-8 rounded-md px-2 text-[11px] text-[#8A94A3] transition-colors hover:text-white whitespace-nowrap shrink-0"
                >
                  {showAllOsInstallers ? 'Chiudi' : 'Altri OS'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowUninstallPanel((v) => !v);
                    setShowAllOsInstallers(false);
                  }}
                  title="Scarica lo script per rimuovere completamente motore locale, protocollo stemforge:// e tutti i modelli AI dal disco"
                  className={`inline-flex h-8 items-center gap-1 rounded-md px-2 text-[11px] transition-colors whitespace-nowrap shrink-0 ${
                    showUninstallPanel
                      ? 'bg-[#DC2626]/20 text-[#FCA5A5]'
                      : 'text-[#8A94A3] hover:text-[#FCA5A5]'
                  }`}
                >
                  <Trash2 className="h-3 w-3" />
                  Disinstalla
                </button>
              </div>
            </div>

            {showAllOsInstallers && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/[0.06] bg-[#0B0D10]/70 px-3 py-2 text-[11px] text-[#94A3B8]">
                <span>
                  Doppio clic una sola volta per installare (zero PowerShell, nessun servizio all’avvio del PC):
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => downloadStandaloneLocalInstaller('windows')}
                    className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#14171C] px-2 py-1 text-[11px] text-[#E2E8F0] hover:border-white/25 whitespace-nowrap shrink-0"
                  >
                    <Download className="h-3 w-3" />
                    Windows (.bat)
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadStandaloneLocalInstaller('mac')}
                    className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#14171C] px-2 py-1 text-[11px] text-[#E2E8F0] hover:border-white/25 whitespace-nowrap shrink-0"
                  >
                    <Download className="h-3 w-3" />
                    macOS (.command)
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadStandaloneLocalInstaller('linux')}
                    className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#14171C] px-2 py-1 text-[11px] text-[#E2E8F0] hover:border-white/25 whitespace-nowrap shrink-0"
                  >
                    <Download className="h-3 w-3" />
                    Linux (.sh)
                  </button>
                </div>
              </div>
            )}

            {showUninstallPanel && (
              <div className="flex flex-col gap-2 rounded-md border border-[#DC2626]/30 bg-[#DC2626]/[0.07] px-3 py-2.5 text-[11px] text-[#FECACA]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Rimozione completa con doppio clic: arresta il motore locale, elimina il protocollo <code className="text-white">stemforge://</code>, l’ambiente Python e <strong>tutti i modelli AI scaricati</strong>.
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        downloadStandaloneLocalUninstaller('windows');
                        onClearLocalServerConfig();
                      }}
                      className="inline-flex items-center gap-1 rounded border border-[#DC2626]/40 bg-[#14171C] px-2.5 py-1 text-[11px] font-medium text-[#FCA5A5] hover:border-[#EF4444] hover:text-white whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="h-3 w-3" />
                      Disinstalla Windows (.bat)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        downloadStandaloneLocalUninstaller('mac');
                        onClearLocalServerConfig();
                      }}
                      className="inline-flex items-center gap-1 rounded border border-[#DC2626]/40 bg-[#14171C] px-2.5 py-1 text-[11px] font-medium text-[#FCA5A5] hover:border-[#EF4444] hover:text-white whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="h-3 w-3" />
                      macOS (.command)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        downloadStandaloneLocalUninstaller('linux');
                        onClearLocalServerConfig();
                      }}
                      className="inline-flex items-center gap-1 rounded border border-[#DC2626]/40 bg-[#14171C] px-2.5 py-1 text-[11px] font-medium text-[#FCA5A5] hover:border-[#EF4444] hover:text-white whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="h-3 w-3" />
                      Linux (.sh)
                    </button>
                  </div>
                </div>
                {anyBrowserModelCached && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#DC2626]/20 pt-2 text-[#FCA5A5]">
                    <span>Hai anche modelli AI salvati nella cache locale del browser (OPFS).</span>
                    <button
                      type="button"
                      onClick={() => void handleClearBrowserCache()}
                      className="inline-flex items-center gap-1 rounded border border-white/15 bg-[#14171C] px-2.5 py-1 text-[11px] font-medium text-[#E2E8F0] hover:border-white/30 hover:text-white whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="h-3 w-3" />
                      Svuota cache browser
                    </button>
                  </div>
                )}
              </div>
            )}

            {cacheClearedNotice && (
              <div className="rounded-md border border-[#10B981]/35 bg-[#10B981]/10 px-3 py-1.5 text-[11px] text-[#A7F3D0]">
                {cacheClearedNotice}
              </div>
            )}

            {localLaunchHint && (
              <div className="rounded-md border border-[#F59E0B]/35 bg-[#F59E0B]/10 px-3 py-1.5 text-[11px] text-[#FDE68A]">
                {localLaunchHint}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-[#CBD5E1] whitespace-nowrap shrink-0">
                  Pipeline PC locale:
                </span>
                <div
                  role="radiogroup"
                  aria-label="Pipeline AI sul PC locale"
                  className="flex items-center gap-1 rounded-md bg-[#0B0D10] p-0.5"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={serverPipeline === 'cascade'}
                    disabled={isBusy}
                    onClick={() => onChangeServerPipeline('cascade')}
                    className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                      serverPipeline === 'cascade'
                        ? 'bg-[#10B981]/25 text-[#A7F3D0] ring-1 ring-[#10B981]/45'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    Cascata Max (BS-RoFormer ×2)
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={serverPipeline === 'cascade-fast'}
                    disabled={isBusy}
                    onClick={() => onChangeServerPipeline('cascade-fast')}
                    title="2 passaggi: Voce UVR (accelerata DirectML su Windows) + HTDemucs strumenti"
                    className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                      serverPipeline === 'cascade-fast'
                        ? 'bg-[#22262E] text-white ring-1 ring-white/20'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    Cascata Veloce (2-Pass)
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={serverPipeline === 'htdemucs'}
                    disabled={isBusy}
                    onClick={() => onChangeServerPipeline('htdemucs')}
                    title="Singolo passaggio HTDemucs 6-stem: circa 2x più veloce sui PC senza GPU NVIDIA"
                    className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                      serverPipeline === 'htdemucs'
                        ? 'bg-[#0EA5E9]/25 text-[#BAE6FD] ring-1 ring-[#0EA5E9]/45'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    1-Pass CPU (2×)
                  </button>
                </div>
              </div>

              <div className="text-right">
                {serverHealth?.ok ? (
                  <span className="font-mono text-[#6EE7B7]">
                    {serverHealth.cuda
                      ? 'CUDA'
                      : serverHealth.directml
                        ? 'DIRECTML'
                        : serverHealth.device.toUpperCase()}
                    {serverHealth.gpuName ? ` · ${serverHealth.gpuName}` : ''}
                    {serverHealth.preloading
                      ? ' · caricamento modelli...'
                      : ` · ${serverHealth.loadedModels.length} modelli in memoria · ${serverHealth.latencyMs} ms`}
                  </span>
                ) : serverHealth && !serverHealth.ok ? (
                  <span className="text-[#FCA5A5]">{serverHealth.error}</span>
                ) : (
                  <span className="text-[#7E8898]">
                    Elaborazione 100% sul tuo computer · nessun server esterno
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.05] pt-2 text-[11px] text-[#8A94A3]">
          <span>
            {activeModeCfg.description}
            {separationMode === '4-stems' && ' · predefinito (espandi a 6/8/10 stem istantaneamente dopo)'}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <span>
              {separationEngine === 'server'
                ? serverHealth?.ok
                  ? `PC Locale attivo (${serverHealth.gpuName || serverHealth.device.toUpperCase()}) · zero download nel browser`
                  : 'Clicca "Avvia PC Locale" (o installalo una sola volta con il file qui sopra)'
                : separationEngine === 'cascade-fast' || separationEngine === 'cascade'
                  ? (() => {
                      const s1Ready =
                        stage1Profile === 'ensemble'
                          ? vocFtCached && metalHq5Cached
                          : stage1Profile === 'metal'
                            ? metalHq5Cached
                            : vocFtCached;
                      const s2Ready =
                        separationEngine === 'cascade-fast' ? htdemucsCached : roformerCached;
                      const backendLbl = hasWebGpu ? 'WebGPU' : 'WASM 1-thread';
                      const name =
                        separationEngine === 'cascade-fast' ? 'Cascata Veloce' : 'Cascata Max';
                      if (s1Ready && s2Ready) {
                        return `${name} pronto in cache OPFS (${backendLbl})`;
                      }
                      const s1Mb =
                        stage1Profile === 'ensemble'
                          ? '120 MB'
                          : stage1Profile === 'metal'
                            ? '59 MB'
                            : '66 MB';
                      const s2Mb =
                        separationEngine === 'cascade-fast'
                          ? hasWebGpu
                            ? '272 MB'
                            : '136 MB'
                          : '336 MB';
                      return `${name} · ${s1Ready ? 'Stadio 1 già in cache' : s1Mb} + ${s2Ready ? 'Stadio 2 già in cache' : s2Mb} (${backendLbl})`;
                    })()
                  : separationEngine === 'htdemucs'
                    ? htdemucsCached
                      ? `HTDemucs pronto in cache OPFS (${hasWebGpu ? 'WebGPU' : 'WASM'})`
                      : `HTDemucs · ${hasWebGpu ? '272 MB WebGPU' : '136 MB WASM'} in cache OPFS`
                    : 'Istantaneo (~2s, zero download, zero modelli AI)'}
            </span>
            {separationEngine !== 'server' && anyBrowserModelCached && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleClearBrowserCache()}
                title="Elimina tutti i modelli AI salvati nella cache del browser (OPFS)"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-[#FCA5A5] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Trash2 className="h-3 w-3" />
                Svuota cache modelli
              </button>
            )}
          </div>
        </div>
        {separationEngine !== 'server' && cacheClearedNotice && (
          <div className="rounded-md border border-[#10B981]/35 bg-[#10B981]/10 px-3 py-1.5 text-[11px] text-[#A7F3D0]">
            {cacheClearedNotice}
          </div>
        )}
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

                {/* Live Stereo PCM Capture Signal Meter (L & R channels) */}
                {isCapturing && (
                  <div className="flex flex-col gap-1.5 rounded-md border border-[#DC2626]/35 bg-[#16191F] px-3 py-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#FCA5A5]">
                        Registrazione PCM {captureIsStereo ? 'Stereo' : 'Mono'} ({captureMode === 'tab' ? 'Player YouTube' : 'Ingresso audio'})
                      </span>
                      <span className="font-mono tabular-nums text-[#F8FAFC]">
                        {String(Math.floor(captureSeconds / 60)).padStart(2, '0')}:
                        {String(captureSeconds % 60).padStart(2, '0')}
                      </span>
                    </div>
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center gap-2">
                        <span className="w-3 font-mono text-[10px] text-[#8A94A3]">L</span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.08]">
                          <div
                            className="h-full origin-left rounded-full bg-[#34D399] transition-transform duration-75"
                            style={{ transform: `scaleX(${Math.max(0.03, captureLevelL)})` }}
                          />
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-3 font-mono text-[10px] text-[#8A94A3]">R</span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.08]">
                          <div
                            className="h-full origin-left rounded-full bg-[#34D399] transition-transform duration-75"
                            style={{ transform: `scaleX(${Math.max(0.03, captureLevelR)})` }}
                          />
                        </div>
                      </div>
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

      {/* Saved Source Audio Recovery Bar (never lose a long YouTube/mic recording!) */}
      {savedSourceInfo && !isBusy && (!hasActiveTrack || Boolean(combinedError)) && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#10B981]/35 bg-[#10B981]/10 px-4 py-3 text-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileAudio className="h-4 w-4 shrink-0 text-[#34D399]" />
            <div className="min-w-0">
              <div className="truncate font-medium text-[#ECFDF5]">
                Audio salvato pronto: {savedSourceInfo.title}
              </div>
              <div className="text-[11px] text-[#A7F3D0]/85">
                Durata{' '}
                {String(Math.floor(savedSourceInfo.duration / 60)).padStart(2, '0')}:
                {String(Math.floor(savedSourceInfo.duration % 60)).padStart(2, '0')} ·
                Conservato nel browser: puoi riprovare la separazione o scaricare il WAV senza rifare il play.
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onRetrySeparation}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#10B981] px-3 text-xs font-semibold text-[#062016] transition-colors hover:bg-[#34D399] whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Riprova separazione
            </button>
            <button
              type="button"
              onClick={onOpenTrimSavedSource}
              title="Scegli Inizio e Fine per separare solo la parte che ti serve"
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#E85D2A]/50 bg-[#E85D2A]/15 px-3 text-xs font-semibold text-[#FBD3C2] transition-colors hover:bg-[#E85D2A]/25 whitespace-nowrap shrink-0"
            >
              <Scissors className="h-3.5 w-3.5" />
              Taglia tratto
            </button>
            <button
              type="button"
              onClick={onDownloadSavedSource}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#10B981]/40 bg-[#0D0F12]/60 px-3 text-xs font-medium text-[#D1FAE5] transition-colors hover:bg-[#0D0F12] whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              Salva WAV sul PC
            </button>
            <button
              type="button"
              onClick={onDiscardSavedSource}
              aria-label="Rimuovi audio temporaneo salvato"
              title="Rimuovi backup temporaneo"
              className="text-[#A7F3D0]/70 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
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
