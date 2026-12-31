import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FolderOpen,
  PanelRightClose,
  PanelRightOpen,
  Scissors,
  X,
} from 'lucide-react';
import {
  ALL_STEM_IDS,
  EQ_PRESETS,
  SEPARATION_MODE_CONFIG,
  SEPARATION_MODE_ORDER,
  createDefaultCompressor,
  createDefaultEq,
  createInitialClickSettings,
  createInitialMasterFx,
  createInitialStemControls,
  createZeroStemLevels,
  type ClickSettings,
  type CompressorSettings,
  type EQBand,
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
  renderAndDownloadWav,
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
import { WaveformCanvas } from './components/WaveformCanvas';
import { StemTrackRow } from './components/StemTrackRow';
import { ClickTrackRow } from './components/ClickTrackRow';
import { EffectsRack } from './components/EffectsRack';
import { ExportPanel } from './components/ExportPanel';

const ZERO_LEVELS: Record<StemId, number> = createZeroStemLevels();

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
  const [showInspector, setShowInspector] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<'eq' | 'comp' | 'fx' | 'export'>('eq');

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
  const [includeFxInExport, setIncludeFxInExport] = useState(true);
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

  // Keyboard shortcuts (Space = Play/Pause, 1-8 Mute, Shift+1-8 Solo, Left/Right = Seek)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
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
  }, [handleTogglePlay, handleSeek, currentTime, track, activeStems]);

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

      await renderAndDownloadWav({
        track,
        stemControls,
        masterFx,
        clickSettings: activeClickSettings,
        clickBuffer: activeClickBuf,
        mode: target,
        includeFx: includeFxInExport,
      });
    } catch {
      setErrorMessage('Errore durante il rendering WAV. Riprova.');
    } finally {
      setExportingTarget(null);
    }
  };

  const anySolo = activeStems.some((id) => stemControls[id].solo);
  const isDawActive = Boolean(track);
  const sourceDrawerOpen =
    !isDawActive || showSourceDrawer || Boolean(separationProgress) || Boolean(errorMessage);

  return (
    <div
      className={`min-h-screen bg-[#0D0F12] text-[#F1F3F5] flex flex-col ${
        isDawActive ? 'lg:h-screen lg:overflow-hidden' : ''
      }`}
    >
      {/* Keep hidden file input mounted even when Source Drawer is collapsed in DAW mode */}
      {isDawActive && !sourceDrawerOpen && (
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

      {/* Strictly 3-Zone Top Navigation Bar */}
      <header className="sticky top-0 z-30 shrink-0 border-b border-white/[0.08] bg-[#0D0F12]/95 backdrop-blur-sm">
        <div
          className={`flex items-center justify-between gap-8 ${
            isDawActive
              ? 'w-full px-4 py-2.5 lg:px-5'
              : 'mx-auto w-full max-w-[1320px] px-4 py-3 sm:px-6'
          }`}
        >
          <a
            href="#studio"
            onClick={(e) => {
              if (isDawActive) {
                e.preventDefault();
                setShowSourceDrawer(false);
              }
            }}
            className="font-display text-base font-bold tracking-tight text-[#F8FAFC] whitespace-nowrap shrink-0"
          >
            StemForge
          </a>

          <nav
            aria-label="Navigazione principale"
            className="hidden items-center gap-7 text-xs font-medium text-[#94A3B8] md:flex"
          >
            <button
              type="button"
              onClick={() => {
                if (isDawActive) {
                  setShowSourceDrawer((v) => !v);
                } else {
                  document.getElementById('studio')?.scrollIntoView({ behavior: 'smooth' });
                }
              }}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                isDawActive && showSourceDrawer ? 'text-white' : 'hover:text-white'
              }`}
            >
              Sorgente
            </button>
            <button
              type="button"
              onClick={() => {
                setShowSourceDrawer(false);
                if (!isDawActive) {
                  document.getElementById('studio')?.scrollIntoView({ behavior: 'smooth' });
                }
              }}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                isDawActive && !showSourceDrawer ? 'text-white' : 'hover:text-white'
              }`}
            >
              Mixer
            </button>
            <button
              type="button"
              onClick={() => {
                if (isDawActive) {
                  if (showInspector && inspectorTab !== 'export') {
                    setShowInspector(false);
                  } else {
                    setShowInspector(true);
                    if (inspectorTab === 'export') setInspectorTab('eq');
                  }
                } else {
                  document.getElementById('effetti')?.scrollIntoView({ behavior: 'smooth' });
                }
              }}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                isDawActive && showInspector && inspectorTab !== 'export'
                  ? 'text-white'
                  : 'hover:text-white'
              }`}
            >
              Ispettore FX
            </button>
            <button
              type="button"
              onClick={() => {
                if (isDawActive) {
                  setShowInspector(true);
                  setInspectorTab('export');
                } else {
                  document.getElementById('dettagli')?.scrollIntoView({ behavior: 'smooth' });
                }
              }}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                isDawActive && showInspector && inspectorTab === 'export'
                  ? 'text-white'
                  : 'hover:text-white'
              }`}
            >
              {isDawActive ? 'Esporta' : 'Come funziona'}
            </button>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded-lg bg-[#E85D2A] px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E85D2A]"
            >
              Carica file
            </button>
          </div>
        </div>
      </header>

      {track ? (
        /* Full-Viewport Edge-to-Edge Desktop DAW Workspace */
        <main id="studio" className="flex flex-1 min-h-0 flex-col lg:overflow-hidden">
          {/* Docked Session Strip: Track Info + Quick Source / Trim / Engine / Stem / Inspector Controls */}
          <div className="shrink-0 flex flex-col gap-2 border-b border-white/[0.08] bg-[#111419] px-3.5 py-2 lg:flex-row lg:items-center lg:justify-between lg:px-4">
            <div className="flex min-w-0 items-center gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                  <h1 className="truncate text-sm font-semibold text-[#F8FAFC]">
                    {track.title}
                  </h1>
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[#8A94A3]">
                    <span>{track.artist}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {formatTimecode(track.duration)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {(track.sampleRate / 1000).toFixed(1)} kHz
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-[#CBD5E1]">
                      {track.activeStems.length} Stem
                    </span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={`font-mono ${
                        track.engineUsed === 'server'
                          ? 'text-[#A7F3D0]'
                          : track.engineUsed === 'cascade-fast'
                            ? 'text-[#FBD3C2]'
                            : track.engineUsed === 'cascade'
                              ? 'text-[#6EE7B7]'
                              : track.engineUsed === 'htdemucs'
                                ? 'text-[#7DD3FC]'
                                : 'text-[#94A3B8]'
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
                        <span className="font-mono tabular-nums text-[#FBBF24]">
                          {clickSettings.bpm} BPM
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowSourceDrawer((v) => !v)}
                className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  showSourceDrawer
                    ? 'border-[#E85D2A]/60 bg-[#E85D2A]/15 text-[#FBD3C2]'
                    : 'border-white/[0.1] bg-[#181C22] text-[#CBD5E1] hover:border-white/20 hover:text-white'
                }`}
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {showSourceDrawer ? 'Chiudi sorgente' : 'Nuovo brano'}
              </button>

              {(fullSourceRef.current || savedSourceInfo) && (
                <button
                  type="button"
                  disabled={Boolean(separationProgress)}
                  onClick={() => void handleOpenTrimPanel()}
                  title="Seleziona un altro tratto Inizio–Fine dal brano originale e separalo in pochi secondi"
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-[#E85D2A]/40 bg-[#E85D2A]/10 px-2.5 text-[11px] font-medium text-[#FBD3C2] transition-colors hover:bg-[#E85D2A]/20 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Scissors className="h-3 w-3" />
                  Taglia tratto
                </button>
              )}

              <div
                role="radiogroup"
                aria-label="Cambia motore di separazione sul brano corrente"
                className="flex flex-wrap items-center gap-0.5 rounded-md bg-[#0B0D10] p-0.5"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={track.engineUsed === 'server'}
                  disabled={Boolean(separationProgress)}
                  onClick={() => handleChangeSeparationEngine('server')}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                    track.engineUsed === 'server'
                      ? 'bg-[#10B981]/25 text-[#A7F3D0]'
                      : 'text-[#8A94A3] hover:text-white'
                  }`}
                >
                  PC Locale
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={track.engineUsed === 'cascade-fast'}
                  disabled={Boolean(separationProgress)}
                  onClick={() => handleChangeSeparationEngine('cascade-fast')}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                    track.engineUsed === 'cascade-fast'
                      ? 'bg-[#E85D2A]/25 text-[#FBD3C2]'
                      : 'text-[#8A94A3] hover:text-white'
                  }`}
                >
                  Cascata Veloce
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={track.engineUsed === 'cascade'}
                  disabled={Boolean(separationProgress)}
                  onClick={() => handleChangeSeparationEngine('cascade')}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                    track.engineUsed === 'cascade'
                      ? 'bg-[#10B981]/25 text-[#6EE7B7]'
                      : 'text-[#8A94A3] hover:text-white'
                  }`}
                >
                  Cascata Max
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={track.engineUsed === 'htdemucs'}
                  disabled={Boolean(separationProgress)}
                  onClick={() => handleChangeSeparationEngine('htdemucs')}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                    track.engineUsed === 'htdemucs'
                      ? 'bg-[#38BDF8]/20 text-[#7DD3FC]'
                      : 'text-[#8A94A3] hover:text-white'
                  }`}
                >
                  HTDemucs
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={track.engineUsed === 'fast'}
                  disabled={Boolean(separationProgress)}
                  onClick={() => handleChangeSeparationEngine('fast')}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                    track.engineUsed === 'fast'
                      ? 'bg-[#22262E] text-white'
                      : 'text-[#8A94A3] hover:text-white'
                  }`}
                >
                  DSP
                </button>
              </div>

              <div
                role="radiogroup"
                aria-label="Cambia numero di stem sul brano corrente"
                className="flex items-center gap-0.5 rounded-md bg-[#0B0D10] p-0.5"
              >
                {SEPARATION_MODE_ORDER.map((modeId) => {
                  const cfg = SEPARATION_MODE_CONFIG[modeId];
                  const active = track.mode === modeId;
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
                          ? 'bg-[#22262E] text-white'
                          : 'text-[#8A94A3] hover:text-white'
                      }`}
                    >
                      {cfg.shortLabel}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setShowInspector((v) => !v)}
                title={showInspector ? 'Nascondi pannello Ispettore FX' : 'Mostra pannello Ispettore FX'}
                className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  showInspector
                    ? 'border-white/[0.16] bg-[#22262E] text-white'
                    : 'border-white/[0.09] bg-[#181C22] text-[#94A3B8] hover:text-white'
                }`}
              >
                {showInspector ? (
                  <PanelRightClose className="h-3.5 w-3.5" />
                ) : (
                  <PanelRightOpen className="h-3.5 w-3.5" />
                )}
                Ispettore
              </button>
            </div>
          </div>

          {/* Docked Transport & Quick Mix Presets */}
          <div className="shrink-0">
            <TransportBar
              isPlaying={isPlaying}
              currentTime={currentTime}
              duration={track.duration}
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

          {/* Collapsible Source Input & Pre-Separation Trim Drawer */}
          {(sourceDrawerOpen || pendingTrimSource) && (
            <div className="shrink-0 max-h-[55vh] overflow-y-auto border-b border-white/[0.1] bg-[#0F1216] p-3.5 lg:px-4">
              <div className="flex flex-col gap-3">
                {sourceDrawerOpen && (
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
                    hasActiveTrack={Boolean(track)}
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
                    ensureAudioContext={() => engine.ensureContext()}
                    onProcessAudioFile={(file, meta) => void handleProcessAudioFile(file, meta)}
                    onProcessArrayBuffer={(buf, meta) => void processArrayBuffer(buf, meta)}
                    onProcessAudioBuffer={(audioBuf, meta) =>
                      void processAudioBuffer(audioBuf, meta)
                    }
                    fileInputRef={fileInputRef}
                  />
                )}

                {pendingTrimSource && (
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
                )}
              </div>
            </div>
          )}

          {/* 2-Pane Split Desktop Workspace: Left = Multitrack Arrangement | Right = Docked Studio Inspector */}
          <div className="flex flex-1 min-h-0 flex-col lg:flex-row lg:overflow-hidden">
            {/* Left/Center Main Multitrack Arrangement (Independently Scrollable) */}
            <section
              aria-label="Mixer tracce separate"
              className="flex flex-1 min-w-0 flex-col bg-[#13161B] lg:h-full lg:overflow-y-auto"
            >
              {/* Sticky Master Overview Timeline + Optional Loop A-B Sliders */}
              <div className="sticky top-0 z-10 border-b border-white/[0.08] bg-[#101317]/95 px-3.5 py-2 backdrop-blur-sm">
                <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-[#7E8898]">
                  <span className="truncate">
                    Timeline Master · Spazio: Play · C: Click · 1–
                    {track.activeStems.length === 10 ? '0' : track.activeStems.length}: Mute · Shift: Solo
                  </span>
                  <span className="font-mono tabular-nums shrink-0 text-[#CBD5E1]">
                    {formatTimecode(currentTime)} / {formatTimecode(track.duration)}
                  </span>
                </div>

                <WaveformCanvas
                  peaks={track.masterPeaks}
                  duration={track.duration}
                  currentTime={currentTime}
                  color="#E2E8F0"
                  height={34}
                  loopRange={loopEnabled ? loopRange : null}
                  onSeek={handleSeek}
                  ariaLabel="Timeline master interattiva"
                />

                {loopEnabled && (
                  <div className="mt-2.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex items-center gap-2.5 text-xs">
                      <span className="w-14 font-medium text-[#CBD5E1]">Inizio A</span>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(0.5, loopRange[1] - 0.5)}
                        step={0.1}
                        value={loopRange[0]}
                        onChange={(e) => {
                          const nextA = parseFloat(e.target.value);
                          setLoopRange([nextA, loopRange[1]]);
                        }}
                        className="studio-slider flex-1"
                      />
                      <span className="w-12 text-right font-mono text-[11px] tabular-nums text-[#8A94A3]">
                        {formatTimecode(loopRange[0])}
                      </span>
                    </div>

                    <div className="flex items-center gap-2.5 text-xs">
                      <span className="w-14 font-medium text-[#CBD5E1]">Fine B</span>
                      <input
                        type="range"
                        min={Math.min(track.duration - 0.2, loopRange[0] + 0.5)}
                        max={track.duration}
                        step={0.1}
                        value={loopRange[1]}
                        onChange={(e) => {
                          const nextB = parseFloat(e.target.value);
                          setLoopRange([loopRange[0], nextB]);
                        }}
                        className="studio-slider flex-1"
                      />
                      <span className="w-12 text-right font-mono text-[11px] tabular-nums text-[#8A94A3]">
                        {formatTimecode(loopRange[1])}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Dynamic 4, 6, 8, or 10 Interactive Stem Tracks */}
              <div className="divide-y divide-white/[0.06]">
                {track.activeStems.map((id) => {
                  const stemPeaks = track.peaks[id];
                  if (!stemPeaks) return null;
                  return (
                    <StemTrackRow
                      key={id}
                      stem={stemControls[id]}
                      peaks={stemPeaks}
                      duration={track.duration}
                      currentTime={currentTime}
                      level={stemLevels[id]}
                      anySolo={anySolo}
                      isSelectedForFx={selectedFxTarget === id}
                      isExporting={exportingTarget === id}
                      loopRange={loopEnabled ? loopRange : null}
                      onVolumeChange={handleVolumeChange}
                      onToggleMute={handleToggleMute}
                      onToggleSolo={handleToggleSolo}
                      onToggleEq={handleToggleStemEq}
                      onToggleComp={handleToggleStemComp}
                      onToggleFx={handleToggleStemFx}
                      onSelectFx={(stemId) => {
                        setSelectedFxTarget(stemId);
                        setShowInspector(true);
                        if (inspectorTab === 'export') {
                          setInspectorTab('eq');
                        }
                      }}
                      onDownloadStem={(stemId) => void handleExport(stemId)}
                      onSeek={handleSeek}
                    />
                  );
                })}
              </div>

              {/* Dedicated Synchronized Click Track Channel Strip (On-Demand from Isolated Drums) */}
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
                duration={track.duration}
                currentTime={currentTime}
                level={clickLevel}
                isExporting={exportingTarget === 'click'}
                loopRange={loopEnabled ? loopRange : null}
                onGenerateFromDrums={() => void generateClickFromDrums(true)}
                onUpdate={handleUpdateClick}
                onAlignDownbeatHere={handleAlignDownbeatHere}
                onDownloadClick={() => void handleExport('click')}
                onSeek={handleSeek}
              />
            </section>

            {/* Right Docked Studio Inspector (EQ | Compressore | FX & Pitch | Esporta) */}
            {showInspector && (
              <aside
                aria-label="Ispettore Effetti ed Esportazione"
                className="flex w-full shrink-0 flex-col border-t border-white/[0.08] bg-[#12151B] lg:h-full lg:w-[460px] lg:overflow-hidden lg:border-t-0 lg:border-l xl:w-[510px] 2xl:w-[550px]"
              >
                {/* Pinned Inspector Tabs */}
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0F1217] px-3 py-2">
                  <div
                    role="tablist"
                    aria-label="Sezioni ispettore studio"
                    className="flex items-center gap-1 rounded-md bg-[#0A0C10] p-0.5"
                  >
                    {(
                      [
                        { id: 'eq', label: 'EQ 6 Bande' },
                        { id: 'comp', label: 'Compressore' },
                        { id: 'fx', label: 'FX & Pitch' },
                        { id: 'export', label: 'Esporta WAV' },
                      ] as const
                    ).map((tab) => {
                      const active = inspectorTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setInspectorTab(tab.id)}
                          className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                            active
                              ? 'bg-[#22262E] text-white'
                              : 'text-[#8A94A3] hover:text-white'
                          }`}
                        >
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowInspector(false)}
                    title="Chiudi pannello ispettore"
                    aria-label="Chiudi pannello ispettore"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#8A94A3] transition-colors hover:bg-white/[0.06] hover:text-white shrink-0"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* Independently Scrollable Inspector Content */}
                <div className="flex-1 min-h-0 overflow-y-auto p-3.5 lg:p-4">
                  {inspectorTab === 'export' ? (
                    <ExportPanel
                      docked
                      trackTitle={track.title}
                      sampleRate={track.sampleRate}
                      activeStems={track.activeStems}
                      clickSettings={clickSettings}
                      clickGenerated={clickGenerated}
                      includeFx={includeFxInExport}
                      exportingTarget={exportingTarget}
                      stemControls={stemControls}
                      onToggleIncludeFx={setIncludeFxInExport}
                      onExport={(target) => void handleExport(target)}
                    />
                  ) : (
                    <EffectsRack
                      docked
                      activeTab={inspectorTab}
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
              </aside>
            )}
          </div>
        </main>
      ) : (
        /* Empty Import Workspace (No Track Loaded Yet) */
        <>
          <main
            id="studio"
            className="mx-auto flex w-full max-w-[1320px] flex-1 flex-col gap-6 px-4 py-6 sm:px-6"
          >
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
              hasActiveTrack={false}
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
              ensureAudioContext={() => engine.ensureContext()}
              onProcessAudioFile={(file, meta) => void handleProcessAudioFile(file, meta)}
              onProcessArrayBuffer={(buf, meta) => void processArrayBuffer(buf, meta)}
              onProcessAudioBuffer={(audioBuf, meta) =>
                void processAudioBuffer(audioBuf, meta)
              }
              fileInputRef={fileInputRef}
            />

            {pendingTrimSource && (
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
            )}

            <section
              aria-label="Nessuna traccia caricata"
              className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.1] bg-[#14171C]/60 px-6 py-12 text-center"
            >
              <h2 className="text-base font-semibold text-[#F3F5F7]">
                Nessun brano caricato nel mixer
              </h2>
              <p className="mt-1.5 max-w-xl text-sm text-[#8A94A3]">
                Carica un file audio o registra una scheda per aprire la vista DAW a schermo intero con tracce multitraccia, ispettore EQ/Compressore/FX laterale e metronomo sincronizzato dalla batteria.
              </p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="mt-5 rounded-lg bg-[#E85D2A] px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E85D2A]"
              >
                Carica file audio
              </button>
            </section>

            <section
              id="dettagli"
              className="grid grid-cols-1 gap-6 border-t border-white/[0.07] pt-6 md:grid-cols-3"
            >
              <div>
                <h3 className="text-sm font-semibold text-[#F3F5F7]">
                  Pipeline a Cascata UVR + BS-RoFormer (4→10 Stem)
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-[#8A94A3]">
                  Di default separa in 4 stem con pipeline sequenziale stile MVSEP/UVR5 e cache OPFS/locale per espandere rapidamente a 6, 8 o 10 stem senza ricaricare l’audio.
                </p>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[#F3F5F7]">
                  EQ 6 Bande, Compressore &amp; Pitch Shifter
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-[#8A94A3]">
                  Motore Web Audio sincronizzato al campione con EQ parametrico 6 bande e compressore dinamico con GR meter per ogni canale, pitch ±12 semitoni / 432 Hz e riverbero Convolver stereo.
                </p>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[#F3F5F7]">
                  Pronto per GitHub Pages
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-[#8A94A3]">
                  Nessun backend remoto: i file restano sul tuo dispositivo e il rendering WAV offline di ogni stem, click o mix completo gira con OfflineAudioContext.
                </p>
              </div>
            </section>
          </main>

          <footer className="mt-6 border-t border-white/[0.06] py-4">
            <div className="mx-auto flex max-w-[1320px] flex-wrap items-center justify-between gap-4 px-4 text-xs text-[#64748B] sm:px-6">
              <span>StemForge · Web Audio API Studio</span>
              <span>100% lato client · Compatibile con GitHub Pages</span>
            </div>
          </footer>
        </>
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
