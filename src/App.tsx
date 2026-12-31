import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  Download,
  FolderOpen,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  PanelBottomClose,
  PanelBottomOpen,
  RotateCcw,
  Scissors,
  Upload,
  X,
} from 'lucide-react';
import {
  ALL_STEM_IDS,
  EQ_PRESETS,
  SEPARATION_MODE_CONFIG,
  SEPARATION_MODE_ORDER,
  createDefaultCompressor,
  createDefaultEq,
  createDefaultExportOptions,
  createInitialClickSettings,
  createInitialMasterFx,
  createInitialStemControls,
  createZeroStemLevels,
  type ClickSettings,
  type CompressorSettings,
  type EQBand,
  type ExportOptions,
  type MasterEffectsState,
  type MixPreset,
  type SeparatedTrack,
  type SeparationEngine,
  type SeparationMode,
  type SeparationProgress,
  type Stage1Profile,
  type StemControlState,
  type StemId,
} from './types/audio';
import { StemAudioEngine } from './audio/audioEngine';
import { analyzeDrumsForClick, generateClickBuffer } from './audio/clickTrack';
import { separateAudioBufferNeural } from './audio/neuralSeparator';
import { triggerStemForgeProtocolStart } from './audio/localLauncher';
import {
  DEFAULT_LOCAL_SERVER_URL,
  LOOPBACK_DENIED_MESSAGE,
  checkRemoteServerHealth,
  getSavedServerConfig,
  queryLoopbackPermissionState,
  saveServerConfig,
  sendServerHeartbeat,
  separateViaRemoteServer,
  shutdownLocalServer,
  watchLoopbackPermission,
  type LoopbackPermissionState,
  type RemotePipeline,
  type RemoteServerHealth,
} from './audio/remoteBackend';
import { extractPeaks, separateAudioBuffer } from './audio/stemSeparator';
import {
  clearSavedSourceBackup,
  getSavedSourceBackupMeta,
  getSavedSourceBackupWavBlob,
  loadSavedSourceBackup,
  saveSourceBackup,
  type SavedSourceMeta,
} from './audio/sourceBackup';
import {
  encodeAudioBufferToWav,
  renderAndDownloadAudio,
  triggerBlobDownload,
} from './audio/wavExporter';
import { decodeWavFast } from './audio/wavDecoder';
import {
  formatShortDuration,
  isFullAudioRange,
  sliceAudioBuffer,
} from './audio/audioSlice';
import { SourceInputPanel } from './components/SourceInputPanel';
import { AudioTrimPanel } from './components/AudioTrimPanel';
import { LocalAccessGuideModal } from './components/LocalAccessGuideModal';
import { TransportBar, formatTimecode } from './components/TransportBar';
import { ArrangementRuler, pickTimeGridInterval } from './components/ArrangementRuler';
import { StemTrackRow } from './components/StemTrackRow';
import { ClickTrackRow } from './components/ClickTrackRow';
import { MixerConsole } from './components/MixerConsole';
import { EffectsRack } from './components/EffectsRack';
import { ExportPanel } from './components/ExportPanel';
import { TranscriptionStudio } from './components/TranscriptionStudio';

const ZERO_LEVELS: Record<StemId, number> = createZeroStemLevels();
const EMPTY_PEAKS = new Float32Array(0);

interface CachedAudioSource {
  buffer: AudioBuffer;
  title: string;
  artist: string;
  sourceType: 'youtube' | 'file' | 'capture';
  sourceUrl?: string;
  thumbnailUrl?: string;
  /** Compact original audio file/blob (e.g. MP3/M4A/FLAC or pre-encoded WAV) for fast server uploads */
  rawBlob?: Blob;
  rawExt?: string;
}

export default function App() {
  const engineRef = useRef<StemAudioEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new StemAudioEngine();
  }
  const engine = engineRef.current;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Active audio buffer currently separated (full track or a trimmed Start->End slice)
  const cachedSourceRef = useRef<CachedAudioSource | null>(null);
  // Always keeps the FULL un-trimmed audio so the user can re-trim any section without re-uploading
  const fullSourceRef = useRef<CachedAudioSource | null>(null);

  const [separationMode, setSeparationMode] = useState<SeparationMode>('4-stems');
  const [separationEngine, setSeparationEngine] = useState<SeparationEngine>(() =>
    getSavedServerConfig().url ? 'server' : 'cascade-fast'
  );
  const [stage1Profile, setStage1Profile] = useState<Stage1Profile>('metal');
  const [trimBeforeSeparate, setTrimBeforeSeparate] = useState(false);
  const [pendingTrimSource, setPendingTrimSource] = useState<{
    source: CachedAudioSource;
    initialRange?: [number, number];
  } | null>(null);
  const [serverPipeline, setServerPipeline] = useState<RemotePipeline>('htdemucs');
  const [serverHealth, setServerHealth] = useState<RemoteServerHealth | null>(null);
  const [serverChecking, setServerChecking] = useState(false);
  const [localLaunching, setLocalLaunching] = useState(false);
  const [localLaunchHint, setLocalLaunchHint] = useState<string | null>(null);
  const [loopbackPerm, setLoopbackPerm] = useState<LoopbackPermissionState>('unknown');
  const [showLocalAccessGuide, setShowLocalAccessGuide] = useState(false);
  const pendingLocalActionRef = useRef<'launch' | 'check' | 'retry-sep' | null>(null);
  const launchPollTimerRef = useRef<number | null>(null);
  const [track, setTrack] = useState<SeparatedTrack | null>(null);
  const [stemControls, setStemControls] = useState<Record<StemId, StemControlState>>(
    () => createInitialStemControls()
  );
  const [masterFx, setMasterFx] = useState<MasterEffectsState>(() =>
    createInitialMasterFx()
  );
  const [selectedFxTarget, setSelectedFxTarget] = useState<'master' | StemId>('master');
  const [activePresetId, setActivePresetId] = useState<string | null>('original');
  const [showSourceDrawer, setShowSourceDrawer] = useState(false);
  const [showBottomDock, setShowBottomDock] = useState(true);
  const [dockTab, setDockTab] = useState<'mixer' | 'eq' | 'comp' | 'fx' | 'score' | 'export'>('mixer');
  const [dockSize, setDockSize] = useState<'compact' | 'normal' | 'tall'>('normal');
  const [scoreFocusMode, setScoreFocusMode] = useState(true);
  const [isDraggingOnTimeline, setIsDraggingOnTimeline] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [stemLevels, setStemLevels] = useState<Record<StemId, number>>(ZERO_LEVELS);
  const [clickLevel, setClickLevel] = useState(0);
  const [masterLevel, setMasterLevel] = useState(0);

  const [clickSettings, setClickSettings] = useState<ClickSettings>(() =>
    createInitialClickSettings()
  );
  const [clickBuffer, setClickBuffer] = useState<AudioBuffer | null>(null);
  const [clickPeaks, setClickPeaks] = useState<Float32Array>(() => new Float32Array(0));
  const [clickGenerated, setClickGenerated] = useState(false);
  const [clickGenerating, setClickGenerating] = useState(false);
  const [trackedBeats, setTrackedBeats] = useState<number[]>([]);
  const [detectedBpm, setDetectedBpm] = useState(120);
  const [detectedOffset, setDetectedOffset] = useState(0);
  const [clickSourceLabel, setClickSourceLabel] = useState('Batteria isolata');
  const [clickHasDrift, setClickHasDrift] = useState(false);
  const toggleClickRef = useRef<() => void>(() => {});

  const [loopEnabled, setLoopEnabled] = useState(false);
  const [loopRange, setLoopRange] = useState<[number, number]>([0, 8]);

  const [separationProgress, setSeparationProgress] =
    useState<SeparationProgress | null>(null);
  const separationBusyRef = useRef(false);
  separationBusyRef.current = Boolean(separationProgress);
  const [savedSourceInfo, setSavedSourceInfo] = useState<SavedSourceMeta | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [exportOptions, setExportOptions] = useState<ExportOptions>(() =>
    createDefaultExportOptions()
  );
  const [exportingTarget, setExportingTarget] = useState<'mix' | 'click' | StemId | null>(null);

  // Restore metadata of the last captured/uploaded audio saved in OPFS (survives reloads/timeouts)
  useEffect(() => {
    void getSavedSourceBackupMeta().then((meta) => {
      if (meta) {
        setSavedSourceInfo((prev) => prev ?? meta);
      }
    });
  }, []);

  // Sync audio graph whenever controls, master FX, or click settings change
  useEffect(() => {
    engine.applyStemControls(stemControls);
  }, [engine, stemControls]);

  useEffect(() => {
    engine.applyMasterFx(masterFx);
  }, [engine, masterFx]);

  useEffect(() => {
    engine.applyClickSettings(clickSettings);
  }, [engine, clickSettings]);

  // Clean up audio engine and any active local-launch polling timer on unmount
  useEffect(() => {
    return () => {
      if (launchPollTimerRef.current !== null) {
        window.clearInterval(launchPollTimerRef.current);
        launchPollTimerRef.current = null;
      }
      abortRef.current?.abort();
      engine.dispose();
    };
  }, [engine]);

  const stopLaunchPolling = useCallback(() => {
    if (launchPollTimerRef.current !== null) {
      window.clearInterval(launchPollTimerRef.current);
      launchPollTimerRef.current = null;
    }
    setLocalLaunching(false);
  }, []);

  const handleCheckServer = useCallback(async (silent = false) => {
    const targetUrl = DEFAULT_LOCAL_SERVER_URL;
    if (!silent) {
      const perm = await queryLoopbackPermissionState();
      setLoopbackPerm(perm);
      if (perm === 'denied') {
        pendingLocalActionRef.current = 'check';
        setShowLocalAccessGuide(true);
        return null;
      }
      setServerChecking(true);
      setLocalLaunchHint(null);
    }
    try {
      const res = await checkRemoteServerHealth(targetUrl, silent ? 1500 : 8000);
      if (!silent || res.ok) {
        setServerHealth(res);
      }
      if (res.ok) {
        saveServerConfig(DEFAULT_LOCAL_SERVER_URL, '');
      }
      if (!silent && !res.ok) {
        const afterPerm = await queryLoopbackPermissionState();
        setLoopbackPerm(afterPerm);
        if (afterPerm === 'denied') {
          pendingLocalActionRef.current = 'check';
          setShowLocalAccessGuide(true);
        }
      }
      return res;
    } finally {
      if (!silent) setServerChecking(false);
    }
  }, []);

  const handleClearLocalServerConfig = useCallback(() => {
    stopLaunchPolling();
    setLocalLaunchHint(null);
    saveServerConfig('', '');
    setServerHealth(null);
  }, [stopLaunchPolling]);

  const executeLaunchLocalServer = useCallback(() => {
    stopLaunchPolling();
    setLocalLaunchHint(null);

    const nextUrl = DEFAULT_LOCAL_SERVER_URL;
    saveServerConfig(nextUrl, '');
    setSeparationEngine('server');
    setLocalLaunching(true);

    // Invoke OS-registered stemforge://start handler (zero PowerShell, zero startup items)
    triggerStemForgeProtocolStart();

    let attempts = 0;
    const maxAttempts = 40; // ~60 seconds window for cold local startup (PyTorch import)
    const pollOnce = async () => {
      attempts += 1;
      const res = await checkRemoteServerHealth(nextUrl, 1400);
      if (res.ok) {
        stopLaunchPolling();
        setServerHealth(res);
        setLocalLaunchHint(null);
        setShowLocalAccessGuide(false);
        return;
      }
      const perm = await queryLoopbackPermissionState();
      setLoopbackPerm(perm);
      if (perm === 'denied') {
        stopLaunchPolling();
        pendingLocalActionRef.current = 'launch';
        setShowLocalAccessGuide(true);
        return;
      }
      if (attempts >= maxAttempts) {
        stopLaunchPolling();
        setServerHealth(res);
        setLocalLaunchHint(
          'Il motore PC locale non ha risposto. Se è la prima volta su questo PC, scarica ed esegui l’installer una sola volta qui sopra.'
        );
      }
    };

    window.setTimeout(() => {
      void pollOnce();
    }, 900);
    launchPollTimerRef.current = window.setInterval(() => {
      void pollOnce();
    }, 1500);
  }, [stopLaunchPolling]);

  const handleLaunchLocalServer = useCallback(() => {
    void (async () => {
      const perm = await queryLoopbackPermissionState();
      setLoopbackPerm(perm);
      if (perm === 'prompt' || perm === 'denied') {
        pendingLocalActionRef.current = 'launch';
        setShowLocalAccessGuide(true);
        return;
      }
      executeLaunchLocalServer();
    })();
  }, [executeLaunchLocalServer]);

  const handleShutdownLocalServer = useCallback(async () => {
    stopLaunchPolling();
    const ok = await shutdownLocalServer(DEFAULT_LOCAL_SERVER_URL, '');
    if (ok) {
      setServerHealth(null);
      setLocalLaunchHint('Motore PC locale spento correttamente (RAM/GPU liberate).');
    }
  }, [stopLaunchPolling]);

  // Silently detect an already-running local PC engine on startup
  // (respects Chrome 142+ Local Network Access permission so users aren't ambushed with a popup on page load)
  useEffect(() => {
    const initial = getSavedServerConfig();
    void (async () => {
      const perm = await queryLoopbackPermissionState();
      setLoopbackPerm(perm);
      if (initial.url) {
        if (perm === 'denied') {
          setServerHealth({
            ok: false,
            device: 'unknown',
            cuda: false,
            directml: false,
            gpuName: null,
            loadedModels: [],
            latencyMs: 0,
            error: LOOPBACK_DENIED_MESSAGE,
          });
          return;
        }
        if (perm === 'prompt') {
          return;
        }
        void handleCheckServer(true);
      } else if (perm === 'granted' || perm === 'unknown') {
        void checkRemoteServerHealth(DEFAULT_LOCAL_SERVER_URL, 1200).then((res) => {
          if (res.ok) {
            saveServerConfig(DEFAULT_LOCAL_SERVER_URL, '');
            setServerHealth(res);
            setSeparationEngine('server');
          }
        });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep on-demand local PC engine awake while this StemForge tab is open (auto-shuts down 20 min after closing)
  useEffect(() => {
    if (!serverHealth?.ok) return;
    const hbTimer = window.setInterval(() => {
      void sendServerHeartbeat(DEFAULT_LOCAL_SERVER_URL).then((alive) => {
        if (!alive && !separationBusyRef.current) {
          setServerHealth(null);
        }
      });
    }, 45_000);

    return () => window.clearInterval(hbTimer);
  }, [serverHealth?.ok]);

  // Default to fast 1-Pass CPU (HTDemucs 2x) on CPU-only PCs; auto-upgrade to BS-RoFormer x2 on CUDA GPU
  const serverPipelineUserTouchedRef = useRef(false);
  useEffect(() => {
    if (!serverHealth?.ok || serverPipelineUserTouchedRef.current) return;
    if (serverHealth.cuda) {
      setServerPipeline('cascade');
    } else if (serverHealth.device === 'cpu') {
      setServerPipeline('htdemucs');
    }
  }, [serverHealth?.ok, serverHealth?.cuda, serverHealth?.device]);

  // While local PC engine is warming up models in background, refresh /health until ready
  useEffect(() => {
    if (!serverHealth?.ok || !serverHealth.preloading) return;
    const warmTimer = window.setInterval(() => {
      void checkRemoteServerHealth(DEFAULT_LOCAL_SERVER_URL, 2000).then((res) => {
        if (res.ok) {
          setServerHealth(res);
        }
      });
    }, 2500);
    return () => window.clearInterval(warmTimer);
  }, [serverHealth?.ok, serverHealth?.preloading]);

  // Real-time playback animation loop (playhead + meters + loop A-B enforcement)
  useEffect(() => {
    if (!isPlaying || !track) {
      setStemLevels(ZERO_LEVELS);
      setClickLevel(0);
      setMasterLevel(0);
      return;
    }

    let rafId = 0;
    let lastUiUpdateTs = 0;
    const tick = (now: number) => {
      const t = engine.getCurrentTime();
      let displayTime = t;
      if (loopEnabled && t >= loopRange[1] - 0.03) {
        engine.seek(loopRange[0]);
        displayTime = loopRange[0];
      } else if (t >= track.duration - 0.03) {
        engine.pause();
        engine.seek(0);
        setIsPlaying(false);
        setCurrentTime(0);
        return;
      }

      // Throttle React tree updates to ~30 fps (and skip when tab is hidden) to cut CPU usage 2-4x
      if (!document.hidden && now - lastUiUpdateTs >= 33) {
        lastUiUpdateTs = now;
        setCurrentTime(displayTime);
        setStemLevels(engine.getStemLevels());
        setClickLevel(engine.getClickLevel());
        setMasterLevel(engine.getMasterLevel());
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, track, engine, loopEnabled, loopRange]);

  const handleTogglePlay = useCallback(() => {
    if (!track) return;
    engine.ensureContext();
    engine.applyStemControls(stemControls);
    engine.applyMasterFx(masterFx);
    engine.applyClickSettings(clickSettings);

    if (engine.getIsPlaying()) {
      engine.pause();
      setIsPlaying(false);
    } else {
      engine.play();
      setIsPlaying(true);
    }
  }, [track, engine, stemControls, masterFx, clickSettings]);

  const handleSeek = useCallback(
    (seconds: number) => {
      if (!track) return;
      const clamped = Math.max(0, Math.min(track.duration, seconds));
      engine.seek(clamped);
      setCurrentTime(clamped);
    },
    [track, engine]
  );

  // Separate an already-decoded AudioBuffer using Cascata Pro (UVR -> BS-RoFormer), BS-RoFormer, HTDemucs, or DSP
  const runSeparation = useCallback(
    async (
      source: CachedAudioSource,
      mode: SeparationMode,
      engineType: SeparationEngine,
      s1Profile: Stage1Profile = stage1Profile
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      engine.pause();
      setIsPlaying(false);
      setErrorMessage(null);

      // Before sending audio to localhost, guide non-technical users cleanly if Chrome hasn't granted loopback access yet
      if (engineType === 'server') {
        const perm = await queryLoopbackPermissionState();
        setLoopbackPerm(perm);
        if (perm === 'prompt' || perm === 'denied') {
          pendingLocalActionRef.current = 'retry-sep';
          setShowLocalAccessGuide(true);
          return;
        }
      }

      // Close the Source dialog immediately so the user sees the full DAW + slim top render bar
      setShowSourceDrawer(false);

      try {
        const ctx = engine.ensureContext();
        const sepOpts = {
          title: source.title,
          artist: source.artist,
          sourceType: source.sourceType,
          sourceUrl: source.sourceUrl,
          thumbnailUrl: source.thumbnailUrl,
          mode,
          stage1Profile: s1Profile,
          onProgress: (p: SeparationProgress) => setSeparationProgress(p),
          signal: controller.signal,
        };

        const separated =
          engineType === 'fast'
            ? await separateAudioBuffer(source.buffer, ctx, sepOpts)
            : engineType === 'server'
              ? await separateViaRemoteServer(source.buffer, ctx, {
                  ...sepOpts,
                  serverUrl: DEFAULT_LOCAL_SERVER_URL,
                  apiKey: '',
                  pipeline: serverPipeline,
                  sourceFile: source.rawBlob,
                  sourceExt: source.rawExt,
                })
              : await separateAudioBufferNeural(source.buffer, ctx, engineType, sepOpts);

        const freshStems = createInitialStemControls();
        const freshMaster = createInitialMasterFx();
        const freshClick = createInitialClickSettings(
          separated.bpm ?? 120,
          separated.beatOffset,
          true
        );
        engine.loadTrack(separated);
        engine.applyStemControls(freshStems);
        engine.applyMasterFx(freshMaster);
        engine.applyClickSettings(freshClick);

        setTrack(separated);
        setStemControls(freshStems);
        setMasterFx(freshMaster);
        setClickSettings(freshClick);
        setClickBuffer(separated.clickBuffer);
        setClickPeaks(separated.clickPeaks ?? new Float32Array(0));
        setClickGenerated(Boolean(separated.clickBuffer));
        setClickGenerating(false);
        setTrackedBeats([]);
        setDetectedBpm(separated.bpm ?? 120);
        setDetectedOffset(separated.beatOffset);
        setClickSourceLabel('Batteria isolata');
        setClickHasDrift(false);
        setSelectedFxTarget((prev) =>
          prev === 'master' || separated.activeStems.includes(prev) ? prev : 'master'
        );
        setActivePresetId('original');
        setCurrentTime(0);
        setLoopEnabled(false);
        setLoopRange([0, Math.min(12, separated.duration * 0.4)]);
        setShowSourceDrawer(false);
      } catch (err) {
        if (!(err instanceof DOMException && err.name === 'AbortError')) {
          const msg =
            err instanceof Error && err.message
              ? err.message
              : 'Errore durante la separazione delle tracce.';
          console.error('[StemForge Debug] Errore separazione:', {
            engine: engineType,
            mode,
            serverUrl: engineType === 'server' ? DEFAULT_LOCAL_SERVER_URL : undefined,
            serverPipeline: engineType === 'server' ? serverPipeline : undefined,
            serverHealth: engineType === 'server' ? serverHealth : undefined,
            sourceTitle: source.title,
            sourceDurationSec: Number(source.buffer.duration.toFixed(2)),
            message: msg,
            error: err,
          });
          setErrorMessage(
            engineType === 'server'
              ? `${msg} Il tuo audio registrato/caricato è ancora al sicuro qui sotto: puoi cliccare "Riprova separazione", "Taglia tratto" oppure salvarlo in WAV senza rifare il play.`
              : engineType !== 'fast'
                ? `${msg} Puoi riprovare, passare a "PC Locale (AI)" oppure scegliere "DSP" per una separazione immediata offline.`
                : msg
          );
        }
      } finally {
        setSeparationProgress(null);
      }
    },
    [engine, stage1Profile, serverPipeline]
  );

  const handleChangeSeparationMode = useCallback(
    (nextMode: SeparationMode) => {
      setSeparationMode(nextMode);
      if (cachedSourceRef.current && track && track.mode !== nextMode) {
        void runSeparation(cachedSourceRef.current, nextMode, separationEngine, stage1Profile);
      }
    },
    [track, separationEngine, stage1Profile, runSeparation]
  );

  const handleChangeSeparationEngine = useCallback(
    (nextEngine: SeparationEngine) => {
      setSeparationEngine(nextEngine);
      if (cachedSourceRef.current && track && track.engineUsed !== nextEngine) {
        void runSeparation(cachedSourceRef.current, separationMode, nextEngine, stage1Profile);
      }
    },
    [track, separationMode, stage1Profile, runSeparation]
  );

  const handleChangeStage1Profile = useCallback(
    (nextProfile: Stage1Profile) => {
      setStage1Profile(nextProfile);
      if (
        cachedSourceRef.current &&
        track &&
        (separationEngine === 'cascade-fast' || separationEngine === 'cascade') &&
        nextProfile !== stage1Profile
      ) {
        void runSeparation(
          cachedSourceRef.current,
          separationMode,
          separationEngine,
          nextProfile
        );
      }
    },
    [track, separationEngine, separationMode, stage1Profile, runSeparation]
  );

  const handleChangeServerPipeline = useCallback(
    (nextPipeline: RemotePipeline) => {
      serverPipelineUserTouchedRef.current = true;
      setServerPipeline(nextPipeline);
      if (
        cachedSourceRef.current &&
        track &&
        separationEngine === 'server' &&
        nextPipeline !== serverPipeline
      ) {
        void runSeparation(cachedSourceRef.current, separationMode, 'server', stage1Profile);
      }
    },
    [track, separationEngine, separationMode, serverPipeline, stage1Profile, runSeparation]
  );

  // Process a raw lossless AudioBuffer directly (e.g. from StereoPcmRecorder)
  const processAudioBuffer = useCallback(
    async (
      decoded: AudioBuffer,
      meta: {
        title: string;
        artist: string;
        sourceType: 'youtube' | 'file' | 'capture';
        sourceUrl?: string;
        thumbnailUrl?: string;
        rawBlob?: Blob;
        rawExt?: string;
      }
    ) => {
      const cached: CachedAudioSource = {
        buffer: decoded,
        title: meta.title,
        artist: meta.artist,
        sourceType: meta.sourceType,
        sourceUrl: meta.sourceUrl,
        thumbnailUrl: meta.thumbnailUrl,
        rawBlob: meta.rawBlob,
        rawExt: meta.rawExt,
      };
      fullSourceRef.current = cached;
      cachedSourceRef.current = cached;
      setSavedSourceInfo({
        title: meta.title,
        artist: meta.artist,
        sourceType: meta.sourceType,
        sourceUrl: meta.sourceUrl,
        thumbnailUrl: meta.thumbnailUrl,
        duration: decoded.duration,
        savedAt: Date.now(),
      });
      // Defer compact OPFS backup briefly so it never competes with initial local upload
      window.setTimeout(() => {
        void saveSourceBackup(
          decoded,
          {
            title: meta.title,
            artist: meta.artist,
            sourceType: meta.sourceType,
            sourceUrl: meta.sourceUrl,
            thumbnailUrl: meta.thumbnailUrl,
          },
          meta.rawBlob,
          meta.rawExt
        );
      }, 2000);

      if (trimBeforeSeparate && decoded.duration > 4) {
        setSeparationProgress(null);
        setShowSourceDrawer(false);
        setPendingTrimSource({ source: cached });
        return;
      }

      setPendingTrimSource(null);
      await runSeparation(cached, separationMode, separationEngine);
    },
    [runSeparation, separationMode, separationEngine, trimBeforeSeparate]
  );

  const ensureFullSourceLoaded = useCallback(async (): Promise<CachedAudioSource | null> => {
    if (fullSourceRef.current) return fullSourceRef.current;
    if (cachedSourceRef.current) return cachedSourceRef.current;
    setSeparationProgress({
      stage: 'decoding',
      label: 'Ripristino audio salvato in memoria locale...',
      percent: 5,
    });
    try {
      const ctx = engine.ensureContext();
      const restored = await loadSavedSourceBackup(ctx);
      if (!restored) {
        setSeparationProgress(null);
        setSavedSourceInfo(null);
        setErrorMessage('Backup audio non trovato. Carica o registra nuovamente il brano.');
        return null;
      }
      const cached: CachedAudioSource = {
        buffer: restored.buffer,
        title: restored.meta.title,
        artist: restored.meta.artist,
        sourceType: restored.meta.sourceType,
        sourceUrl: restored.meta.sourceUrl,
        thumbnailUrl: restored.meta.thumbnailUrl,
        rawBlob: restored.rawBlob,
        rawExt: restored.rawExt,
      };
      fullSourceRef.current = cached;
      cachedSourceRef.current = cached;
      return cached;
    } catch {
      setSeparationProgress(null);
      setErrorMessage('Impossibile ripristinare il backup audio salvato.');
      return null;
    }
  }, [engine]);

  const handleOpenTrimPanel = useCallback(async () => {
    setErrorMessage(null);
    setShowSourceDrawer(false);
    engine.pause();
    setIsPlaying(false);
    const source = await ensureFullSourceLoaded();
    setSeparationProgress(null);
    if (!source) return;
    setPendingTrimSource({ source });
  }, [engine, ensureFullSourceLoaded]);

  const handleSeparateTrimmedRange = useCallback(
    async (startSec: number, endSec: number) => {
      const pending = pendingTrimSource;
      if (!pending) return;
      const { source } = pending;
      setPendingTrimSource(null);

      if (isFullAudioRange(startSec, endSec, source.buffer.duration)) {
        cachedSourceRef.current = source;
        await runSeparation(source, separationMode, separationEngine, stage1Profile);
        return;
      }

      const ctx = engine.ensureContext();
      const slicedBuffer = sliceAudioBuffer(source.buffer, startSec, endSec, ctx);
      const rangeTag = `${formatShortDuration(startSec)}–${formatShortDuration(endSec)}`;
      const trimmedSource: CachedAudioSource = {
        buffer: slicedBuffer,
        title: `${source.title} (${rangeTag})`,
        artist: source.artist,
        sourceType: source.sourceType,
        sourceUrl: source.sourceUrl,
        thumbnailUrl: source.thumbnailUrl,
        // Clear rawBlob so remoteBackend compresses ONLY this short slice to tiny Ogg Opus
        rawBlob: undefined,
        rawExt: undefined,
      };
      cachedSourceRef.current = trimmedSource;
      await runSeparation(trimmedSource, separationMode, separationEngine, stage1Profile);
    },
    [pendingTrimSource, engine, runSeparation, separationMode, separationEngine, stage1Profile]
  );

  const handleSeparateFullPending = useCallback(async () => {
    const pending = pendingTrimSource;
    if (!pending) return;
    const { source } = pending;
    setPendingTrimSource(null);
    cachedSourceRef.current = source;
    await runSeparation(source, separationMode, separationEngine, stage1Profile);
  }, [pendingTrimSource, runSeparation, separationMode, separationEngine, stage1Profile]);

  const handleRetrySeparation = useCallback(async () => {
    setErrorMessage(null);
    if (cachedSourceRef.current) {
      await runSeparation(
        cachedSourceRef.current,
        separationMode,
        separationEngine,
        stage1Profile
      );
      return;
    }
    const restored = await ensureFullSourceLoaded();
    if (!restored) return;
    await runSeparation(restored, separationMode, separationEngine, stage1Profile);
  }, [ensureFullSourceLoaded, runSeparation, separationMode, separationEngine, stage1Profile]);

  const handleDownloadSavedSourceWav = useCallback(async () => {
    const target = fullSourceRef.current ?? cachedSourceRef.current;
    if (target) {
      const blob = encodeAudioBufferToWav(target.buffer);
      const safeName =
        target.title.replace(/[^\w\s-]/g, '').trim() || 'audio-registrato';
      triggerBlobDownload(blob, `${safeName}.wav`);
      return;
    }
    const backup = await getSavedSourceBackupWavBlob(engine.ensureContext());
    if (backup) {
      const safeName = backup.title.replace(/[^\w\s-]/g, '').trim() || 'audio-registrato';
      triggerBlobDownload(backup.blob, `${safeName}.wav`);
    }
  }, [engine]);

  const handleDiscardSavedSource = useCallback(() => {
    fullSourceRef.current = null;
    cachedSourceRef.current = null;
    setPendingTrimSource(null);
    setSavedSourceInfo(null);
    void clearSavedSourceBackup();
  }, []);

  // Auto-detect when the user toggles Chrome's "Accesso alla rete locale" switch -> auto-close modal & resume!
  useEffect(() => {
    let cleanup = () => {};
    void watchLoopbackPermission((nextState) => {
      setLoopbackPerm(nextState);
      if (nextState === 'granted') {
        setShowLocalAccessGuide(false);
        const pending = pendingLocalActionRef.current;
        pendingLocalActionRef.current = null;
        if (pending === 'launch') {
          executeLaunchLocalServer();
        } else if (pending === 'retry-sep') {
          void handleCheckServer(true);
          void handleRetrySeparation();
        } else {
          void handleCheckServer(false);
        }
      }
    }).then((fn) => {
      cleanup = fn;
    });
    return () => cleanup();
  }, [executeLaunchLocalServer, handleCheckServer, handleRetrySeparation]);

  const handleModalRequestAndConnect = useCallback(async () => {
    setServerChecking(true);
    try {
      // Triggering /health directly inside the click gesture opens Chrome's native "Consenti / Blocca" prompt
      const res = await checkRemoteServerHealth(DEFAULT_LOCAL_SERVER_URL, 4000);
      const perm = await queryLoopbackPermissionState();
      setLoopbackPerm(perm);

      if (perm === 'denied') {
        // Still blocked in Chrome settings: keep the visual 2-click guide open
        setServerHealth(res);
        return;
      }

      setShowLocalAccessGuide(false);
      const pending = pendingLocalActionRef.current;
      pendingLocalActionRef.current = null;

      if (res.ok) {
        saveServerConfig(DEFAULT_LOCAL_SERVER_URL, '');
        setServerHealth(res);
        if (pending === 'retry-sep') {
          void handleRetrySeparation();
        }
      } else if (pending === 'launch') {
        executeLaunchLocalServer();
      } else {
        setServerHealth(res);
      }
    } finally {
      setServerChecking(false);
    }
  }, [executeLaunchLocalServer, handleRetrySeparation]);

  const handleModalSwitchToBrowserEngine = useCallback(() => {
    setShowLocalAccessGuide(false);
    const pending = pendingLocalActionRef.current;
    pendingLocalActionRef.current = null;
    setSeparationEngine('cascade-fast');
    setErrorMessage(null);
    if (pending === 'retry-sep' && cachedSourceRef.current) {
      void runSeparation(
        cachedSourceRef.current,
        separationMode,
        'cascade-fast',
        stage1Profile
      );
    }
  }, [runSeparation, separationMode, stage1Profile]);

  // Decode & separate any uploaded file or downloaded audio ArrayBuffer
  const processArrayBuffer = useCallback(
    async (
      rawBytes: ArrayBuffer,
      meta: {
        title: string;
        artist: string;
        sourceType: 'youtube' | 'file' | 'capture';
        sourceUrl?: string;
        thumbnailUrl?: string;
        rawBlob?: Blob;
        rawExt?: string;
        rawMimeType?: string;
      }
    ) => {
      abortRef.current?.abort();
      engine.pause();
      setIsPlaying(false);
      setErrorMessage(null);
      setShowSourceDrawer(false);
      setSeparationProgress({
        stage: 'decoding',
        label: 'Decodifica flusso audio con Web Audio API...',
        percent: 4,
      });

      try {
        const ctx = engine.ensureContext();
        // Preserve compact original blob before decodeAudioData can detach rawBytes
        const preservedBlob =
          meta.rawBlob ??
          (meta.rawExt
            ? new Blob([rawBytes], { type: meta.rawMimeType || 'application/octet-stream' })
            : undefined);

        // Fast pure-JS WAV path if header is RIFF....WAVE (avoids 50s Chrome IPC decodeAudioData freeze)
        const u8 = new Uint8Array(rawBytes, 0, Math.min(12, rawBytes.byteLength));
        const isWavHeader =
          u8.length >= 12 &&
          u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 &&
          u8[8] === 0x57 && u8[9] === 0x41 && u8[10] === 0x56 && u8[11] === 0x45;

        const decoded = isWavHeader
          ? await decodeWavFast(ctx, rawBytes)
          : await ctx.decodeAudioData(rawBytes.slice(0));

        await processAudioBuffer(decoded, {
          ...meta,
          rawBlob: preservedBlob,
          rawExt: meta.rawExt ?? (isWavHeader ? '.wav' : undefined),
        });
      } catch (err) {
        if (!(err instanceof DOMException && err.name === 'AbortError')) {
          setErrorMessage(
            'Impossibile decodificare il file audio. Verifica che sia un formato valido (MP3, WAV, OGG, M4A, FLAC).'
          );
        }
        setSeparationProgress(null);
      }
    },
    [engine, processAudioBuffer]
  );

  const handleProcessAudioFile = useCallback(
    async (
      file: File,
      meta?: {
        title?: string;
        artist?: string;
        sourceUrl?: string;
        thumbnailUrl?: string;
        sourceType?: 'youtube' | 'file' | 'capture';
      }
    ) => {
      try {
        const bytes = await file.arrayBuffer();
        const cleanTitle =
          meta?.title || file.name.replace(/\.[^/.]+$/, '') || 'Traccia Audio';
        const extMatch = file.name.match(/\.[^/.]+$/);
        const fileExt = extMatch ? extMatch[0].toLowerCase() : undefined;
        await processArrayBuffer(bytes, {
          title: cleanTitle,
          artist: meta?.artist || 'File Audio Locale',
          sourceType: meta?.sourceType || 'file',
          sourceUrl: meta?.sourceUrl,
          thumbnailUrl: meta?.thumbnailUrl,
          rawBlob: file,
          rawExt: fileExt,
        });
      } catch {
        setErrorMessage('Errore nella lettura del file selezionato.');
      }
    },
    [processArrayBuffer]
  );

  const activeStems: StemId[] =
    track?.activeStems ?? SEPARATION_MODE_CONFIG[separationMode].stems;

  // Keyboard shortcuts (Esc = Close modal, Space = Play/Pause, 1-8 Mute, Shift+1-8 Solo, Left/Right = Seek)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingTrimSource && !separationProgress) {
          e.preventDefault();
          setPendingTrimSource(null);
          return;
        }
        if (showSourceDrawer) {
          e.preventDefault();
          setShowSourceDrawer(false);
          return;
        }
      }

      if (e.defaultPrevented) {
        return;
      }

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key.toLowerCase() === 'c' && track) {
        e.preventDefault();
        toggleClickRef.current();
      } else if (e.code === 'ArrowRight' && track) {
        e.preventDefault();
        handleSeek(currentTime + 5);
      } else if (e.code === 'ArrowLeft' && track) {
        e.preventDefault();
        handleSeek(currentTime - 5);
      } else if (/^[0-9]$/.test(e.key)) {
        const idx = e.key === '0' ? 9 : Number(e.key) - 1;
        const stemId = activeStems[idx];
        if (!stemId) return;
        setActivePresetId(null);
        if (e.shiftKey) {
          setStemControls((prev) => ({
            ...prev,
            [stemId]: { ...prev[stemId], solo: !prev[stemId].solo },
          }));
        } else {
          setStemControls((prev) => ({
            ...prev,
            [stemId]: { ...prev[stemId], muted: !prev[stemId].muted },
          }));
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleTogglePlay,
    handleSeek,
    currentTime,
    track,
    activeStems,
    showSourceDrawer,
    pendingTrimSource,
    separationProgress,
  ]);

  // Stem & FX state handlers
  const handleVolumeChange = (id: StemId, volume: number) => {
    setActivePresetId(null);
    setStemControls((prev) => ({
      ...prev,
      [id]: { ...prev[id], volume, muted: volume <= 0.001 ? prev[id].muted : false },
    }));
  };

  const handleToggleMute = (id: StemId) => {
    setActivePresetId(null);
    setStemControls((prev) => ({
      ...prev,
      [id]: { ...prev[id], muted: !prev[id].muted },
    }));
  };

  const handleToggleSolo = (id: StemId) => {
    setActivePresetId(null);
    setStemControls((prev) => ({
      ...prev,
      [id]: { ...prev[id], solo: !prev[id].solo },
    }));
  };

  const handleUpdateEqBand = (
    target: 'master' | StemId,
    bandId: number,
    patch: Partial<EQBand>
  ) => {
    setActivePresetId(null);
    if (target === 'master') {
      setMasterFx((prev) => ({
        ...prev,
        eq: {
          ...prev.eq,
          bands: prev.eq.bands.map((b) => (b.id === bandId ? { ...b, ...patch } : b)),
        },
      }));
    } else {
      setStemControls((prev) => ({
        ...prev,
        [target]: {
          ...prev[target],
          eq: {
            ...prev[target].eq,
            bands: prev[target].eq.bands.map((b) =>
              b.id === bandId ? { ...b, ...patch } : b
            ),
          },
        },
      }));
    }
  };

  const handleToggleGlobalEq = (target: 'master' | StemId, enabled: boolean) => {
    setActivePresetId(null);
    if (target === 'master') {
      setMasterFx((prev) => ({ ...prev, eq: { ...prev.eq, enabled } }));
    } else {
      setStemControls((prev) => ({
        ...prev,
        [target]: { ...prev[target], eq: { ...prev[target].eq, enabled } },
      }));
    }
  };

  const handleApplyEqPreset = (target: 'master' | StemId, bands: EQBand[]) => {
    setActivePresetId(null);
    const cloned = bands.map((b) => ({ ...b }));
    if (target === 'master') {
      setMasterFx((prev) => ({ ...prev, eq: { enabled: true, bands: cloned } }));
    } else {
      setStemControls((prev) => ({
        ...prev,
        [target]: { ...prev[target], eq: { enabled: true, bands: cloned } },
      }));
    }
  };

  const handleUpdateStemPan = (id: StemId, pan: number) => {
    setStemControls((prev) => ({
      ...prev,
      [id]: { ...prev[id], pan },
    }));
  };

  const handleUpdateStemReverbSend = (id: StemId, reverbSend: number) => {
    setActivePresetId(null);
    setStemControls((prev) => ({
      ...prev,
      [id]: { ...prev[id], reverbSend, fxEnabled: true },
    }));
  };

  const handleToggleStemEq = (id: StemId) => {
    setActivePresetId(null);
    setStemControls((prev) => ({
      ...prev,
      [id]: {
        ...prev[id],
        eq: { ...prev[id].eq, enabled: !prev[id].eq.enabled },
      },
    }));
  };

  const handleToggleStemComp = (id: StemId) => {
    setActivePresetId(null);
    setStemControls((prev) => ({
      ...prev,
      [id]: {
        ...prev[id],
        compressor: {
          ...prev[id].compressor,
          enabled: !prev[id].compressor.enabled,
        },
      },
    }));
  };

  const handleToggleStemFx = (id: StemId) => {
    setActivePresetId(null);
    setStemControls((prev) => ({
      ...prev,
      [id]: { ...prev[id], fxEnabled: !prev[id].fxEnabled },
    }));
  };

  const handleUpdateCompressor = (
    target: 'master' | StemId,
    patch: Partial<CompressorSettings>
  ) => {
    setActivePresetId(null);
    if (target === 'master') {
      setMasterFx((prev) => ({
        ...prev,
        compressor: { ...prev.compressor, ...patch },
      }));
    } else {
      setStemControls((prev) => ({
        ...prev,
        [target]: {
          ...prev[target],
          compressor: { ...prev[target].compressor, ...patch },
        },
      }));
    }
  };

  const handleResetCurrentCompressor = () => {
    const fresh = createDefaultCompressor();
    if (selectedFxTarget === 'master') {
      setMasterFx((prev) => ({ ...prev, compressor: fresh }));
    } else {
      setStemControls((prev) => ({
        ...prev,
        [selectedFxTarget]: { ...prev[selectedFxTarget], compressor: fresh },
      }));
    }
  };

  const handleUpdateReverb = (patch: Partial<MasterEffectsState['reverb']>) => {
    setActivePresetId(null);
    setMasterFx((prev) => ({
      ...prev,
      reverb: { ...prev.reverb, ...patch },
    }));
  };

  const handleResetCurrentEq = () => {
    const fresh = createDefaultEq();
    if (selectedFxTarget === 'master') {
      setMasterFx((prev) => ({ ...prev, eq: fresh }));
    } else {
      setStemControls((prev) => ({
        ...prev,
        [selectedFxTarget]: { ...prev[selectedFxTarget], eq: fresh },
      }));
    }
  };

  const handleApplyPreset = (preset: MixPreset) => {
    setActivePresetId(preset.id);
    setStemControls((prev) => {
      const next = { ...prev };
      for (const id of ALL_STEM_IDS) {
        const vol = preset.stemVolumes[id];
        next[id] = {
          ...prev[id],
          volume: vol > 0 ? vol : 1,
          muted: vol === 0,
          solo: false,
          reverbSend: preset.stemReverb[id],
          fxEnabled: true,
        };
      }
      return next;
    });

    const eqPreset =
      EQ_PRESETS.find((p) => p.id === preset.masterEqPresetId) ?? EQ_PRESETS[0];

    setMasterFx((prev) => ({
      ...prev,
      eq: {
        enabled: true,
        bands: eqPreset.bands.map((b) => ({ ...b })),
      },
      reverb: { ...prev.reverb, ...preset.reverb },
    }));
  };

  const generateClickFromDrums = useCallback(
    async (
      autoEnable = true
    ): Promise<{ buffer: AudioBuffer; settings: ClickSettings } | null> => {
      if (!track || clickGenerating) return null;
      setClickGenerating(true);

      // Yield 1 frame so the UI renders the spinner smoothly before DSP analysis (~100-200ms)
      await new Promise<void>((resolve) => window.setTimeout(resolve, 16));

      try {
        const fallbackStem =
          track.stems.bass ??
          track.stems.other ??
          Object.values(track.stems).find((b): b is AudioBuffer => Boolean(b));

        const analysis = analyzeDrumsForClick({
          drums: track.stems.drums,
          kick: track.stems.kick,
          snare: track.stems.snare,
          fallback: fallbackStem,
        });

        const hasBeats = analysis.beatTimes.length >= 4;
        const nextSettings: ClickSettings = {
          ...clickSettings,
          enabled: autoEnable ? true : clickSettings.enabled,
          bpm: analysis.bpm,
          followDrums: hasBeats,
          beatOffsetSec: analysis.beatOffset,
          offsetMs: 0,
        };

        const ctx = engine.ensureContext();
        const newBuf = generateClickBuffer(
          ctx,
          track.duration,
          track.sampleRate,
          nextSettings,
          analysis.beatTimes
        );
        const newPeaks = extractPeaks(newBuf);

        engine.updateClickBuffer(newBuf);
        engine.applyClickSettings(nextSettings);

        setTrackedBeats(analysis.beatTimes);
        setDetectedBpm(analysis.bpm);
        setDetectedOffset(analysis.beatOffset);
        setClickSourceLabel(analysis.sourceLabel);
        setClickHasDrift(analysis.hasTempoDrift);
        setClickSettings(nextSettings);
        setClickBuffer(newBuf);
        setClickPeaks(newPeaks);
        setClickGenerated(true);

        return { buffer: newBuf, settings: nextSettings };
      } catch (err) {
        console.error('[StemForge] Errore analisi metronomo da batteria:', err);
        setErrorMessage('Impossibile generare il metronomo dalla traccia batteria.');
        return null;
      } finally {
        setClickGenerating(false);
      }
    },
    [track, clickGenerating, clickSettings, engine]
  );

  const handleToggleClick = useCallback(() => {
    if (!track || clickGenerating) return;
    if (!clickGenerated) {
      void generateClickFromDrums(true);
      return;
    }
    setClickSettings((prev) => ({ ...prev, enabled: !prev.enabled }));
  }, [track, clickGenerating, clickGenerated, generateClickFromDrums]);
  toggleClickRef.current = handleToggleClick;

  const handleUpdateClick = useCallback(
    (patch: Partial<ClickSettings>) => {
      const next = { ...clickSettings, ...patch };
      setClickSettings(next);

      const needsRebuild =
        patch.bpm !== undefined ||
        patch.followDrums !== undefined ||
        patch.timeSignature !== undefined ||
        patch.subdivision !== undefined ||
        patch.sound !== undefined ||
        patch.accentDownbeat !== undefined ||
        patch.beatOffsetSec !== undefined ||
        patch.offsetMs !== undefined;

      if (needsRebuild && track && clickGenerated) {
        const ctx = engine.ensureContext();
        const newBuf = generateClickBuffer(
          ctx,
          track.duration,
          track.sampleRate,
          next,
          trackedBeats
        );
        const newPeaks = extractPeaks(newBuf);
        setClickBuffer(newBuf);
        setClickPeaks(newPeaks);
        engine.updateClickBuffer(newBuf);
      }
    },
    [clickSettings, track, clickGenerated, trackedBeats, engine]
  );

  const handleAlignDownbeatHere = useCallback(() => {
    if (!track) return;
    const pos = engine.getCurrentTime();
    handleUpdateClick({ beatOffsetSec: pos, offsetMs: 0, enabled: true });
  }, [track, engine, handleUpdateClick]);

  const handleExport = async (target: 'mix' | 'click' | StemId) => {
    if (!track || exportingTarget) return;
    setExportingTarget(target);
    try {
      let activeClickBuf = clickBuffer;
      let activeClickSettings = clickSettings;

      // Auto-generate Click from clean drums on demand if user clicks standalone Click export directly
      if (target === 'click' && !activeClickBuf) {
        const generated = await generateClickFromDrums(false);
        if (!generated) return;
        activeClickBuf = generated.buffer;
        activeClickSettings = generated.settings;
      }

      await renderAndDownloadAudio({
        track,
        stemControls,
        masterFx,
        clickSettings: activeClickSettings,
        clickBuffer: activeClickBuf,
        mode: target,
        exportOptions,
      });
    } catch {
      setErrorMessage(
        `Errore durante il rendering ${exportOptions.format.toUpperCase()}. Riprova.`
      );
    } finally {
      setExportingTarget(null);
    }
  };

  const anySolo = activeStems.some((id) => stemControls[id].solo);
  const hasTrack = Boolean(track);
  const activeEngine: SeparationEngine = track?.engineUsed ?? separationEngine;
  const activeMode: SeparationMode = track?.mode ?? separationMode;
  const currentDuration = track?.duration ?? 0;
  const gridIntervalSec = track ? pickTimeGridInterval(track.duration) : 0;

  const isScoreMaximized = showBottomDock && dockTab === 'score' && scoreFocusMode;

  const dockHeightClass =
    dockTab === 'mixer'
      ? dockSize === 'compact'
        ? 'lg:h-[262px]'
        : dockSize === 'tall'
          ? 'lg:h-[385px]'
          : 'lg:h-[316px]'
      : dockSize === 'compact'
        ? 'lg:h-[300px]'
        : dockSize === 'tall'
          ? 'lg:h-[470px]'
          : 'lg:h-[380px]';

  const selectedChannelLabel =
    selectedFxTarget === 'master'
      ? 'Master'
      : stemControls[selectedFxTarget]?.label ?? 'Master';

  const handleTimelineDragOver = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    if (!isDraggingOnTimeline) setIsDraggingOnTimeline(true);
  };

  const handleTimelineDragLeave = (e: React.DragEvent<HTMLElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setIsDraggingOnTimeline(false);
  };

  const handleTimelineDrop = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    setIsDraggingOnTimeline(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleProcessAudioFile(file);
    }
  };

  return (
    <div className="min-h-screen lg:h-screen lg:overflow-hidden w-full bg-[#23272E] text-[#F1F3F5] flex flex-col">
      {/* Keep hidden file input mounted whenever Source modal is closed */}
      {(!showSourceDrawer || Boolean(pendingTrimSource)) && (
        <input
          ref={fileInputRef}
          type="file"
          accept="audio/*,video/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              void handleProcessAudioFile(file);
            }
            e.target.value = '';
          }}
        />
      )}

      {/* Strictly 3-Zone Top Navigation Bar (Edge-to-Edge Studio Graphite) */}
      <header className="sticky top-0 z-30 shrink-0 border-b border-[#171A20] bg-[#22262D]">
        <div className="flex w-full items-center justify-between gap-8 px-4 py-2 lg:px-5">
          <a
            href="#studio"
            onClick={(e) => {
              e.preventDefault();
              setShowSourceDrawer(false);
            }}
            className="font-display text-base font-bold tracking-tight text-[#F3F6FA] whitespace-nowrap shrink-0"
          >
            StemForge
          </a>

          <nav
            aria-label="Navigazione principale"
            className="hidden items-center gap-7 text-xs font-medium text-[#B8C0CC] md:flex"
          >
            <button
              type="button"
              onClick={() => setShowSourceDrawer((v) => !v)}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                showSourceDrawer ? 'text-white font-semibold' : 'hover:text-white'
              }`}
            >
              Sorgente
            </button>
            <button
              type="button"
              onClick={() => {
                setShowSourceDrawer(false);
                setShowBottomDock(true);
                setDockTab('mixer');
              }}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                showBottomDock && dockTab === 'mixer'
                  ? 'text-white font-semibold'
                  : 'hover:text-white'
              }`}
            >
              Console Mixer
            </button>
            <button
              type="button"
              onClick={() => {
                setShowBottomDock(true);
                setDockTab(
                  dockTab === 'eq' || dockTab === 'comp' || dockTab === 'fx' ? dockTab : 'eq'
                );
              }}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                showBottomDock && (dockTab === 'eq' || dockTab === 'comp' || dockTab === 'fx')
                  ? 'text-white font-semibold'
                  : 'hover:text-white'
              }`}
            >
              FX &amp; EQ
            </button>
            <button
              type="button"
              onClick={() => {
                setShowSourceDrawer(false);
                setShowBottomDock(true);
                setDockTab('score');
                setScoreFocusMode(true);
              }}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                showBottomDock && dockTab === 'score'
                  ? 'text-white font-semibold'
                  : 'hover:text-white'
              }`}
            >
              Trascrizione
            </button>
            <button
              type="button"
              onClick={() => {
                setShowBottomDock(true);
                setDockTab('export');
              }}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                showBottomDock && dockTab === 'export'
                  ? 'text-white font-semibold'
                  : 'hover:text-white'
              }`}
            >
              Esporta
            </button>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded-md bg-[#E85D2A] px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E85D2A]"
            >
              Carica file
            </button>
          </div>
        </div>
      </header>

      {/* Always-Active Edge-to-Edge Desktop DAW Workspace (100vw x 100vh) */}
      <main id="studio" className="flex flex-1 min-h-0 w-full flex-col lg:overflow-hidden">
        {/* Docked Session Strip: Track Info + Quick Source / Trim / Engine / Stem / Dock Controls */}
        <div className="shrink-0 flex flex-col gap-2 border-b border-[#1A1D23] bg-[#2C313A] px-3.5 py-1.5 lg:flex-row lg:items-center lg:justify-between lg:px-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="min-w-0">
              {track ? (
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                  <h1 className="truncate text-sm font-semibold text-[#F8FAFC]">
                    {track.title}
                  </h1>
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[#AEB6C2]">
                    <span>{track.artist}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-[#D7DDE6]">
                      {formatTimecode(track.duration)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {(track.sampleRate / 1000).toFixed(1)} kHz
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-[#E5E9F0]">
                      {track.activeStems.length} Stem
                    </span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={`font-mono ${
                        track.engineUsed === 'server'
                          ? 'text-[#6EE7B7]'
                          : track.engineUsed === 'cascade-fast'
                            ? 'text-[#FDBA74]'
                            : track.engineUsed === 'cascade'
                              ? 'text-[#6EE7B7]'
                              : track.engineUsed === 'htdemucs'
                                ? 'text-[#7DD3FC]'
                                : 'text-[#CBD5E1]'
                      }`}
                    >
                      {track.engineUsed === 'server'
                        ? `PC Locale (${serverHealth?.gpuName || (serverHealth?.directml ? 'DirectML' : serverHealth?.device?.toUpperCase() || 'AI')})`
                        : track.engineUsed === 'cascade-fast'
                          ? `Cascata Veloce (${track.engineBackend === 'webgpu' ? 'WebGPU' : 'WASM'})`
                          : track.engineUsed === 'cascade'
                            ? `Cascata Max (${track.engineBackend === 'webgpu' ? 'WebGPU' : 'WASM'})`
                            : track.engineUsed === 'htdemucs'
                              ? `HTDemucs (${track.engineBackend === 'webgpu' ? 'WebGPU' : 'WASM'})`
                              : 'DSP Veloce'}
                    </span>
                    {clickGenerated && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-[#FCD34D]">
                          {clickSettings.bpm} BPM
                        </span>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                  <h1 className="truncate text-sm font-semibold text-[#F8FAFC]">
                    Nuova Sessione
                  </h1>
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[#AEB6C2]">
                    <span>Pronto</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-[#E5E9F0]">
                      {activeStems.length} Tracce pronte
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-[#CBD5E1]">
                      {activeEngine === 'server'
                        ? 'Motore PC Locale (AI)'
                        : activeEngine === 'cascade-fast'
                          ? 'Cascata Veloce'
                          : activeEngine === 'cascade'
                            ? 'Cascata Max'
                            : activeEngine === 'htdemucs'
                              ? 'HTDemucs'
                              : 'DSP Veloce'}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowSourceDrawer((v) => !v)}
              className={`inline-flex h-7 items-center gap-1.5 rounded border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                showSourceDrawer
                  ? 'border-[#E85D2A] bg-[#E85D2A] text-white'
                  : !hasTrack
                    ? 'border-[#E85D2A]/80 bg-[#E85D2A]/20 text-[#FFD8C7] hover:bg-[#E85D2A]/35 hover:text-white'
                    : 'border-white/[0.15] bg-[#3A404B] text-[#E8EDF4] hover:bg-[#464D5A] hover:text-white'
              }`}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              {showSourceDrawer
                ? 'Chiudi sorgente'
                : hasTrack
                  ? 'Nuovo brano'
                  : 'Sorgente / YouTube / PC Locale'}
            </button>

            {(fullSourceRef.current || savedSourceInfo) && (
              <button
                type="button"
                disabled={Boolean(separationProgress)}
                onClick={() => void handleOpenTrimPanel()}
                title="Seleziona un altro tratto Inizio–Fine dal brano originale e separalo in pochi secondi"
                className="inline-flex h-7 items-center gap-1 rounded border border-[#E85D2A]/50 bg-[#E85D2A]/15 px-2.5 text-[11px] font-medium text-[#FFD8C7] transition-colors hover:bg-[#E85D2A]/25 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Scissors className="h-3 w-3" />
                Taglia tratto
              </button>
            )}

            <div
              role="radiogroup"
              aria-label="Motore di separazione"
              className="flex flex-wrap items-center gap-0.5 rounded bg-[#1E2229] p-0.5 border border-black/30"
            >
              <button
                type="button"
                role="radio"
                aria-checked={activeEngine === 'server'}
                disabled={Boolean(separationProgress)}
                onClick={() => handleChangeSeparationEngine('server')}
                className={`rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                  activeEngine === 'server'
                    ? 'bg-[#10B981]/30 text-[#A7F3D0]'
                    : 'text-[#A0A8B6] hover:text-white'
                }`}
              >
                PC Locale
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={activeEngine === 'cascade-fast'}
                disabled={Boolean(separationProgress)}
                onClick={() => handleChangeSeparationEngine('cascade-fast')}
                className={`rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                  activeEngine === 'cascade-fast'
                    ? 'bg-[#E85D2A]/30 text-[#FFD8C7]'
                    : 'text-[#A0A8B6] hover:text-white'
                }`}
              >
                Cascata Veloce
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={activeEngine === 'cascade'}
                disabled={Boolean(separationProgress)}
                onClick={() => handleChangeSeparationEngine('cascade')}
                className={`rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                  activeEngine === 'cascade'
                    ? 'bg-[#10B981]/30 text-[#6EE7B7]'
                    : 'text-[#A0A8B6] hover:text-white'
                }`}
              >
                Cascata Max
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={activeEngine === 'htdemucs'}
                disabled={Boolean(separationProgress)}
                onClick={() => handleChangeSeparationEngine('htdemucs')}
                className={`rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                  activeEngine === 'htdemucs'
                    ? 'bg-[#38BDF8]/25 text-[#BAE6FD]'
                    : 'text-[#A0A8B6] hover:text-white'
                }`}
              >
                HTDemucs
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={activeEngine === 'fast'}
                disabled={Boolean(separationProgress)}
                onClick={() => handleChangeSeparationEngine('fast')}
                className={`rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                  activeEngine === 'fast'
                    ? 'bg-[#464E5C] text-white'
                    : 'text-[#A0A8B6] hover:text-white'
                }`}
              >
                DSP
              </button>
            </div>

            <div
              role="radiogroup"
              aria-label="Numero di stem"
              className="flex items-center gap-0.5 rounded bg-[#1E2229] p-0.5 border border-black/30"
            >
              {SEPARATION_MODE_ORDER.map((modeId) => {
                const cfg = SEPARATION_MODE_CONFIG[modeId];
                const active = activeMode === modeId;
                return (
                  <button
                    key={modeId}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={Boolean(separationProgress)}
                    onClick={() => handleChangeSeparationMode(modeId)}
                    className={`rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-[#464E5C] text-white'
                        : 'text-[#A0A8B6] hover:text-white'
                    }`}
                  >
                    {cfg.shortLabel}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setShowBottomDock((v) => !v)}
              title={showBottomDock ? 'Nascondi Dock Console / FX' : 'Mostra Dock Console / FX'}
              className={`inline-flex h-7 items-center gap-1.5 rounded border px-2.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                showBottomDock
                  ? 'border-white/[0.18] bg-[#414854] text-white'
                  : 'border-white/[0.1] bg-[#232830] text-[#AEB6C2] hover:text-white'
              }`}
            >
              {showBottomDock ? (
                <PanelBottomClose className="h-3.5 w-3.5" />
              ) : (
                <PanelBottomOpen className="h-3.5 w-3.5" />
              )}
              Console
            </button>
          </div>
        </div>

        {/* Docked Transport & Quick Mix Presets */}
        <div className="shrink-0">
          <TransportBar
            isPlaying={isPlaying}
            currentTime={currentTime}
            duration={currentDuration}
            masterVolume={masterFx.volume}
            masterLevel={masterLevel}
            playbackRate={masterFx.playbackRate}
            pitchSemitones={masterFx.pitchSemitones}
            loopEnabled={loopEnabled}
            clickEnabled={clickSettings.enabled}
            clickGenerated={clickGenerated}
            clickGenerating={clickGenerating}
            clickBpm={clickSettings.bpm}
            activePresetId={activePresetId}
            onTogglePlay={handleTogglePlay}
            onRestart={() => handleSeek(0)}
            onSkipBack={() => handleSeek(currentTime - 5)}
            onToggleLoop={() => setLoopEnabled((v) => !v)}
            onToggleClick={handleToggleClick}
            onMasterVolumeChange={(val) =>
              setMasterFx((prev) => ({ ...prev, volume: val }))
            }
            onPlaybackRateChange={(rate) =>
              setMasterFx((prev) => ({ ...prev, playbackRate: rate }))
            }
            onPitchSemitonesChange={(semitones) =>
              setMasterFx((prev) => ({ ...prev, pitchSemitones: semitones }))
            }
            onApplyPreset={handleApplyPreset}
          />
        </div>

        {/* Slim Live DAW Render Progress Strip (keeps Timeline & Console 100% visible) */}
        {separationProgress && (
          <div className="shrink-0 border-b border-[#181B21] bg-[#242830] px-4 py-1.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2 text-xs text-[#E5E9F0]">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#E85D2A]" />
                <span className="truncate font-medium">{separationProgress.label}</span>
              </div>
              <div className="flex shrink-0 items-center gap-2.5">
                <span className="font-mono text-xs font-semibold tabular-nums text-[#FDBA74]">
                  {Math.round(separationProgress.percent)}%
                </span>
                <button
                  type="button"
                  onClick={() => {
                    abortRef.current?.abort();
                    setSeparationProgress(null);
                  }}
                  className="rounded border border-white/[0.12] bg-[#343A46] px-2 py-0.5 text-[11px] font-medium text-[#E2E8F0] transition-colors hover:bg-[#434B59] hover:text-white"
                >
                  Annulla
                </button>
              </div>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#171A20]">
              <div
                className="h-full bg-[#E85D2A] transition-all duration-300"
                style={{ width: `${Math.max(3, Math.min(100, separationProgress.percent))}%` }}
              />
            </div>
          </div>
        )}

        {/* Slim Dismissible DAW Error / Recovery Strip */}
        {errorMessage && !showSourceDrawer && (
          <div
            role="alert"
            className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-[#7F1D1D] bg-[#351F24] px-4 py-1.5 text-xs text-[#FECACA]"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#F87171]" />
              <span className="leading-snug">{errorMessage}</span>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {savedSourceInfo && !separationProgress && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleRetrySeparation()}
                    className="inline-flex h-6 items-center gap-1 rounded bg-[#E85D2A] px-2.5 text-[11px] font-semibold text-white transition-colors hover:bg-[#D45121]"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Riprova
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleOpenTrimPanel()}
                    className="inline-flex h-6 items-center gap-1 rounded border border-white/15 bg-[#343A46] px-2 text-[11px] font-medium text-[#E8EDF4] transition-colors hover:bg-[#434B59]"
                  >
                    <Scissors className="h-3 w-3" />
                    Taglia tratto
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadSavedSourceWav()}
                    className="inline-flex h-6 items-center gap-1 rounded border border-white/15 bg-[#343A46] px-2 text-[11px] font-medium text-[#E8EDF4] transition-colors hover:bg-[#434B59]"
                  >
                    <Download className="h-3 w-3" />
                    WAV
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setErrorMessage(null)}
                aria-label="Chiudi avviso"
                className="inline-flex h-6 w-6 items-center justify-center rounded text-[#FCA5A5] transition-colors hover:bg-white/10 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* REAPER-Style Vertical Split: Upper Arrangement (TCP + Ruler + Clips) | Lower Docked Console / FX / Export */}
        <div className="flex flex-1 min-h-0 w-full flex-col lg:overflow-hidden">
          {/* UPPER PANE: Miniaturized Strip when Trascrizione is Maximized, or Full Multitrack Arrangement */}
          {isScoreMaximized ? (
            <div
              aria-label="Tracce multitraccia miniaturizzate"
              className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-b border-[#171A20] bg-[#262B33] px-3.5 py-1.5 text-[11px]"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="inline-flex items-center gap-1.5 font-medium text-[#D5DCE6] whitespace-nowrap">
                  <Layers className="h-3.5 w-3.5 text-[#E85D2A]" />
                  Tracce miniaturizzate
                </span>
                <div className="hidden items-center gap-1 sm:flex">
                  {activeStems.map((id) => {
                    const ctrl = stemControls[id];
                    const dimmed = ctrl.muted || (anySolo && !ctrl.solo);
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => handleToggleSolo(id)}
                        title={
                          ctrl.solo
                            ? `Disattiva Solo su ${ctrl.label}`
                            : `Ascolta solo ${ctrl.label}`
                        }
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition-colors ${
                          ctrl.solo
                            ? 'bg-[#E85D2A]/25 text-white ring-1 ring-[#E85D2A]/70'
                            : dimmed
                              ? 'bg-[#1B1F26] opacity-40 text-[#9BA3B0] hover:opacity-80'
                              : 'bg-[#1B1F26] text-[#E2E8F0] hover:bg-[#2B313C]'
                        }`}
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: ctrl.color }}
                        />
                        {ctrl.label}
                        {ctrl.solo && (
                          <span className="font-mono text-[9px] font-bold text-[#FDBA74]">S</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Interactive Mini Timeline Scrubber */}
              {currentDuration > 0 && (
                <div
                  role="slider"
                  aria-label="Posizione nel brano"
                  aria-valuemin={0}
                  aria-valuemax={Math.round(currentDuration)}
                  aria-valuenow={Math.round(currentTime)}
                  tabIndex={0}
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const ratio = Math.max(
                      0,
                      Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))
                    );
                    handleSeek(ratio * currentDuration);
                  }}
                  className="relative hidden h-2 flex-1 min-w-[140px] max-w-[360px] cursor-pointer overflow-hidden rounded-full bg-[#15181E] md:block"
                  title="Clicca per spostare la riproduzione"
                >
                  <div
                    className="h-full bg-[#E85D2A]"
                    style={{
                      width: `${Math.max(0, Math.min(100, (currentTime / currentDuration) * 100))}%`,
                    }}
                  />
                </div>
              )}

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setScoreFocusMode(false)}
                  className="inline-flex h-6 items-center gap-1 rounded border border-white/[0.14] bg-[#323844] px-2 text-[10px] font-medium text-[#E8EDF4] transition-colors hover:bg-[#414959] hover:text-white"
                >
                  <Minimize2 className="h-3 w-3" />
                  Mostra tracce
                </button>
                <button
                  type="button"
                  onClick={() => setDockTab('mixer')}
                  className="inline-flex h-6 items-center gap-1 rounded border border-white/[0.1] bg-[#1E2229] px-2 text-[10px] font-medium text-[#CBD5E1] transition-colors hover:bg-[#2F3541] hover:text-white"
                >
                  Torna al Mixer
                </button>
              </div>
            </div>
          ) : (
            <section
              aria-label="Arrangiamento tracce multitraccia"
              onDragOver={handleTimelineDragOver}
              onDragLeave={handleTimelineDragLeave}
              onDrop={handleTimelineDrop}
              className="relative flex flex-1 min-h-0 flex-col bg-[#B8BEC7] lg:overflow-y-auto"
            >
            <ArrangementRuler
              duration={currentDuration}
              currentTime={currentTime}
              gridIntervalSec={gridIntervalSec}
              loopEnabled={loopEnabled}
              loopRange={loopRange}
              stemCount={activeStems.length}
              onSeek={handleSeek}
              onChangeLoopRange={setLoopRange}
            />

            {/* Brushed Silver REAPER Track Rows + Light-Slate Timeline Lanes */}
            <div>
              {activeStems.map((id, idx) => (
                <StemTrackRow
                  key={id}
                  trackIndex={idx + 1}
                  stem={stemControls[id]}
                  peaks={track?.peaks[id] ?? EMPTY_PEAKS}
                  duration={currentDuration}
                  currentTime={currentTime}
                  level={stemLevels[id]}
                  anySolo={anySolo}
                  isSelectedForFx={selectedFxTarget === id}
                  isExporting={exportingTarget === id}
                  loopRange={loopEnabled && hasTrack ? loopRange : null}
                  gridIntervalSec={gridIntervalSec}
                  onVolumeChange={handleVolumeChange}
                  onToggleMute={handleToggleMute}
                  onToggleSolo={handleToggleSolo}
                  onToggleEq={handleToggleStemEq}
                  onToggleComp={handleToggleStemComp}
                  onToggleFx={handleToggleStemFx}
                  onSelectFx={(stemId) => {
                    setSelectedFxTarget(stemId);
                    setShowBottomDock(true);
                    if (dockTab === 'mixer' || dockTab === 'export' || dockTab === 'score') {
                      setDockTab('eq');
                    }
                  }}
                  onDownloadStem={(stemId) => void handleExport(stemId)}
                  onSeek={handleSeek}
                />
              ))}
            </div>

            {/* Synchronized Click Track Row */}
            <ClickTrackRow
              isGenerated={clickGenerated}
              isGenerating={clickGenerating}
              sourceLabel={clickSourceLabel}
              hasTempoDrift={clickHasDrift}
              hasTrackedBeats={trackedBeats.length >= 4}
              settings={clickSettings}
              detectedBpm={detectedBpm}
              detectedOffset={detectedOffset}
              peaks={clickPeaks}
              duration={currentDuration}
              currentTime={currentTime}
              level={clickLevel}
              isExporting={exportingTarget === 'click'}
              loopRange={loopEnabled && hasTrack ? loopRange : null}
              gridIntervalSec={gridIntervalSec}
              onGenerateFromDrums={() => void generateClickFromDrums(true)}
              onUpdate={handleUpdateClick}
              onAlignDownbeatHere={handleAlignDownbeatHere}
              onDownloadClick={() => void handleExport('click')}
              onSeek={handleSeek}
            />

            {/* Compact Floating Quick-Import Action Bar on Empty Timeline Canvas */}
            {!hasTrack && !showSourceDrawer && !pendingTrimSource && !separationProgress && (
              <div className="pointer-events-none flex flex-1 items-center justify-center p-4 lg:pl-[280px]">
                <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-3 rounded-lg border border-[#1E222A]/40 bg-[#282D36]/92 px-4 py-2.5 text-[#F1F5F9] shadow-lg backdrop-blur-sm">
                  <div className="flex items-center gap-2 text-xs text-[#D5DCE6]">
                    <Upload className="h-4 w-4 text-[#E85D2A] shrink-0" />
                    <span>Trascina un file audio sulla timeline oppure importa una sorgente</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="rounded bg-[#E85D2A] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] whitespace-nowrap"
                    >
                      Carica file audio
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowSourceDrawer(true)}
                      className="rounded border border-white/20 bg-[#383F4B] px-3 py-1.5 text-xs font-medium text-[#F1F5F9] transition-colors hover:bg-[#474F5E] whitespace-nowrap"
                    >
                      YouTube / Registra / PC Locale (AI)
                    </button>
                    {savedSourceInfo && (
                      <button
                        type="button"
                        onClick={() => void handleRetrySeparation()}
                        className="rounded border border-[#10B981]/50 bg-[#10B981]/15 px-3 py-1.5 text-xs font-medium text-[#A7F3D0] transition-colors hover:bg-[#10B981]/25 whitespace-nowrap"
                      >
                        Riprendi &ldquo;{savedSourceInfo.title}&rdquo;
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Drag-and-Drop Overlay directly on the Arrangement */}
            {isDraggingOnTimeline && (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center border-2 border-dashed border-[#E85D2A] bg-[#23272E]/75 backdrop-blur-[1px]">
                <div className="rounded-lg bg-[#1E2229] px-5 py-3 text-sm font-semibold text-white shadow-xl">
                  Rilascia il file audio per separare subito gli stem
                </div>
              </div>
            )}
            </section>
          )}

          {/* LOWER DOCK: REAPER Vertical Mixing Console (MCP) + Full-Width EQ / Comp / FX / Score / Export */}
          {showBottomDock && (
            <section
              aria-label="Console Mixer e Rack Effetti"
              className={`flex w-full flex-col border-t-2 border-[#171A20] bg-[#23272E] lg:overflow-hidden ${
                isScoreMaximized ? 'flex-1 min-h-0' : `shrink-0 ${dockHeightClass}`
              }`}
            >
              {/* REAPER-Style Bottom Docker Tab Bar */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#181B21] bg-[#262B33] px-3 py-1">
                <div
                  role="tablist"
                  aria-label="Sezioni dock studio"
                  className="flex flex-wrap items-center gap-1 rounded bg-[#1B1F26] p-0.5 border border-black/30"
                >
                  {(
                    [
                      { id: 'mixer', label: 'Mixer Console' },
                      { id: 'eq', label: 'EQ 6 Bande' },
                      { id: 'comp', label: 'Compressore' },
                      { id: 'fx', label: 'FX & Pitch' },
                      { id: 'score', label: 'Trascrizione' },
                      { id: 'export', label: 'Esporta Audio' },
                    ] as const
                  ).map((tab) => {
                    const active = dockTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => {
                          setDockTab(tab.id);
                          if (tab.id === 'score') {
                            setScoreFocusMode(true);
                          }
                        }}
                        className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                          active
                            ? 'bg-[#464E5C] text-white'
                            : 'text-[#AEB6C2] hover:text-white'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2.5">
                  <span className="hidden font-mono text-[11px] text-[#9BA3B0] sm:inline">
                    Canale: <span className="text-[#EEF2F7]">{selectedChannelLabel}</span>
                  </span>

                  {dockTab === 'score' && (
                    <button
                      type="button"
                      onClick={() => setScoreFocusMode((v) => !v)}
                      title={
                        scoreFocusMode
                          ? 'Ripristina vista divisa con tracce audio sopra'
                          : 'Espandi Trascrizione a tutto schermo'
                      }
                      className="inline-flex h-6 items-center gap-1 rounded border border-[#E85D2A]/50 bg-[#E85D2A]/15 px-2 text-[10px] font-semibold text-[#FFD8C7] transition-colors hover:bg-[#E85D2A]/30 hover:text-white"
                    >
                      {scoreFocusMode ? (
                        <>
                          <Minimize2 className="h-3 w-3" />
                          Mostra tracce
                        </>
                      ) : (
                        <>
                          <Maximize2 className="h-3 w-3" />
                          Tutto schermo
                        </>
                      )}
                    </button>
                  )}

                  {!isScoreMaximized && (
                    <div
                      role="radiogroup"
                      aria-label="Altezza pannello inferiore"
                      className="hidden items-center gap-0.5 rounded bg-[#1B1F26] p-0.5 border border-black/30 lg:flex"
                    >
                      {(
                        [
                          { id: 'compact', label: 'S' },
                          { id: 'normal', label: 'M' },
                          { id: 'tall', label: 'L' },
                        ] as const
                      ).map((sz) => (
                        <button
                          key={sz.id}
                          type="button"
                          role="radio"
                          aria-checked={dockSize === sz.id}
                          onClick={() => setDockSize(sz.id)}
                          title={`Altezza dock ${sz.label}`}
                          className={`h-6 w-6 rounded font-mono text-[10px] font-semibold transition-colors ${
                            dockSize === sz.id
                              ? 'bg-[#464E5C] text-white'
                              : 'text-[#9BA3B0] hover:text-white'
                          }`}
                        >
                          {sz.label}
                        </button>
                      ))}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => setShowBottomDock(false)}
                    title="Nascondi dock inferiore"
                    aria-label="Nascondi dock inferiore"
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-[#AEB6C2] transition-colors hover:bg-white/[0.08] hover:text-white"
                  >
                    <ChevronDown className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Dock Content */}
              {dockTab === 'mixer' ? (
                <div className="min-h-[256px] flex-1 overflow-hidden lg:min-h-0">
                  <MixerConsole
                    hasTrack={hasTrack}
                    activeStems={activeStems}
                    stemControls={stemControls}
                    stemLevels={stemLevels}
                    masterFx={masterFx}
                    masterLevel={masterLevel}
                    selectedFxTarget={selectedFxTarget}
                    anySolo={anySolo}
                    exportingTarget={exportingTarget}
                    clickSettings={clickSettings}
                    clickGenerated={clickGenerated}
                    clickGenerating={clickGenerating}
                    clickLevel={clickLevel}
                    onSelectChannel={setSelectedFxTarget}
                    onOpenChannelFx={(target, tab = 'eq') => {
                      setSelectedFxTarget(target);
                      setDockTab(tab);
                    }}
                    onMasterVolumeChange={(val) =>
                      setMasterFx((prev) => ({ ...prev, volume: val }))
                    }
                    onToggleMasterEq={() =>
                      handleToggleGlobalEq('master', !masterFx.eq.enabled)
                    }
                    onToggleMasterComp={() =>
                      handleUpdateCompressor('master', {
                        enabled: !masterFx.compressor.enabled,
                      })
                    }
                    onToggleMasterReverb={() =>
                      handleUpdateReverb({ enabled: !masterFx.reverb.enabled })
                    }
                    onVolumeChange={handleVolumeChange}
                    onPanChange={handleUpdateStemPan}
                    onReverbSendChange={handleUpdateStemReverbSend}
                    onToggleMute={handleToggleMute}
                    onToggleSolo={handleToggleSolo}
                    onToggleEq={handleToggleStemEq}
                    onToggleComp={handleToggleStemComp}
                    onToggleFx={handleToggleStemFx}
                    onDownloadStem={(id) => void handleExport(id)}
                    onToggleClick={handleToggleClick}
                    onUpdateClickVolume={(vol) => handleUpdateClick({ volume: vol })}
                    onDownloadClick={() => void handleExport('click')}
                  />
                </div>
              ) : (
                <div
                  className={
                    dockTab === 'score'
                      ? 'flex flex-1 min-h-0 flex-col overflow-hidden bg-[#23272E] px-3.5 py-2.5 lg:px-4'
                      : 'flex-1 min-h-0 overflow-y-auto bg-[#23272E] p-3.5 lg:px-5 lg:py-3.5'
                  }
                >
                  {dockTab === 'score' ? (
                    track ? (
                      <TranscriptionStudio
                        track={track}
                        stemControls={stemControls}
                        clickSettings={clickSettings}
                        clickGenerated={clickGenerated}
                        currentTime={currentTime}
                        isPlaying={isPlaying}
                        ensureAudioContext={() => engine.ensureContext()}
                        onSeek={handleSeek}
                        onEnsureBeatGrid={async () => {
                          await generateClickFromDrums(false);
                        }}
                        onUpdateClickSettings={handleUpdateClick}
                        isMaximized={isScoreMaximized}
                        onToggleMaximized={() => setScoreFocusMode((v) => !v)}
                      />
                    ) : (
                      <div className="flex h-full min-h-[180px] flex-col items-center justify-center gap-3 text-center">
                        <p className="text-sm font-medium text-[#E2E8F0]">
                          Carica e separa un brano per trascrivere spartiti, tablature chitarra/basso/batteria e testo karaoke.
                        </p>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            className="rounded bg-[#E85D2A] px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#D45121]"
                          >
                            Carica file audio
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowSourceDrawer(true)}
                            className="rounded border border-white/15 bg-[#343A46] px-3.5 py-1.5 text-xs font-medium text-[#E2E8F0] transition-colors hover:bg-[#434B59]"
                          >
                            Apri sorgente / PC Locale
                          </button>
                        </div>
                      </div>
                    )
                  ) : dockTab === 'export' ? (
                    track ? (
                      <ExportPanel
                        docked
                        trackTitle={track.title}
                        sampleRate={track.sampleRate}
                        activeStems={track.activeStems}
                        clickSettings={clickSettings}
                        clickGenerated={clickGenerated}
                        exportOptions={exportOptions}
                        exportingTarget={exportingTarget}
                        stemControls={stemControls}
                        onUpdateExportOptions={(patch) =>
                          setExportOptions((prev) => ({ ...prev, ...patch }))
                        }
                        onExport={(target) => void handleExport(target)}
                      />
                    ) : (
                      <div className="flex h-full min-h-[180px] flex-col items-center justify-center gap-3 text-center">
                        <p className="text-sm font-medium text-[#E2E8F0]">
                          Carica e separa un brano per esportare gli stem o il mix in MP3 o WAV.
                        </p>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            className="rounded bg-[#E85D2A] px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#D45121]"
                          >
                            Carica file audio
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowSourceDrawer(true)}
                            className="rounded border border-white/15 bg-[#343A46] px-3.5 py-1.5 text-xs font-medium text-[#E2E8F0] transition-colors hover:bg-[#434B59]"
                          >
                            Apri sorgente / PC Locale
                          </button>
                        </div>
                      </div>
                    )
                  ) : (
                    <EffectsRack
                      docked
                      activeTab={dockTab}
                      activeStems={activeStems}
                      selectedTarget={selectedFxTarget}
                      onSelectTarget={setSelectedFxTarget}
                      stemControls={stemControls}
                      masterFx={masterFx}
                      engine={engine}
                      isPlaying={isPlaying}
                      onUpdateBand={handleUpdateEqBand}
                      onToggleGlobalEq={handleToggleGlobalEq}
                      onApplyEqPreset={handleApplyEqPreset}
                      onResetCurrentEq={handleResetCurrentEq}
                      onUpdateCompressor={handleUpdateCompressor}
                      onResetCurrentCompressor={handleResetCurrentCompressor}
                      onUpdateStemPan={handleUpdateStemPan}
                      onUpdateStemReverbSend={handleUpdateStemReverbSend}
                      onToggleStemFx={handleToggleStemFx}
                      onUpdateReverb={handleUpdateReverb}
                      onUpdatePitch={(patch) =>
                        setMasterFx((prev) => ({ ...prev, ...patch }))
                      }
                    />
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      </main>

      {/* Floating DAW Studio Dialog: Source Media & AI Engine */}
      {showSourceDrawer && !pendingTrimSource && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/55 p-3 sm:p-5 backdrop-blur-[1px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setShowSourceDrawer(false);
            }
          }}
        >
          <div className="w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-lg">
            <SourceInputPanel
              separationMode={separationMode}
              onChangeSeparationMode={handleChangeSeparationMode}
              separationEngine={separationEngine}
              onChangeSeparationEngine={handleChangeSeparationEngine}
              stage1Profile={stage1Profile}
              onChangeStage1Profile={handleChangeStage1Profile}
              trimBeforeSeparate={trimBeforeSeparate}
              onChangeTrimBeforeSeparate={setTrimBeforeSeparate}
              serverPipeline={serverPipeline}
              serverHealth={serverHealth}
              serverChecking={serverChecking}
              localLaunching={localLaunching}
              localLaunchHint={localLaunchHint}
              onChangeServerPipeline={handleChangeServerPipeline}
              onCheckServer={() => void handleCheckServer(false)}
              onLaunchLocalServer={handleLaunchLocalServer}
              onShutdownLocalServer={() => void handleShutdownLocalServer()}
              onClearLocalServerConfig={handleClearLocalServerConfig}
              separationProgress={separationProgress}
              savedSourceInfo={savedSourceInfo}
              hasActiveTrack={hasTrack}
              onRetrySeparation={() => void handleRetrySeparation()}
              onOpenTrimSavedSource={() => void handleOpenTrimPanel()}
              onDownloadSavedSource={() => void handleDownloadSavedSourceWav()}
              onDiscardSavedSource={handleDiscardSavedSource}
              errorMessage={errorMessage}
              onDismissError={() => setErrorMessage(null)}
              onCancelSeparation={() => {
                abortRef.current?.abort();
                setSeparationProgress(null);
              }}
              onClose={() => setShowSourceDrawer(false)}
              ensureAudioContext={() => engine.ensureContext()}
              onProcessAudioFile={(file, meta) => void handleProcessAudioFile(file, meta)}
              onProcessArrayBuffer={(buf, meta) => void processArrayBuffer(buf, meta)}
              onProcessAudioBuffer={(audioBuf, meta) =>
                void processAudioBuffer(audioBuf, meta)
              }
              fileInputRef={fileInputRef}
            />
          </div>
        </div>
      )}

      {/* Floating DAW Studio Dialog: Region Trim (Start - End) */}
      {pendingTrimSource && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-3 sm:p-5 backdrop-blur-[1px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !separationProgress) {
              setPendingTrimSource(null);
            }
          }}
        >
          <div className="w-full max-w-4xl max-h-[92vh] overflow-y-auto rounded-lg">
            <AudioTrimPanel
              buffer={pendingTrimSource.source.buffer}
              title={pendingTrimSource.source.title}
              artist={pendingTrimSource.source.artist}
              initialRange={pendingTrimSource.initialRange}
              isBusy={Boolean(separationProgress)}
              ensureAudioContext={() => engine.ensureContext()}
              onSeparateRange={(startSec, endSec) =>
                void handleSeparateTrimmedRange(startSec, endSec)
              }
              onSeparateFull={() => void handleSeparateFullPending()}
              onCancel={() => setPendingTrimSource(null)}
            />
          </div>
        </div>
      )}

      <LocalAccessGuideModal
        isOpen={showLocalAccessGuide}
        permissionState={loopbackPerm}
        checking={serverChecking}
        onRequestPermissionAndConnect={() => void handleModalRequestAndConnect()}
        onSwitchToBrowserEngine={handleModalSwitchToBrowserEngine}
        onClose={() => {
          setShowLocalAccessGuide(false);
          pendingLocalActionRef.current = null;
        }}
      />
    </div>
  );
}
