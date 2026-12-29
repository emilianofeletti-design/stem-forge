import { useCallback, useEffect, useRef, useState } from 'react';
import {
  EQ_PRESETS,
  STEM_ORDER,
  createDefaultEq,
  createInitialMasterFx,
  createInitialStemControls,
  type EQBand,
  type MasterEffectsState,
  type MixPreset,
  type SeparatedTrack,
  type SeparationProgress,
  type StemControlState,
  type StemId,
} from './types/audio';
import { StemAudioEngine } from './audio/audioEngine';
import { separateAudioBuffer } from './audio/stemSeparator';
import { renderAndDownloadWav } from './audio/wavExporter';
import { SourceInputPanel } from './components/SourceInputPanel';
import { TransportBar, formatTimecode } from './components/TransportBar';
import { WaveformCanvas } from './components/WaveformCanvas';
import { StemTrackRow } from './components/StemTrackRow';
import { EffectsRack } from './components/EffectsRack';
import { ExportPanel } from './components/ExportPanel';

const ZERO_LEVELS: Record<StemId, number> = {
  vocals: 0,
  drums: 0,
  bass: 0,
  other: 0,
};

export default function App() {
  const engineRef = useRef<StemAudioEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new StemAudioEngine();
  }
  const engine = engineRef.current;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [track, setTrack] = useState<SeparatedTrack | null>(null);
  const [stemControls, setStemControls] = useState<Record<StemId, StemControlState>>(
    () => createInitialStemControls()
  );
  const [masterFx, setMasterFx] = useState<MasterEffectsState>(() =>
    createInitialMasterFx()
  );
  const [selectedFxTarget, setSelectedFxTarget] = useState<'master' | StemId>('master');
  const [activePresetId, setActivePresetId] = useState<string | null>('original');

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [stemLevels, setStemLevels] = useState<Record<StemId, number>>(ZERO_LEVELS);
  const [masterLevel, setMasterLevel] = useState(0);

  const [loopEnabled, setLoopEnabled] = useState(false);
  const [loopRange, setLoopRange] = useState<[number, number]>([0, 8]);

  const [separationProgress, setSeparationProgress] =
    useState<SeparationProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [includeFxInExport, setIncludeFxInExport] = useState(true);
  const [exportingTarget, setExportingTarget] = useState<'mix' | StemId | null>(null);

  // Sync audio graph whenever controls or master FX change
  useEffect(() => {
    engine.applyStemControls(stemControls);
  }, [engine, stemControls]);

  useEffect(() => {
    engine.applyMasterFx(masterFx);
  }, [engine, masterFx]);

  // Clean up audio engine on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      engine.dispose();
    };
  }, [engine]);

  // Real-time playback animation loop (playhead + meters + loop A-B enforcement)
  useEffect(() => {
    if (!isPlaying || !track) {
      setStemLevels(ZERO_LEVELS);
      setMasterLevel(0);
      return;
    }

    let rafId = 0;
    const tick = () => {
      const t = engine.getCurrentTime();
      if (loopEnabled && t >= loopRange[1] - 0.03) {
        engine.seek(loopRange[0]);
        setCurrentTime(loopRange[0]);
      } else if (t >= track.duration - 0.03) {
        engine.pause();
        engine.seek(0);
        setIsPlaying(false);
        setCurrentTime(0);
        return;
      } else {
        setCurrentTime(t);
      }

      setStemLevels(engine.getStemLevels());
      setMasterLevel(engine.getMasterLevel());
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

    if (engine.getIsPlaying()) {
      engine.pause();
      setIsPlaying(false);
    } else {
      engine.play();
      setIsPlaying(true);
    }
  }, [track, engine, stemControls, masterFx]);

  const handleSeek = useCallback(
    (seconds: number) => {
      if (!track) return;
      const clamped = Math.max(0, Math.min(track.duration, seconds));
      engine.seek(clamped);
      setCurrentTime(clamped);
    },
    [track, engine]
  );

  // Decode & separate any uploaded file or captured audio buffer
  const processArrayBuffer = useCallback(
    async (
      rawBytes: ArrayBuffer,
      meta: {
        title: string;
        artist: string;
        sourceType: 'youtube' | 'file' | 'capture';
        sourceUrl?: string;
        thumbnailUrl?: string;
      }
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      engine.pause();
      setIsPlaying(false);
      setErrorMessage(null);
      setSeparationProgress({
        stage: 'decoding',
        label: 'Decodifica flusso audio con Web Audio API...',
        percent: 6,
      });

      try {
        const ctx = engine.ensureContext();
        // Copy buffer because decodeAudioData detaches its input ArrayBuffer
        const decoded = await ctx.decodeAudioData(rawBytes.slice(0));

        const separated = await separateAudioBuffer(decoded, ctx, {
          title: meta.title,
          artist: meta.artist,
          sourceType: meta.sourceType,
          sourceUrl: meta.sourceUrl,
          thumbnailUrl: meta.thumbnailUrl,
          onProgress: (p) => setSeparationProgress(p),
          signal: controller.signal,
        });

        const freshStems = createInitialStemControls();
        const freshMaster = createInitialMasterFx();
        engine.loadTrack(separated);
        engine.applyStemControls(freshStems);
        engine.applyMasterFx(freshMaster);

        setTrack(separated);
        setStemControls(freshStems);
        setMasterFx(freshMaster);
        setActivePresetId('original');
        setCurrentTime(0);
        setLoopEnabled(false);
        setLoopRange([0, Math.min(12, separated.duration * 0.4)]);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          // User cancelled
        } else {
          setErrorMessage(
            'Impossibile decodificare il file audio. Verifica che sia un formato valido (MP3, WAV, OGG, M4A, FLAC).'
          );
        }
      } finally {
        setSeparationProgress(null);
      }
    },
    [engine]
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
        await processArrayBuffer(bytes, {
          title: cleanTitle,
          artist: meta?.artist || 'File Audio Locale',
          sourceType: meta?.sourceType || 'file',
          sourceUrl: meta?.sourceUrl,
          thumbnailUrl: meta?.thumbnailUrl,
        });
      } catch {
        setErrorMessage('Errore nella lettura del file selezionato.');
      }
    },
    [processArrayBuffer]
  );

  // Keyboard shortcuts (Space = Play/Pause, 1-4 Mute, Shift+1-4 Solo, Left/Right = Seek)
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
      } else if (e.code === 'ArrowRight' && track) {
        e.preventDefault();
        handleSeek(currentTime + 5);
      } else if (e.code === 'ArrowLeft' && track) {
        e.preventDefault();
        handleSeek(currentTime - 5);
      } else if (['1', '2', '3', '4'].includes(e.key)) {
        const stemId = STEM_ORDER[Number(e.key) - 1];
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
  }, [handleTogglePlay, handleSeek, currentTime, track]);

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
      [id]: { ...prev[id], reverbSend },
    }));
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
      for (const id of STEM_ORDER) {
        const vol = preset.stemVolumes[id];
        next[id] = {
          ...prev[id],
          volume: vol > 0 ? vol : 1,
          muted: vol === 0,
          solo: false,
          reverbSend: preset.stemReverb[id],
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

  const handleExport = async (target: 'mix' | StemId) => {
    if (!track || exportingTarget) return;
    setExportingTarget(target);
    try {
      await renderAndDownloadWav({
        track,
        stemControls,
        masterFx,
        mode: target,
        includeFx: includeFxInExport,
      });
    } catch {
      setErrorMessage('Errore durante il rendering WAV. Riprova.');
    } finally {
      setExportingTarget(null);
    }
  };

  const anySolo = STEM_ORDER.some((id) => stemControls[id].solo);

  return (
    <div className="min-h-screen bg-[#0D0F12] text-[#F1F3F5]">
      {/* Strictly 3-Zone Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-white/[0.07] bg-[#0D0F12]/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-[1400px] items-center justify-between gap-8 px-4 py-3.5 sm:px-6 lg:px-8">
          <a
            href="#studio"
            className="font-display text-lg font-bold tracking-tight text-[#F8FAFC] whitespace-nowrap shrink-0"
          >
            StemForge
          </a>

          <nav
            aria-label="Navigazione principale"
            className="hidden items-center gap-7 text-sm font-medium text-[#94A3B8] md:flex"
          >
            <a
              href="#studio"
              className="transition-colors hover:text-white whitespace-nowrap shrink-0"
            >
              Studio
            </a>
            <a
              href="#effetti"
              className="transition-colors hover:text-white whitespace-nowrap shrink-0"
            >
              Effetti
            </a>
            <a
              href="#esporta"
              className="transition-colors hover:text-white whitespace-nowrap shrink-0"
            >
              Esporta
            </a>
            <a
              href="#dettagli"
              className="transition-colors hover:text-white whitespace-nowrap shrink-0"
            >
              Come funziona
            </a>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded-lg bg-[#E85D2A] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E85D2A]"
            >
              Carica file
            </button>
          </div>
        </div>
      </header>

      {/* Main Studio Workspace */}
      <main
        id="studio"
        className="mx-auto flex max-w-[1400px] flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8"
      >
        {/* Source Input Hub: YouTube / File */}
        <SourceInputPanel
          separationProgress={separationProgress}
          errorMessage={errorMessage}
          onDismissError={() => setErrorMessage(null)}
          onCancelSeparation={() => {
            abortRef.current?.abort();
            setSeparationProgress(null);
          }}
          onProcessAudioFile={(file, meta) => void handleProcessAudioFile(file, meta)}
          onProcessArrayBuffer={(buf, meta) => void processArrayBuffer(buf, meta)}
          fileInputRef={fileInputRef}
        />

        {/* Multi-Track Mixer & Interactive Waveforms */}
        {track ? (
          <section
            aria-label="Mixer tracce separate"
            className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#14171C]"
          >
            {/* Active Track Header Metadata (Zero-Pill Clean Typography) */}
            <div className="flex flex-col gap-2 border-b border-white/[0.07] bg-[#111419] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <div className="min-w-0">
                <h2 className="truncate text-base font-semibold text-[#F8FAFC]">
                  {track.title}
                </h2>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#8A94A3]">
                  <span>{track.artist}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {formatTimecode(track.duration)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {(track.sampleRate / 1000).toFixed(1)} kHz Stereo
                  </span>
                  {track.bpm && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{track.bpm} BPM</span>
                    </>
                  )}
                </div>
              </div>

              <div className="hidden text-xs text-[#7E8898] lg:block">
                Spazio: Play/Pausa · Tasti 1–4: Mute · Shift+1–4: Solo · ←/→: ±5s
              </div>
            </div>

            {/* Transport & Quick Presets */}
            <TransportBar
              isPlaying={isPlaying}
              currentTime={currentTime}
              duration={track.duration}
              masterVolume={masterFx.volume}
              masterLevel={masterLevel}
              playbackRate={masterFx.playbackRate}
              pitchSemitones={masterFx.pitchSemitones}
              loopEnabled={loopEnabled}
              activePresetId={activePresetId}
              onTogglePlay={handleTogglePlay}
              onRestart={() => handleSeek(0)}
              onSkipBack={() => handleSeek(currentTime - 5)}
              onToggleLoop={() => setLoopEnabled((v) => !v)}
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

            {/* Master Overview Timeline + Optional Loop A-B Sliders */}
            <div className="border-b border-white/[0.08] bg-[#101317] px-4 py-3 sm:px-5">
              <div className="mb-1.5 flex items-center justify-between text-[11px] text-[#7E8898]">
                <span>Timeline Master · Clicca o trascina per controllo preciso</span>
                <span className="font-mono tabular-nums">
                  {formatTimecode(currentTime)} / {formatTimecode(track.duration)}
                </span>
              </div>

              <WaveformCanvas
                peaks={track.masterPeaks}
                duration={track.duration}
                currentTime={currentTime}
                color="#E2E8F0"
                height={38}
                loopRange={loopEnabled ? loopRange : null}
                onSeek={handleSeek}
                ariaLabel="Timeline master interattiva"
              />

              {loopEnabled && (
                <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="flex items-center gap-3 text-xs">
                    <span className="w-16 font-medium text-[#CBD5E1]">Inizio A</span>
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
                    <span className="w-14 text-right font-mono tabular-nums text-[#8A94A3]">
                      {formatTimecode(loopRange[0])}
                    </span>
                  </div>

                  <div className="flex items-center gap-3 text-xs">
                    <span className="w-16 font-medium text-[#CBD5E1]">Fine B</span>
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
                    <span className="w-14 text-right font-mono tabular-nums text-[#8A94A3]">
                      {formatTimecode(loopRange[1])}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* 4 Interactive Stem Tracks */}
            <div className="divide-y divide-white/[0.06]">
              {STEM_ORDER.map((id) => (
                <StemTrackRow
                  key={id}
                  stem={stemControls[id]}
                  peaks={track.peaks[id]}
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
                  onSelectFx={(stemId) => {
                    setSelectedFxTarget(stemId);
                    document
                      .getElementById('effetti')
                      ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                  }}
                  onDownloadStem={(stemId) => void handleExport(stemId)}
                  onSeek={handleSeek}
                />
              ))}
            </div>
          </section>
        ) : (
          <section
            aria-label="Nessuna traccia caricata"
            className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.1] bg-[#14171C]/60 px-6 py-14 text-center"
          >
            <h2 className="text-base font-semibold text-[#F3F5F7]">
              Nessun brano caricato nel mixer
            </h2>
            <p className="mt-1.5 max-w-md text-sm text-[#8A94A3]">
              Incolla un link YouTube qui sopra oppure carica un file audio dal dispositivo per separare Voce, Batteria, Basso e Strumenti con forme d’onda interattive.
            </p>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="mt-5 rounded-lg bg-[#E85D2A] px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E85D2A]"
            >
              Carica file audio
            </button>
          </section>
        )}

        {/* Customizable Audio Effects Rack (Pro 6-Band Parametric EQ + Pitch + Reverb) */}
        <EffectsRack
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
          onUpdateStemPan={handleUpdateStemPan}
          onUpdateStemReverbSend={handleUpdateStemReverbSend}
          onUpdateReverb={handleUpdateReverb}
          onUpdatePitch={(patch) =>
            setMasterFx((prev) => ({ ...prev, ...patch }))
          }
        />

        {/* Single-Stem & Full Mix WAV Exporter */}
        {track && (
          <ExportPanel
            trackTitle={track.title}
            sampleRate={track.sampleRate}
            includeFx={includeFxInExport}
            exportingTarget={exportingTarget}
            stemControls={stemControls}
            onToggleIncludeFx={setIncludeFxInExport}
            onExport={(target) => void handleExport(target)}
          />
        )}

        {/* Concise Technical Architecture Overview (GitHub Pages & Web Audio) */}
        <section
          id="dettagli"
          className="grid grid-cols-1 gap-6 border-t border-white/[0.07] pt-6 md:grid-cols-3"
        >
          <div>
            <h3 className="text-sm font-semibold text-[#F3F5F7]">
              Separazione spettrale nel browser
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-[#8A94A3]">
              Ogni brano importato viene analizzato con trasformata STFT a 2048 campioni, filtraggio armonico-percussivo (HPSS), decomposizione Mid/Side e maschere morbide Wiener in modo che la somma delle 4 tracce resti fedele al mix originale.
            </p>
          </div>
          <div>
            <h3 className="text-sm font-semibold text-[#F3F5F7]">
              Motore Web Audio a latenza minima
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-[#8A94A3]">
              Tutte le tracce sono sincronizzate al campione tramite AudioContext nativo, con equalizzatore a 3 bande per canale, panoramica stereo, riverbero Convolver procedurale e limitatore dinamico sul master.
            </p>
          </div>
          <div>
            <h3 className="text-sm font-semibold text-[#F3F5F7]">
              Pronto per GitHub Pages
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-[#8A94A3]">
              Nessun backend obbligatorio e percorsi relativi già configurati. I file audio non lasciano mai il dispositivo dell’utente e il rendering WAV viene eseguito offline con OfflineAudioContext.
            </p>
          </div>
        </section>
      </main>

      <footer className="mt-8 border-t border-white/[0.06] py-5">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-4 px-4 text-xs text-[#64748B] sm:px-6 lg:px-8">
          <span>StemForge · Web Audio API Studio</span>
          <span>100% lato client · Compatibile con GitHub Pages</span>
        </div>
      </footer>
    </div>
  );
}
