import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Cpu,
  Download,
  FileAudio,
  FolderOpen,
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
  onClose?: () => void;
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

type InputTab = 'youtube' | 'file' | 'capture';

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
  onClose,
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
      ({
        roformerCached: rf,
        htdemucsCached: hd,
        vocFtCached: vf,
        metalHq5Cached: mh,
        hasWebGpu: gpu,
      }) => {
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
          setYtStatusText('Estrazione audio da YouTube...');
        }
      }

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
            `Player YouTube pronto: premi "Cattura automatica YouTube" e conferma la scheda già pre-selezionata. Il video partirà da 0:00 e al termine verrà separato automaticamente in ${stemCount} stem.`
          );
        } else if (err instanceof StaticHostingFallbackError) {
          setFallbackNotice(
            'Modalità GitHub Pages pronta: premi "Cattura automatica YouTube" e conferma la scheda già pre-selezionata. Il player si avvierà in registrazione e si fermerà a fine brano.'
          );
        } else {
          setFallbackNotice(
            err instanceof Error
              ? `${err.message} Premi "Cattura automatica YouTube" per registrare il player qui a fianco.`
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

    if (autoPlayYouTube && ytIframeRef.current) {
      registerYouTubeIframeListener();
      sendYouTubeCommand('unMute');
      sendYouTubeCommand('seekTo', [0, true]);
      sendYouTubeCommand('playVideo');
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
        'La cattura audio da scheda richiede Chrome/Edge in una scheda autonoma. Usa "Ingresso audio / loopback" oppure carica un file MP3/WAV.'
      );
      return;
    }

    const audioConstraints: MediaTrackConstraints = {
      channelCount: { ideal: 2 },
      sampleRate: { ideal: 48000 },
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      ...({ suppressLocalAudioPlayback: false } as Record<string, unknown>),
    };

    let stream: MediaStream;
    try {
      if (autoSelectCurrentTab && ytMeta) {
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
          'Nessuna traccia audio rilevata. Nella finestra del browser attiva "Condividi anche l’audio della scheda".'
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
          'Condivisione scheda annullata o bloccata dall’anteprima incorporata. Apri l’app in una scheda separata per usare la cattura automatica.'
        );
      } else {
        setLocalError(
          'Impossibile avviare la cattura da scheda. Puoi usare "Ingresso audio" o caricare un file MP3/WAV.'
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
      aria-label="Importa sorgente audio e motore AI"
      className="flex flex-col overflow-hidden rounded-lg border border-[#14171D] bg-[#2D323B] text-[#EEF2F7] shadow-2xl"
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

      {/* DAW Studio Window Titlebar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#181B21] bg-[#242830] px-4 py-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <FolderOpen className="h-4 w-4 text-[#E85D2A] shrink-0" />
          <h2 className="truncate text-xs font-semibold tracking-tight text-[#F3F6FA]">
            Importa Media &amp; Motore di Separazione
          </h2>
          <span className="hidden text-[11px] text-[#9BA4B2] sm:inline">
            · {activeModeCfg.label} · {activeModeCfg.description}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {/* Source Tab Switcher */}
          <div
            role="tablist"
            aria-label="Tipo di sorgente audio"
            className="flex items-center gap-0.5 rounded bg-[#1B1F26] p-0.5 border border-black/30"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'youtube'}
              onClick={() => setActiveTab('youtube')}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'youtube'
                  ? 'bg-[#464E5C] text-white'
                  : 'text-[#AEB6C2] hover:text-white'
              }`}
            >
              <Link2 className="h-3 w-3" />
              YouTube
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'file'}
              onClick={() => setActiveTab('file')}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'file'
                  ? 'bg-[#464E5C] text-white'
                  : 'text-[#AEB6C2] hover:text-white'
              }`}
            >
              <FileAudio className="h-3 w-3" />
              File Locale
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'capture'}
              onClick={() => setActiveTab('capture')}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'capture'
                  ? 'bg-[#464E5C] text-white'
                  : 'text-[#AEB6C2] hover:text-white'
              }`}
            >
              <Radio className="h-3 w-3" />
              Registra Audio
            </button>
          </div>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Chiudi finestra sorgente"
              title="Chiudi (Esc)"
              className="inline-flex h-7 w-7 items-center justify-center rounded border border-white/[0.1] bg-[#323844] text-[#CBD5E1] transition-colors hover:bg-[#434B59] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Main Window Body */}
      <div className="flex flex-col gap-3.5 p-4">
        {/* Input Row by Active Tab */}
        {activeTab === 'youtube' && (
          <div className="flex flex-col gap-3">
            <form onSubmit={handleAnalyzeYouTube} className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <Link2 className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#8F98A8]" />
                <input
                  type="text"
                  inputMode="url"
                  value={youtubeUrl}
                  onChange={(e) => setYoutubeUrl(e.target.value)}
                  placeholder="Incolla link YouTube (youtube.com, youtu.be, YouTube Music, Shorts)..."
                  aria-label="Link YouTube"
                  disabled={isBusy}
                  className="h-10 w-full rounded border border-[#181B21] bg-[#1D2128] pr-3 pl-9 text-xs text-[#F3F6FA] placeholder-[#828B9A] transition-colors focus:border-[#E85D2A] focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={isBusy}
                className="inline-flex h-10 items-center justify-center gap-2 rounded bg-[#E85D2A] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {ytLoading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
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
                title="Configura endpoint estrattore opzionale"
                className={`inline-flex h-10 items-center justify-center gap-1.5 rounded border px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  showExtractorConfig
                    ? 'border-[#E85D2A]/70 bg-[#3B424F] text-white'
                    : 'border-white/[0.12] bg-[#363C47] text-[#D8DFE9] hover:bg-[#434A57] hover:text-white'
                }`}
              >
                <Settings2 className="h-3.5 w-3.5" />
                API
              </button>
            </form>

            {showExtractorConfig && (
              <div className="rounded border border-[#181B21] bg-[#23272F] p-3 text-xs text-[#B6BFCB]">
                <label htmlFor="custom-extractor" className="block font-medium text-[#EEF2F7]">
                  Endpoint estrattore audio personale (opzionale)
                </label>
                <p className="mt-0.5 text-[11px] text-[#96A0B0]">
                  Inserisci un tuo endpoint Cobalt o yt-dlp CORS per scaricare video YouTube direttamente da GitHub Pages.
                </p>
                <input
                  id="custom-extractor"
                  type="url"
                  value={customEndpoint}
                  onChange={(e) => setCustomEndpoint(e.target.value)}
                  placeholder="https://tuo-estrattore-cors.esempio.it/"
                  className="mt-2 h-8 w-full rounded border border-[#181B21] bg-[#1B1F26] px-2.5 font-mono text-xs text-[#F1F5F9] placeholder-[#7B8494] focus:border-[#E85D2A] focus:outline-none"
                />
              </div>
            )}

            {/* Embedded YouTube Player + Auto-Sync Tab Capture */}
            {ytMeta && fallbackNotice && (
              <div className="grid grid-cols-1 gap-3.5 rounded border border-[#181B21] bg-[#23272F] p-3.5 lg:grid-cols-[310px_1fr]">
                <div className="overflow-hidden rounded border border-black/40 bg-black">
                  <iframe
                    ref={ytIframeRef}
                    title={ytMeta.title}
                    onLoad={registerYouTubeIframeListener}
                    src={`https://www.youtube-nocookie.com/embed/${ytMeta.videoId}?enablejsapi=1&rel=0${originParam}`}
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    className="aspect-video w-full"
                  />
                </div>

                <div className="flex flex-col justify-between gap-2.5">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="truncate text-sm font-semibold text-[#F8FAFC]">
                          {ytMeta.title}
                        </h3>
                        <p className="mt-0.5 text-[11px] text-[#9CA5B4]">
                          {ytMeta.author} · ID {ytMeta.videoId}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (isCapturing) stopAudioCapture();
                          setFallbackNotice(null);
                        }}
                        aria-label="Chiudi player YouTube"
                        className="text-[#8F98A8] hover:text-white"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="mt-2 flex items-start gap-2 rounded border border-[#E85D2A]/40 bg-[#E85D2A]/12 px-2.5 py-2 text-[11px] leading-relaxed text-[#FFD8C7]">
                      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#E85D2A]" />
                      <span>{fallbackNotice}</span>
                    </div>
                  </div>

                  {isCapturing && (
                    <div className="flex flex-col gap-1 rounded border border-[#DC2626]/45 bg-[#1B1F26] px-3 py-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-[#FCA5A5]">
                          REC PCM {captureIsStereo ? 'Stereo' : 'Mono'} ({captureMode === 'tab' ? 'Player YouTube' : 'Ingresso'})
                        </span>
                        <span className="font-mono tabular-nums text-[#F8FAFC]">
                          {String(Math.floor(captureSeconds / 60)).padStart(2, '0')}:
                          {String(captureSeconds % 60).padStart(2, '0')}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-2.5 font-mono text-[9px] text-[#9CA5B4]">L</span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-black/40">
                          <div
                            className="h-full origin-left bg-[#10E068] transition-transform duration-75"
                            style={{ transform: `scaleX(${Math.max(0.03, captureLevelL)})` }}
                          />
                        </div>
                        <span className="w-2.5 font-mono text-[9px] text-[#9CA5B4]">R</span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-black/40">
                          <div
                            className="h-full origin-left bg-[#10E068] transition-transform duration-75"
                            style={{ transform: `scaleX(${Math.max(0.03, captureLevelR)})` }}
                          />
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
                          className="inline-flex h-9 items-center gap-1.5 rounded bg-[#E85D2A] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] disabled:opacity-50 whitespace-nowrap"
                        >
                          <Radio className="h-3.5 w-3.5" />
                          Cattura automatica YouTube
                        </button>
                        <button
                          type="button"
                          onClick={() => void startMicOrLoopbackCapture()}
                          disabled={isBusy}
                          className="inline-flex h-9 items-center gap-1.5 rounded border border-white/[0.12] bg-[#363C47] px-3 text-xs font-medium text-[#E5EBF3] hover:bg-[#434A57] disabled:opacity-50 whitespace-nowrap"
                        >
                          <Mic className="h-3.5 w-3.5" />
                          Ingresso / loopback
                        </button>
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          disabled={isBusy}
                          className="inline-flex h-9 items-center gap-1.5 rounded border border-white/[0.12] bg-[#363C47] px-3 text-xs font-medium text-[#E5EBF3] hover:bg-[#434A57] disabled:opacity-50 whitespace-nowrap"
                        >
                          <Upload className="h-3.5 w-3.5" />
                          Allega file
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={stopAudioCapture}
                        className="inline-flex h-9 items-center gap-2 rounded bg-[#DC2626] px-4 text-xs font-semibold text-white hover:bg-[#B91C1C] whitespace-nowrap"
                      >
                        <Square className="h-3.5 w-3.5 fill-current" />
                        Ferma e separa in {stemCount} stem ({captureSeconds}s)
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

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
            className={`flex flex-col items-center justify-center rounded border-2 border-dashed px-5 py-6 text-center transition-colors ${
              isDraggingFile
                ? 'border-[#E85D2A] bg-[#E85D2A]/12'
                : 'border-[#555E6E] bg-[#23272F] hover:border-[#7B8699]'
            }`}
          >
            <Upload className="h-5 w-5 text-[#E85D2A]" />
            <p className="mt-2 text-xs font-semibold text-[#F1F5F9]">
              Trascina qui un brano audio (MP3, WAV, FLAC, M4A, OGG)
            </p>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => fileInputRef.current?.click()}
              className="mt-3 inline-flex h-9 items-center gap-1.5 rounded bg-[#E85D2A] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] disabled:opacity-50"
            >
              Scegli file dal computer
            </button>
          </div>
        )}

        {activeTab === 'capture' && (
          <div className="flex flex-col gap-3 rounded border border-[#181B21] bg-[#23272F] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-[#F3F6FA]">
                  Cattura Audio Stereo PCM senza perdita
                </div>
                <div className="mt-0.5 text-[11px] text-[#9CA5B4]">
                  Registra l’audio di qualsiasi scheda del browser (YouTube, Spotify Web) o ingresso scheda audio/loopback.
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!isCapturing ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void startTabCapture(false)}
                      disabled={isBusy}
                      className="inline-flex h-9 items-center gap-1.5 rounded bg-[#E85D2A] px-3.5 text-xs font-semibold text-white hover:bg-[#D45121] disabled:opacity-50 whitespace-nowrap"
                    >
                      <Radio className="h-3.5 w-3.5" />
                      Cattura scheda browser
                    </button>
                    <button
                      type="button"
                      onClick={() => void startMicOrLoopbackCapture()}
                      disabled={isBusy}
                      className="inline-flex h-9 items-center gap-1.5 rounded border border-white/[0.12] bg-[#363C47] px-3.5 text-xs font-medium text-[#E5EBF3] hover:bg-[#434A57] disabled:opacity-50 whitespace-nowrap"
                    >
                      <Mic className="h-3.5 w-3.5" />
                      Ingresso audio / Loopback
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={stopAudioCapture}
                    className="inline-flex h-9 items-center gap-2 rounded bg-[#DC2626] px-4 text-xs font-semibold text-white hover:bg-[#B91C1C] whitespace-nowrap"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    Ferma e separa ({captureSeconds}s)
                  </button>
                )}
              </div>
            </div>

            {isCapturing && (
              <div className="flex items-center gap-3 rounded bg-[#1B1F26] px-3 py-2 font-mono text-[11px]">
                <span className="text-[#FCA5A5]">REC</span>
                <span className="tabular-nums text-white">
                  {String(Math.floor(captureSeconds / 60)).padStart(2, '0')}:
                  {String(captureSeconds % 60).padStart(2, '0')}
                </span>
                <div className="flex flex-1 items-center gap-2">
                  <span className="text-[10px] text-[#9CA5B4]">L</span>
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-black/40">
                    <div
                      className="h-full origin-left bg-[#10E068]"
                      style={{ transform: `scaleX(${Math.max(0.03, captureLevelL)})` }}
                    />
                  </div>
                  <span className="text-[10px] text-[#9CA5B4]">R</span>
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-black/40">
                    <div
                      className="h-full origin-left bg-[#10E068]"
                      style={{ transform: `scaleX(${Math.max(0.03, captureLevelR)})` }}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Engine & Stem Settings Hardware Strip */}
        <div className="flex flex-col gap-2.5 rounded border border-[#181B21] bg-[#252A32] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            {/* Stem Count + Trim Mode */}
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-[#C2C9D4] whitespace-nowrap">
                  Stem:
                </span>
                <div
                  role="radiogroup"
                  aria-label="Modalità numero di stem"
                  className="flex items-center gap-0.5 rounded bg-[#1B1F26] p-0.5 border border-black/30"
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
                        className={`rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                          active
                            ? 'bg-[#E85D2A] text-white'
                            : 'text-[#A5AEBC] hover:text-white'
                        }`}
                      >
                        {cfg.shortLabel}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-[#C2C9D4] whitespace-nowrap">
                  Tratto:
                </span>
                <div
                  role="radiogroup"
                  aria-label="Separazione brano intero o ritaglio preliminare"
                  className="flex items-center gap-0.5 rounded bg-[#1B1F26] p-0.5 border border-black/30"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!trimBeforeSeparate}
                    disabled={isBusy}
                    onClick={() => onChangeTrimBeforeSeparate(false)}
                    className={`rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                      !trimBeforeSeparate
                        ? 'bg-[#464E5C] text-white'
                        : 'text-[#A5AEBC] hover:text-white'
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
                    className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                      trimBeforeSeparate
                        ? 'bg-[#E85D2A]/30 text-[#FFD8C7]'
                        : 'text-[#A5AEBC] hover:text-white'
                    }`}
                  >
                    <Scissors className="h-3 w-3" />
                    Taglia prima
                  </button>
                </div>
              </div>
            </div>

            {/* Engine Selector */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-[#C2C9D4] whitespace-nowrap">
                Motore:
              </span>
              <div
                role="radiogroup"
                aria-label="Motore di separazione audio"
                className="flex flex-wrap items-center gap-0.5 rounded bg-[#1B1F26] p-0.5 border border-black/30"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={separationEngine === 'server'}
                  disabled={isBusy}
                  onClick={() => onChangeSeparationEngine('server')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                    separationEngine === 'server'
                      ? 'bg-[#10B981]/30 text-[#A7F3D0]'
                      : 'text-[#A5AEBC] hover:text-white'
                  }`}
                >
                  <Server className="h-3 w-3" />
                  PC Locale
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={separationEngine === 'cascade-fast'}
                  disabled={isBusy}
                  onClick={() => onChangeSeparationEngine('cascade-fast')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                    separationEngine === 'cascade-fast'
                      ? 'bg-[#E85D2A]/30 text-[#FFD8C7]'
                      : 'text-[#A5AEBC] hover:text-white'
                  }`}
                >
                  <Layers className="h-3 w-3" />
                  Cascata Veloce
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={separationEngine === 'cascade'}
                  disabled={isBusy}
                  onClick={() => onChangeSeparationEngine('cascade')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                    separationEngine === 'cascade'
                      ? 'bg-[#10B981]/30 text-[#6EE7B7]'
                      : 'text-[#A5AEBC] hover:text-white'
                  }`}
                >
                  <Sparkles className="h-3 w-3" />
                  Cascata Max
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={separationEngine === 'htdemucs'}
                  disabled={isBusy}
                  onClick={() => onChangeSeparationEngine('htdemucs')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                    separationEngine === 'htdemucs'
                      ? 'bg-[#38BDF8]/25 text-[#BAE6FD]'
                      : 'text-[#A5AEBC] hover:text-white'
                  }`}
                >
                  <Cpu className="h-3 w-3" />
                  HTDemucs
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={separationEngine === 'fast'}
                  disabled={isBusy}
                  onClick={() => onChangeSeparationEngine('fast')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                    separationEngine === 'fast'
                      ? 'bg-[#464E5C] text-white'
                      : 'text-[#A5AEBC] hover:text-white'
                  }`}
                >
                  <Zap className="h-3 w-3" />
                  DSP (~2s)
                </button>
              </div>
            </div>
          </div>

          {/* Stage 1 UVR profile when browser cascade is selected */}
          {(separationEngine === 'cascade-fast' || separationEngine === 'cascade') && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-medium text-[#C2C9D4] whitespace-nowrap">
                  Stadio 1 (Voce):
                </span>
                <div
                  role="radiogroup"
                  aria-label="Profilo Stadio 1 separazione voce"
                  className="flex flex-wrap items-center gap-0.5 rounded bg-[#1B1F26] p-0.5 border border-black/30"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={stage1Profile === 'metal'}
                    disabled={isBusy}
                    onClick={() => onChangeStage1Profile('metal')}
                    className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                      stage1Profile === 'metal'
                        ? 'bg-[#464E5C] text-white'
                        : 'text-[#A5AEBC] hover:text-white'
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
                    className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                      stage1Profile === 'balanced'
                        ? 'bg-[#464E5C] text-white'
                        : 'text-[#A5AEBC] hover:text-white'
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
                    className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                      stage1Profile === 'ensemble'
                        ? 'bg-[#464E5C] text-white'
                        : 'text-[#A5AEBC] hover:text-white'
                    }`}
                  >
                    Ensemble (2× lento)
                  </button>
                </div>
              </div>
              <span className="text-[11px] text-[#96A0B0]">
                1° Voce isolata · 2° {separationEngine === 'cascade-fast' ? 'HTDemucs veloce' : 'BS-RoFormer'}
              </span>
            </div>
          )}

          {/* Local PC AI Engine Controls */}
          {separationEngine === 'server' && (
            <div className="flex flex-col gap-2.5 border-t border-white/[0.06] pt-2.5">
              <div className="flex flex-col gap-2 rounded border border-[#181B21] bg-[#1F232B] px-3 py-2.5 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex flex-wrap items-center gap-2">
                  {!serverHealth?.ok ? (
                    <>
                      <button
                        type="button"
                        disabled={localLaunching || isBusy}
                        onClick={onLaunchLocalServer}
                        className="inline-flex h-8 items-center gap-1.5 rounded bg-[#16A34A] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#15803D] disabled:opacity-60 whitespace-nowrap"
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
                        className="inline-flex h-8 items-center gap-1.5 rounded border border-white/[0.12] bg-[#343A46] px-2.5 text-[11px] font-medium text-[#E5EBF3] hover:bg-[#434A57] disabled:opacity-50 whitespace-nowrap"
                      >
                        {serverChecking ? (
                          <Loader2 className="h-3 w-3 animate-spin text-[#34D399]" />
                        ) : (
                          <RefreshCw className="h-3 w-3 text-[#AEB6C2]" />
                        )}
                        Verifica
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="inline-flex h-7 items-center gap-1.5 rounded border border-[#10B981]/50 bg-[#10B981]/15 px-2.5 text-xs font-semibold text-[#6EE7B7] whitespace-nowrap">
                        {serverHealth.preloading
                          ? 'PC Locale: caricamento modelli...'
                          : 'PC Locale pronto'}
                      </span>
                      {serverHealth.localMode && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={onShutdownLocalServer}
                          title="Spegni subito il motore locale per liberare RAM/GPU"
                          className="inline-flex h-7 items-center gap-1 rounded border border-white/[0.12] bg-[#343A46] px-2.5 text-[11px] font-medium text-[#E5EBF3] hover:bg-[#434A57] disabled:opacity-50 whitespace-nowrap"
                        >
                          <Power className="h-3 w-3" />
                          Spegni
                        </button>
                      )}
                    </>
                  )}

                  <span className="text-[11px] text-[#9CA5B4]">
                    Solo sul tuo PC · avvio su richiesta · spegnimento automatico dopo 20 min
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => downloadStandaloneLocalInstaller(detectedOs)}
                    title="Scarica lo script di installazione (una sola volta, nessun avvio automatico)"
                    className="inline-flex h-7 items-center gap-1.5 rounded border border-white/[0.12] bg-[#343A46] px-2.5 text-[11px] font-medium text-[#E5EBF3] hover:border-[#10B981]/60 hover:bg-[#434A57] whitespace-nowrap"
                  >
                    <Download className="h-3 w-3 text-[#34D399]" />
                    {detectedOs === 'windows'
                      ? 'Installa (.bat)'
                      : detectedOs === 'mac'
                        ? 'Installa (.command)'
                        : 'Installa (.sh)'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowAllOsInstallers((v) => !v);
                      setShowUninstallPanel(false);
                    }}
                    className="h-7 rounded px-2 text-[11px] text-[#A5AEBC] hover:text-white whitespace-nowrap"
                  >
                    {showAllOsInstallers ? 'Chiudi' : 'Altri OS'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowUninstallPanel((v) => !v);
                      setShowAllOsInstallers(false);
                    }}
                    className={`inline-flex h-7 items-center gap-1 rounded px-2 text-[11px] transition-colors whitespace-nowrap ${
                      showUninstallPanel
                        ? 'bg-[#DC2626]/25 text-[#FCA5A5]'
                        : 'text-[#A5AEBC] hover:text-[#FCA5A5]'
                    }`}
                  >
                    <Trash2 className="h-3 w-3" />
                    Disinstalla
                  </button>
                </div>
              </div>

              {showAllOsInstallers && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#181B21] bg-[#1F232B] px-3 py-2 text-[11px] text-[#B6BFCB]">
                  <span>Doppio clic una sola volta per installare (nessun avvio automatico):</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(['windows', 'mac', 'linux'] as const).map((os) => (
                      <button
                        key={os}
                        type="button"
                        onClick={() => downloadStandaloneLocalInstaller(os)}
                        className="inline-flex items-center gap-1 rounded border border-white/[0.12] bg-[#343A46] px-2 py-1 text-[11px] text-[#E5EBF3] hover:bg-[#434A57] whitespace-nowrap"
                      >
                        <Download className="h-3 w-3" />
                        {os === 'windows'
                          ? 'Windows (.bat)'
                          : os === 'mac'
                            ? 'macOS (.command)'
                            : 'Linux (.sh)'}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {showUninstallPanel && (
                <div className="flex flex-col gap-2 rounded border border-[#DC2626]/40 bg-[#DC2626]/12 px-3 py-2 text-[11px] text-[#FECACA]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Rimuove motore locale, protocollo <code className="text-white">stemforge://</code>, Python e tutti i modelli AI dal disco.
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(['windows', 'mac', 'linux'] as const).map((os) => (
                        <button
                          key={os}
                          type="button"
                          onClick={() => {
                            downloadStandaloneLocalUninstaller(os);
                            onClearLocalServerConfig();
                          }}
                          className="inline-flex items-center gap-1 rounded border border-[#DC2626]/50 bg-[#2A1E21] px-2 py-1 text-[11px] font-medium text-[#FCA5A5] hover:bg-[#3A2227] hover:text-white whitespace-nowrap"
                        >
                          <Trash2 className="h-3 w-3" />
                          {os === 'windows'
                            ? 'Windows (.bat)'
                            : os === 'mac'
                              ? 'macOS (.command)'
                              : 'Linux (.sh)'}
                        </button>
                      ))}
                    </div>
                  </div>
                  {anyBrowserModelCached && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#DC2626]/25 pt-2">
                      <span>Presenti anche modelli nella cache OPFS del browser.</span>
                      <button
                        type="button"
                        onClick={() => void handleClearBrowserCache()}
                        className="inline-flex items-center gap-1 rounded border border-white/15 bg-[#343A46] px-2 py-1 text-[11px] text-white hover:bg-[#434A57]"
                      >
                        <Trash2 className="h-3 w-3" />
                        Svuota cache browser
                      </button>
                    </div>
                  )}
                </div>
              )}

              {cacheClearedNotice && (
                <div className="rounded border border-[#10B981]/40 bg-[#10B981]/12 px-3 py-1.5 text-[11px] text-[#A7F3D0]">
                  {cacheClearedNotice}
                </div>
              )}

              {localLaunchHint && (
                <div className="rounded border border-[#F59E0B]/40 bg-[#F59E0B]/12 px-3 py-1.5 text-[11px] text-[#FDE68A]">
                  {localLaunchHint}
                </div>
              )}

              {/* Pipeline PC Locale + Hardware readout */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-[#C2C9D4] whitespace-nowrap">
                    Pipeline PC locale:
                  </span>
                  <div
                    role="radiogroup"
                    aria-label="Pipeline AI sul PC locale"
                    className="flex flex-wrap items-center gap-0.5 rounded bg-[#1B1F26] p-0.5 border border-black/30"
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={serverPipeline === 'cascade'}
                      disabled={isBusy}
                      onClick={() => onChangeServerPipeline('cascade')}
                      className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                        serverPipeline === 'cascade'
                          ? 'bg-[#10B981]/30 text-[#A7F3D0]'
                          : 'text-[#A5AEBC] hover:text-white'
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
                      className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                        serverPipeline === 'cascade-fast'
                          ? 'bg-[#464E5C] text-white'
                          : 'text-[#A5AEBC] hover:text-white'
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
                      className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                        serverPipeline === 'htdemucs'
                          ? 'bg-[#0EA5E9]/30 text-[#BAE6FD]'
                          : 'text-[#A5AEBC] hover:text-white'
                      }`}
                    >
                      1-Pass CPU (2×)
                    </button>
                  </div>
                </div>

                <div className="font-mono text-[11px] tabular-nums">
                  {serverHealth?.ok ? (
                    <span className="text-[#6EE7B7]">
                      {serverHealth.cuda
                        ? 'CUDA'
                        : serverHealth.directml
                          ? 'DIRECTML'
                          : serverHealth.device.toUpperCase()}
                      {serverHealth.gpuName ? ` · ${serverHealth.gpuName}` : ''}
                      {serverHealth.preloading
                        ? ' · caricamento modelli...'
                        : ` · ${serverHealth.loadedModels.length} modelli · ${serverHealth.latencyMs} ms`}
                    </span>
                  ) : serverHealth && !serverHealth.ok ? (
                    <span className="text-[#FCA5A5]">{serverHealth.error}</span>
                  ) : (
                    <span className="text-[#8F98A8]">Elaborazione locale</span>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Browser Cache Info Footer */}
          {separationEngine !== 'server' && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2 text-[11px] text-[#9CA5B4]">
              <span>
                {separationEngine === 'cascade-fast' || separationEngine === 'cascade'
                  ? (() => {
                      const s1Ready =
                        stage1Profile === 'ensemble'
                          ? vocFtCached && metalHq5Cached
                          : stage1Profile === 'metal'
                            ? metalHq5Cached
                            : vocFtCached;
                      const s2Ready =
                        separationEngine === 'cascade-fast' ? htdemucsCached : roformerCached;
                      const backendLbl = hasWebGpu ? 'WebGPU' : 'WASM';
                      const name =
                        separationEngine === 'cascade-fast' ? 'Cascata Veloce' : 'Cascata Max';
                      if (s1Ready && s2Ready) {
                        return `${name} pronto in cache locale (${backendLbl})`;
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
                      return `${name} · ${s1Ready ? 'Stadio 1 in cache' : s1Mb} + ${s2Ready ? 'Stadio 2 in cache' : s2Mb} (${backendLbl})`;
                    })()
                  : separationEngine === 'htdemucs'
                    ? htdemucsCached
                      ? `HTDemucs pronto in cache (${hasWebGpu ? 'WebGPU' : 'WASM'})`
                      : `HTDemucs · ${hasWebGpu ? '272 MB WebGPU' : '136 MB WASM'}`
                    : 'Separazione DSP spettrale (~2s, zero download)'}
              </span>
              {anyBrowserModelCached && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleClearBrowserCache()}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[#B6BFCB] hover:bg-white/[0.08] hover:text-[#FCA5A5] disabled:opacity-50"
                >
                  <Trash2 className="h-3 w-3" />
                  Svuota cache modelli
                </button>
              )}
            </div>
          )}

          {separationEngine !== 'server' && cacheClearedNotice && (
            <div className="rounded border border-[#10B981]/40 bg-[#10B981]/12 px-3 py-1.5 text-[11px] text-[#A7F3D0]">
              {cacheClearedNotice}
            </div>
          )}
        </div>

        {/* Live Progress Inside Dialog (if open while extracting/separating) */}
        {(ytStatusText || separationProgress) && (
          <div className="rounded border border-[#E85D2A]/45 bg-[#1F232B] px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-medium text-[#F8FAFC]">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E85D2A]" />
                <span>{separationProgress ? separationProgress.label : ytStatusText}</span>
              </div>
              {separationProgress && (
                <div className="flex items-center gap-3">
                  <span className="font-mono text-xs font-semibold tabular-nums text-[#FB923C]">
                    {separationProgress.percent}%
                  </span>
                  <button
                    type="button"
                    onClick={onCancelSeparation}
                    className="rounded border border-white/15 bg-[#343A46] px-2 py-0.5 text-[11px] text-[#E2E8F0] hover:bg-[#464E5C]"
                  >
                    Annulla
                  </button>
                </div>
              )}
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-black/40">
              <div
                className="h-full origin-left bg-[#E85D2A] transition-transform duration-150"
                style={{
                  transform: `scaleX(${
                    separationProgress ? separationProgress.percent / 100 : 0.14
                  })`,
                }}
              />
            </div>
          </div>
        )}

        {/* Saved Source Audio Recovery Bar */}
        {savedSourceInfo && !isBusy && (!hasActiveTrack || Boolean(combinedError)) && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded border border-[#10B981]/45 bg-[#1F2D2A] px-3.5 py-2.5 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <FileAudio className="h-4 w-4 shrink-0 text-[#34D399]" />
              <div className="min-w-0">
                <div className="truncate font-semibold text-[#ECFDF5]">
                  Audio salvato pronto: {savedSourceInfo.title}
                </div>
                <div className="font-mono text-[10px] tabular-nums text-[#A7F3D0]">
                  Durata{' '}
                  {String(Math.floor(savedSourceInfo.duration / 60)).padStart(2, '0')}:
                  {String(Math.floor(savedSourceInfo.duration % 60)).padStart(2, '0')} · Riprova, taglia o salva in WAV
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={onRetrySeparation}
                className="inline-flex h-7 items-center gap-1 rounded bg-[#16A34A] px-2.5 text-[11px] font-semibold text-white hover:bg-[#15803D] whitespace-nowrap"
              >
                <RotateCcw className="h-3 w-3" />
                Riprova
              </button>
              <button
                type="button"
                onClick={onOpenTrimSavedSource}
                className="inline-flex h-7 items-center gap-1 rounded border border-[#E85D2A]/60 bg-[#E85D2A]/20 px-2.5 text-[11px] font-semibold text-[#FFD8C7] hover:bg-[#E85D2A]/30 whitespace-nowrap"
              >
                <Scissors className="h-3 w-3" />
                Taglia tratto
              </button>
              <button
                type="button"
                onClick={onDownloadSavedSource}
                className="inline-flex h-7 items-center gap-1 rounded border border-white/15 bg-[#343A46] px-2.5 text-[11px] font-medium text-[#E5EBF3] hover:bg-[#434A57] whitespace-nowrap"
              >
                <Download className="h-3 w-3" />
                Salva WAV
              </button>
              <button
                type="button"
                onClick={onDiscardSavedSource}
                aria-label="Rimuovi backup temporaneo"
                className="p-1 text-[#A7F3D0]/80 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Error Alert */}
        {combinedError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded border border-[#DC2626]/50 bg-[#3B2024] px-3.5 py-2 text-xs text-[#FECACA]"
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
      </div>
    </section>
  );
};
