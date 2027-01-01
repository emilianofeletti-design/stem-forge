import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Columns2,
  Download,
  Edit3,
  FileMusic,
  FileText,
  Grid3X3,
  Loader2,
  Maximize2,
  Mic,
  Minimize2,
  Music2,
  PenTool,
  Printer,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ClickSettings,
  SeparatedTrack,
  StemControlState,
  StemId,
  TimeSignature,
} from '../types/audio';
import {
  DRUM_PIECE_META,
  FRETBOARD_ZONE_OPTIONS,
  GUITAR_TUNINGS,
  STEREO_FOCUS_OPTIONS,
  TRANSCRIPTION_PROFILE_OPTIONS,
  defaultTuningForInstrument,
  midiToNoteName,
  stemIdToInstrument,
  type DrumPiece,
  type FretboardZone,
  type GuitarTuningId,
  type LyricWord,
  type QuantizeGrid,
  type ScoreViewMode,
  type StereoFocusMode,
  type TranscribedNote,
  type TranscribedTrackData,
  type TranscriptionProgress,
  type TranscriptionStyleProfile,
} from '../types/transcription';
import {
  assignErgonomicTabPositions,
  filterNotesBySensitivity,
  moveNoteToAdjacentString,
  transcribeStemToTrack,
  transcribeWithLocalDettato,
} from '../audio/musicTranscriber';
import {
  DEFAULT_LOCAL_SERVER_URL,
  transcribeLyricsOnLocalServer,
  type RemoteServerHealth,
} from '../audio/remoteBackend';
import {
  detectUserOs,
  downloadStandaloneLocalInstaller,
} from '../audio/localLauncher';
import {
  transcribeVocalsToLyrics,
  type WhisperModelChoice,
} from '../audio/lyricsTranscriber';
import {
  detectMusicalKey,
  quantizeTrackToMeasures,
} from '../audio/scoreQuantizer';
import {
  exportLyricsToLrc,
  exportTracksToMidi,
  exportTracksToMusicXml,
  groupLyricsIntoLines,
} from '../audio/scoreExporter';
import { VexScoreCanvas } from './VexScoreCanvas';
import { ScoreQuickEditor } from './ScoreQuickEditor';
import { playDrumPiecePreview, playMidiNotePreview } from '../audio/notePreviewSynth';

type StudioWorkspaceLayout = 'split' | 'editor' | 'score';
type TranscriptionEngineChoice = 'yourmt3' | 'dettato' | 'browser';

interface TranscriptionStudioProps {
  track: SeparatedTrack;
  stemControls: Record<StemId, StemControlState>;
  clickSettings: ClickSettings;
  clickGenerated?: boolean;
  trackedBeats?: number[];
  currentTime: number;
  isPlaying: boolean;
  ensureAudioContext: () => AudioContext;
  onSeek: (sec: number) => void;
  onEnsureBeatGrid?: () => Promise<void>;
  onUpdateClickSettings?: (patch: Partial<ClickSettings>) => void;
  isMaximized?: boolean;
  onToggleMaximized?: () => void;
  serverUrl?: string;
  serverHealth?: RemoteServerHealth | null;
}

const WHISPER_LANGUAGES = [
  { id: 'auto', label: 'Auto' },
  { id: 'italian', label: 'Italiano' },
  { id: 'english', label: 'Inglese' },
  { id: 'spanish', label: 'Spagnolo' },
  { id: 'french', label: 'Francese' },
  { id: 'german', label: 'Tedesco' },
];

const TIME_SIGNATURES: TimeSignature[] = ['4/4', '3/4', '6/8', '2/4', '5/4', '7/8'];

export const TranscriptionStudio: React.FC<TranscriptionStudioProps> = ({
  track,
  stemControls,
  clickSettings,
  clickGenerated = false,
  trackedBeats = [],
  currentTime,
  isPlaying,
  ensureAudioContext,
  onSeek,
  onEnsureBeatGrid,
  onUpdateClickSettings,
  isMaximized = false,
  onToggleMaximized,
  serverUrl = DEFAULT_LOCAL_SERVER_URL,
  serverHealth = null,
}) => {
  const [selectedTarget, setSelectedTarget] = useState<StemId | 'all'>(() =>
    track.activeStems.includes('guitarLead')
      ? 'guitarLead'
      : track.activeStems.includes('guitar')
        ? 'guitar'
        : track.activeStems.includes('vocals')
          ? 'vocals'
          : track.activeStems[0] ?? 'all'
  );
  const [viewedTrackId, setViewedTrackId] = useState<string>('');
  const [transcribedTracks, setTranscribedTracks] = useState<
    Record<string, TranscribedTrackData>
  >({});
  const [undoStack, setUndoStack] = useState<Record<string, TranscribedNote[][]>>({});

  const [lyrics, setLyrics] = useState<LyricWord[]>([]);
  const [lyricsLang, setLyricsLang] = useState<string>('auto');
  const [whisperModel, setWhisperModel] = useState<WhisperModelChoice>('tiny');
  const [editingLyrics, setEditingLyrics] = useState(false);

  const [quantize, setQuantize] = useState<QuantizeGrid>(16);
  const [sensitivity, setSensitivity] = useState<number>(0.55);
  const [styleProfile, setStyleProfile] = useState<TranscriptionStyleProfile>('auto');
  const [stereoFocus, setStereoFocus] = useState<StereoFocusMode>('full');
  const [fretboardZone, setFretboardZone] = useState<FretboardZone>('auto');
  const [viewMode, setViewMode] = useState<ScoreViewMode>('both');
  const [workspaceLayout, setWorkspaceLayout] = useState<StudioWorkspaceLayout>('split');
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [localExpanded, setLocalExpanded] = useState(false);
  const [engineChoice, setEngineChoice] = useState<TranscriptionEngineChoice>(() =>
    serverHealth?.ok && serverHealth?.yourmt3Ready
      ? 'yourmt3'
      : serverHealth?.ok && (serverHealth?.dettatoReady || serverHealth?.transcriptionReady)
        ? 'dettato'
        : 'browser'
  );
  const userTouchedEngineRef = useRef(false);

  const [progress, setProgress] = useState<TranscriptionProgress | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const yourmt3Available = Boolean(serverHealth?.ok && serverHealth?.yourmt3Ready);
  const dettatoAvailable = Boolean(
    serverHealth?.ok &&
      (serverHealth?.dettatoReady ||
        (serverHealth?.transcriptionReady && !serverHealth?.yourmt3Ready))
  );
  const anyLocalTxAvailable = yourmt3Available || dettatoAvailable;
  const lyricsServerReady = Boolean(serverHealth?.ok && serverHealth?.lyricsReady);
  const localServerNeedsProUpdate = Boolean(
    serverHealth?.ok &&
      (!serverHealth?.yourmt3Ready ||
        !serverHealth?.lyricsReady ||
        !serverHealth?.guitarSplitReady)
  );
  const activeEngine: TranscriptionEngineChoice =
    engineChoice === 'yourmt3' && yourmt3Available
      ? 'yourmt3'
      : engineChoice === 'dettato' && dettatoAvailable
        ? 'dettato'
        : engineChoice !== 'browser' && yourmt3Available
          ? 'yourmt3'
          : engineChoice !== 'browser' && dettatoAvailable
            ? 'dettato'
            : 'browser';

  useEffect(() => {
    if (!userTouchedEngineRef.current) {
      if (yourmt3Available) setEngineChoice('yourmt3');
      else if (dettatoAvailable) setEngineChoice('dettato');
    }
  }, [yourmt3Available, dettatoAvailable]);

  const isExpanded = onToggleMaximized ? false : localExpanded;

  // Reset transcription session cleanly whenever a new song is loaded
  useEffect(() => {
    abortRef.current?.abort();
    setTranscribedTracks({});
    setUndoStack({});
    setLyrics([]);
    setSelectedNoteId(null);
    setViewedTrackId('');
    setProgress(null);
    setStatusError(null);
  }, [track.id]);

  // Close local fullscreen overlay on Esc (when not controlled by parent App.tsx)
  useEffect(() => {
    if (!localExpanded || onToggleMaximized) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLocalExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [localExpanded, onToggleMaximized]);

  const activeTrackData: TranscribedTrackData | null =
    (viewedTrackId && transcribedTracks[viewedTrackId]) ||
    (selectedTarget !== 'all' && transcribedTracks[selectedTarget]) ||
    Object.values(transcribedTracks)[0] ||
    null;

  const activeBpm = clickSettings.bpm || track.bpm || 120;

  const measures = useMemo(() => {
    if (!activeTrackData) return [];
    return quantizeTrackToMeasures({
      notes: activeTrackData.notes,
      lyrics: activeTrackData.instrument === 'vocals' ? lyrics : [],
      durationSec: track.duration,
      bpm: activeBpm,
      timeSignature: clickSettings.timeSignature,
      beatOffsetSec: clickSettings.beatOffsetSec || track.beatOffset || 0,
      trackedBeats,
      quantize,
    });
  }, [
    activeTrackData,
    lyrics,
    track.duration,
    track.beatOffset,
    activeBpm,
    clickSettings.timeSignature,
    clickSettings.beatOffsetSec,
    trackedBeats,
    quantize,
  ]);

  const detectedKey = useMemo(() => {
    if (!activeTrackData || activeTrackData.instrument === 'drums') return null;
    return detectMusicalKey(activeTrackData.notes);
  }, [activeTrackData]);

  const selectedNote = useMemo(() => {
    if (!activeTrackData || !selectedNoteId) return null;
    return activeTrackData.notes.find((n) => n.id === selectedNoteId) ?? null;
  }, [activeTrackData, selectedNoteId]);

  const lyricLines = useMemo(() => groupLyricsIntoLines(lyrics), [lyrics]);
  const activeLyricLineIdx = useMemo(() => {
    if (lyricLines.length === 0) return -1;
    return lyricLines.findIndex(
      (line, idx) =>
        currentTime >= line.startSec - 0.15 &&
        (currentTime <= line.endSec + 0.5 ||
          (idx + 1 < lyricLines.length && currentTime < lyricLines[idx + 1].startSec - 0.15))
    );
  }, [lyricLines, currentTime]);

  const activeLyricRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledLyricLineRef = useRef<number>(-1);
  useEffect(() => {
    if (!isPlaying || editingLyrics || activeLyricLineIdx < 0) return;
    if (activeLyricLineIdx === lastScrolledLyricLineRef.current) return;
    lastScrolledLyricLineRef.current = activeLyricLineIdx;
    activeLyricRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [isPlaying, editingLyrics, activeLyricLineIdx]);

  const pushUndoSnapshot = (trackKey: string, prevNotes: TranscribedNote[]) => {
    setUndoStack((prev) => ({
      ...prev,
      [trackKey]: [...(prev[trackKey] ?? []).slice(-19), prevNotes],
    }));
  };

  const handleUndo = () => {
    if (!activeTrackData) return;
    const stack = undoStack[activeTrackData.id];
    if (!stack || stack.length === 0) return;
    const previousNotes = stack[stack.length - 1];
    setUndoStack((prev) => ({
      ...prev,
      [activeTrackData.id]: stack.slice(0, -1),
    }));
    setTranscribedTracks((prev) => ({
      ...prev,
      [activeTrackData.id]: {
        ...prev[activeTrackData.id],
        notes: previousNotes,
      },
    }));
  };

  const mutateActiveNotes = (updater: (notes: TranscribedNote[]) => TranscribedNote[]) => {
    if (!activeTrackData) return;
    pushUndoSnapshot(activeTrackData.id, activeTrackData.notes);
    setTranscribedTracks((prev) => ({
      ...prev,
      [activeTrackData.id]: {
        ...prev[activeTrackData.id],
        notes: updater(prev[activeTrackData.id].notes),
      },
    }));
  };

  const previewSelectedAudio = (midi: number, drumPiece?: DrumPiece) => {
    if (!activeTrackData) return;
    const ctx = ensureAudioContext();
    if (activeTrackData.instrument === 'drums' || drumPiece) {
      playDrumPiecePreview(ctx, drumPiece ?? 'snare');
    } else {
      playMidiNotePreview(ctx, midi, activeTrackData.instrument);
    }
  };

  const handleUpdateSelectedNote = (updater: (n: TranscribedNote) => TranscribedNote) => {
    if (!selectedNoteId) return;
    mutateActiveNotes((notes) =>
      notes.map((n) => (n.id === selectedNoteId ? updater(n) : n))
    );
  };

  const handleDeleteSelectedNote = () => {
    if (!selectedNoteId) return;
    mutateActiveNotes((notes) => notes.filter((n) => n.id !== selectedNoteId));
    setSelectedNoteId(null);
  };

  const handleCreateBlankTrack = () => {
    const stemId: StemId =
      selectedTarget === 'all' ? track.activeStems[0] ?? 'guitar' : selectedTarget;
    const ctrl = stemControls[stemId];
    const instrument = stemIdToInstrument(stemId);
    const blank: TranscribedTrackData = {
      id: stemId,
      label: ctrl?.label ?? stemId,
      color: ctrl?.color ?? '#E85D2A',
      instrument,
      engineUsed: 'manual',
      tuningId: defaultTuningForInstrument(instrument),
      notes: [],
      rawCandidateNotes: [],
    };
    setTranscribedTracks((prev) => ({ ...prev, [blank.id]: blank }));
    setViewedTrackId(blank.id);
    setSelectedNoteId(null);
    setWorkspaceLayout('split');
  };

  const handleSensitivityChange = (nextSens: number) => {
    setSensitivity(nextSens);
    setTranscribedTracks((prev) => {
      const next: Record<string, TranscribedTrackData> = {};
      for (const [k, td] of Object.entries(prev)) {
        next[k] =
          td.rawCandidateNotes.length === 0
            ? td
            : {
                ...td,
                notes: filterNotesBySensitivity(
                  td.rawCandidateNotes,
                  nextSens,
                  td.instrument,
                  td.tuningId,
                  td.fretboardZone ?? fretboardZone
                ),
              };
      }
      return next;
    });
    setSelectedNoteId(null);
  };

  const handleChangeTuning = (nextTuning: GuitarTuningId) => {
    if (!activeTrackData) return;
    pushUndoSnapshot(activeTrackData.id, activeTrackData.notes);
    setTranscribedTracks((prev) => ({
      ...prev,
      [activeTrackData.id]: {
        ...prev[activeTrackData.id],
        tuningId: nextTuning,
        notes: assignErgonomicTabPositions(
          prev[activeTrackData.id].notes,
          nextTuning,
          prev[activeTrackData.id].fretboardZone ?? fretboardZone
        ),
      },
    }));
  };

  const handleChangeFretboardZone = (nextZone: FretboardZone) => {
    setFretboardZone(nextZone);
    if (!activeTrackData) return;
    pushUndoSnapshot(activeTrackData.id, activeTrackData.notes);
    setTranscribedTracks((prev) => ({
      ...prev,
      [activeTrackData.id]: {
        ...prev[activeTrackData.id],
        fretboardZone: nextZone,
        notes: assignErgonomicTabPositions(
          prev[activeTrackData.id].notes,
          prev[activeTrackData.id].tuningId,
          nextZone
        ),
      },
    }));
  };

  const handleTranscribe = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setStatusError(null);

    try {
      // Auto-detect real song BPM & beat offset from drums first so measures lock cleanly onto the groove!
      if (!clickGenerated && onEnsureBeatGrid) {
        setProgress({
          label: 'Rilevamento BPM reale e griglia battute dalla batteria...',
          percent: 3,
        });
        await onEnsureBeatGrid();
      }

      const ctx = ensureAudioContext();

      if (activeEngine === 'yourmt3' || activeEngine === 'dettato') {
        const targetId: StemId | 'mix' = selectedTarget === 'all' ? 'mix' : selectedTarget;
        const ctrl = targetId === 'mix' ? null : stemControls[targetId];
        const stemLabel = targetId === 'mix' ? 'Brano Intero' : ctrl?.label ?? targetId;

        const localTracks = await transcribeWithLocalDettato({
          track,
          targetId,
          label: stemLabel,
          color: ctrl?.color ?? '#E85D2A',
          ctx,
          serverUrl,
          localEngine: activeEngine,
          sensitivity,
          styleProfile,
          stereoFocus,
          fretboardZone,
          signal: controller.signal,
          onProgress: (p) => setProgress(p),
        });

        setTranscribedTracks((prev) => {
          const next = { ...prev };
          for (const td of localTracks) {
            next[td.id] = td;
          }
          return next;
        });
        if (localTracks.length > 0) {
          setViewedTrackId(localTracks[0].id);
        }
        setSelectedNoteId(null);
        return;
      }

      const targets: StemId[] =
        selectedTarget === 'all' ? track.activeStems : [selectedTarget];

      let lastCreatedId = '';

      for (let i = 0; i < targets.length; i++) {
        const stemId = targets[i];
        const ctrl = stemControls[stemId];
        const stemLabel = ctrl?.label ?? stemId;
        const basePct = (i / targets.length) * 100;
        const spanPct = 100 / targets.length;

        const data = await transcribeStemToTrack({
          track,
          targetId: stemId,
          label: stemLabel,
          color: ctrl?.color ?? '#E85D2A',
          ctx,
          sensitivity,
          styleProfile,
          stereoFocus,
          fretboardZone,
          tuningId: defaultTuningForInstrument(stemIdToInstrument(stemId)),
          signal: controller.signal,
          onProgress: (p) => {
            setProgress({
              label:
                targets.length > 1
                  ? `[${i + 1}/${targets.length} · ${stemLabel}] ${p.label}`
                  : p.label,
              percent: Math.min(99, basePct + (p.percent / 100) * spanPct),
            });
          },
        });

        setTranscribedTracks((prev) => ({ ...prev, [data.id]: data }));
        lastCreatedId = data.id;
        if (i === 0) setViewedTrackId(data.id);
      }

      if (targets.length === 1 && lastCreatedId) {
        setViewedTrackId(lastCreatedId);
      }
      setSelectedNoteId(null);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setStatusError(
          err instanceof Error
            ? err.message
            : 'Errore durante la trascrizione musicale.'
        );
      }
    } finally {
      setProgress(null);
    }
  };

  const handleTranscribeLyrics = async () => {
    const vocalBuf =
      track.stems.vocals ??
      track.stems[track.activeStems[0]] ??
      Object.values(track.stems).find((b): b is AudioBuffer => Boolean(b));

    if (!vocalBuf) {
      setStatusError('Traccia voce non disponibile per la trascrizione testo.');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setStatusError(null);

    try {
      if (lyricsServerReady) {
        const localModel = whisperModel === 'tiny' ? 'base' : 'small';
        const res = await transcribeLyricsOnLocalServer({
          serverUrl,
          audioBuffer: vocalBuf,
          language: lyricsLang,
          model: localModel,
          onProgress: setProgress,
          signal: controller.signal,
        });
        setLyrics(
          res.words.map((w, idx) => ({
            id: `lw_${idx}_${Math.round(w.startSec * 1000)}`,
            text: w.text,
            startSec: w.startSec,
            endSec: w.endSec,
          }))
        );
        return;
      }

      const res = await transcribeVocalsToLyrics({
        audioBuffer: vocalBuf,
        modelChoice: whisperModel,
        language: lyricsLang,
        onProgress: setProgress,
      });
      setLyrics(res.words);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setStatusError(
          err instanceof Error
            ? `Errore Whisper: ${err.message}`
            : 'Impossibile trascrivere il testo vocale.'
        );
      }
    } finally {
      setProgress(null);
    }
  };

  const allTranscribedList = Object.values(transcribedTracks);
  const canExportScore = allTranscribedList.length > 0;
  const isGuitarOrBass =
    activeTrackData?.instrument === 'guitar' || activeTrackData?.instrument === 'bass';

  const content = (
    <div
      className={
        isExpanded
          ? 'fixed inset-0 z-50 flex flex-col bg-[#23272E] text-[#F1F3F5]'
          : 'flex h-full min-h-0 flex-col gap-2'
      }
    >
      {/* Top Studio Control Bar (Always Pinned) */}
      <div
        className={`shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] ${
          isExpanded ? 'bg-[#242830] px-4 py-2' : 'pb-2'
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F3F6FA]">
            <FileMusic className="h-4 w-4 text-[#E85D2A]" />
            <span>Trascrizione Spartito, Tab &amp; Testo</span>
          </div>

          <select
            aria-label="Seleziona traccia da trascrivere"
            value={selectedTarget}
            disabled={Boolean(progress)}
            onChange={(e) => {
              const val = e.target.value as StemId | 'all';
              setSelectedTarget(val);
              if (val !== 'all' && transcribedTracks[val]) {
                setViewedTrackId(val);
              }
            }}
            className="h-7 rounded border border-white/[0.14] bg-[#1B1F26] px-2 text-xs text-[#F1F5F9] focus:border-[#E85D2A] focus:outline-none"
          >
            <option value="all">Intero Brano (Tutti i {track.activeStems.length} Stem)</option>
            {track.activeStems.map((id) => (
              <option key={id} value={id}>
                {stemControls[id]?.label ?? id}
              </option>
            ))}
          </select>

          <select
            aria-label="Profilo trascrizione AI"
            title={
              TRANSCRIPTION_PROFILE_OPTIONS.find((o) => o.id === styleProfile)?.hint ??
              'Profilo di pre-filtraggio e decodifica AI'
            }
            value={styleProfile}
            disabled={Boolean(progress)}
            onChange={(e) => {
              const nextProfile = e.target.value as TranscriptionStyleProfile;
              setStyleProfile(nextProfile);
              if (nextProfile === 'guitar-lead' && selectedTarget === 'guitar' && stereoFocus === 'full') {
                setStereoFocus('center');
              }
            }}
            className="h-7 rounded border border-white/[0.14] bg-[#1B1F26] px-2 text-xs text-[#E2E8F0] focus:border-[#E85D2A] focus:outline-none"
          >
            {TRANSCRIPTION_PROFILE_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Focus canale stereo"
            title={
              STEREO_FOCUS_OPTIONS.find((o) => o.id === stereoFocus)?.hint ??
              'Isola il centro (Lead) o un lato L/R prima della trascrizione'
            }
            value={stereoFocus}
            disabled={Boolean(progress)}
            onChange={(e) => setStereoFocus(e.target.value as StereoFocusMode)}
            className="h-7 rounded border border-white/[0.14] bg-[#1B1F26] px-2 text-xs text-[#E2E8F0] focus:border-[#E85D2A] focus:outline-none"
          >
            {STEREO_FOCUS_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>

          {/* AI Transcription Engine Switcher: YourMT3+ / Dettato AI (Local PC Pro) vs Basic Pitch (Browser) */}
          {anyLocalTxAvailable && (
            <div
              className="flex items-center gap-0.5 rounded border border-[#10B981]/35 bg-[#1B1F26] p-0.5"
              title="Scegli il motore AI sul PC Locale: YourMT3+ (Transformer MoE per chitarre e multi-strumento) o Dettato AI"
            >
              {yourmt3Available && (
                <button
                  type="button"
                  disabled={Boolean(progress)}
                  onClick={() => {
                    userTouchedEngineRef.current = true;
                    setEngineChoice('yourmt3');
                  }}
                  className={`rounded px-2 py-0.5 text-[10px] font-semibold transition-colors whitespace-nowrap ${
                    activeEngine === 'yourmt3'
                      ? 'bg-[#10B981] text-[#082018]'
                      : 'text-[#AEB6C2] hover:text-white'
                  }`}
                >
                  YourMT3+ (PC)
                </button>
              )}
              {dettatoAvailable && (
                <button
                  type="button"
                  disabled={Boolean(progress)}
                  onClick={() => {
                    userTouchedEngineRef.current = true;
                    setEngineChoice('dettato');
                  }}
                  className={`rounded px-2 py-0.5 text-[10px] font-semibold transition-colors whitespace-nowrap ${
                    activeEngine === 'dettato'
                      ? 'bg-[#10B981] text-[#082018]'
                      : 'text-[#AEB6C2] hover:text-white'
                  }`}
                >
                  Dettato AI (PC)
                </button>
              )}
              <button
                type="button"
                disabled={Boolean(progress)}
                onClick={() => {
                  userTouchedEngineRef.current = true;
                  setEngineChoice('browser');
                }}
                className={`rounded px-2 py-0.5 text-[10px] font-semibold transition-colors whitespace-nowrap ${
                  activeEngine === 'browser'
                    ? 'bg-[#464E5C] text-white'
                    : 'text-[#AEB6C2] hover:text-white'
                }`}
              >
                Basic Pitch (Web)
              </button>
            </div>
          )}

          {localServerNeedsProUpdate && (
            <button
              type="button"
              onClick={() => downloadStandaloneLocalInstaller(detectUserOs())}
              title="Scarica l'installer aggiornato per attivare sul PC Locale: YourMT3+ Transformer, Dettato AI, Separazione Chitarra Solista 4096-pt e Faster-Whisper"
              className="inline-flex h-7 items-center gap-1 rounded border border-[#10B981]/50 bg-[#10B981]/15 px-2.5 text-[11px] font-semibold text-[#6EE7B7] transition-colors hover:bg-[#10B981]/25 whitespace-nowrap"
            >
              <Download className="h-3 w-3" />
              Aggiorna PC Locale (AI Pro)
            </button>
          )}

          <button
            type="button"
            disabled={Boolean(progress)}
            onClick={() => void handleTranscribe()}
            className="inline-flex h-7 items-center gap-1.5 rounded bg-[#E85D2A] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] disabled:opacity-50 whitespace-nowrap"
          >
            {progress ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {activeEngine === 'yourmt3'
              ? selectedTarget === 'all'
                ? 'Trascrivi Brano (YourMT3+)'
                : 'Trascrivi con YourMT3+'
              : activeEngine === 'dettato'
                ? selectedTarget === 'all'
                  ? 'Trascrivi Brano (Dettato AI)'
                  : 'Trascrivi con Dettato AI'
                : selectedTarget === 'all'
                  ? 'Trascrivi Tutto'
                  : 'Trascrivi Traccia'}
          </button>

          {/* Compact Live BPM & Time Signature Grid Controls */}
          {onUpdateClickSettings && (
            <div className="flex items-center gap-1 rounded border border-white/[0.1] bg-[#1B1F26] px-1.5 py-0.5 text-[11px]">
              <span className="font-mono text-[10px] text-[#9BA3B0]">BPM</span>
              <input
                aria-label="BPM spartito"
                type="number"
                min={40}
                max={240}
                value={Math.round(activeBpm)}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 40 && v <= 240) {
                    onUpdateClickSettings({ bpm: Math.round(v), followDrums: false });
                  }
                }}
                className="h-5 w-12 rounded bg-[#262B33] px-1 text-center font-mono text-[11px] font-semibold text-[#FCD34D] focus:outline-none focus:ring-1 focus:ring-[#E85D2A]"
              />
              <button
                type="button"
                title="Dimezza BPM (half-time)"
                onClick={() =>
                  onUpdateClickSettings({
                    bpm: Math.max(40, Math.round(activeBpm / 2)),
                    followDrums: false,
                  })
                }
                className="rounded px-1 font-mono text-[10px] text-[#9BA3B0] hover:bg-white/10 hover:text-white"
              >
                ÷2
              </button>
              <button
                type="button"
                title="Raddoppia BPM (double-time)"
                onClick={() =>
                  onUpdateClickSettings({
                    bpm: Math.min(240, Math.round(activeBpm * 2)),
                    followDrums: false,
                  })
                }
                className="rounded px-1 font-mono text-[10px] text-[#9BA3B0] hover:bg-white/10 hover:text-white"
              >
                ×2
              </button>
              <select
                aria-label="Metro battuta"
                value={clickSettings.timeSignature}
                onChange={(e) =>
                  onUpdateClickSettings({ timeSignature: e.target.value as TimeSignature })
                }
                className="h-5 rounded bg-[#262B33] px-1 font-mono text-[10px] text-[#E2E8F0] focus:outline-none"
              >
                {TIME_SIGNATURES.map((ts) => (
                  <option key={ts} value={ts} className="bg-[#1B1F26] text-white">
                    {ts}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Synced Vocal Lyrics (Whisper) */}
          <div className="flex items-center gap-1 rounded border border-white/[0.1] bg-[#1B1F26] p-0.5">
            <select
              aria-label="Lingua testo"
              value={lyricsLang}
              disabled={Boolean(progress)}
              onChange={(e) => setLyricsLang(e.target.value)}
              className="h-6 rounded bg-transparent px-1.5 text-[11px] text-[#CBD5E1] focus:outline-none"
            >
              {WHISPER_LANGUAGES.map((l) => (
                <option key={l.id} value={l.id} className="bg-[#1B1F26] text-white">
                  {l.label}
                </option>
              ))}
            </select>
            <select
              aria-label="Modello Whisper"
              value={whisperModel}
              disabled={Boolean(progress)}
              onChange={(e) => setWhisperModel(e.target.value as WhisperModelChoice)}
              className="h-6 rounded bg-transparent px-1.5 text-[11px] text-[#CBD5E1] focus:outline-none"
            >
              <option value="tiny" className="bg-[#1B1F26] text-white">
                {lyricsServerReady ? 'Faster-Whisper Base (PC)' : 'Whisper Veloce'}
              </option>
              <option value="base" className="bg-[#1B1F26] text-white">
                {lyricsServerReady ? 'Faster-Whisper Small Pro (PC)' : 'Whisper Preciso'}
              </option>
            </select>
            <button
              type="button"
              disabled={Boolean(progress)}
              onClick={() => void handleTranscribeLyrics()}
              title={
                lyricsServerReady
                  ? 'Trascrivi testo sincronizzato karaoke su PC Locale con Faster-Whisper (VAD + parola per parola)'
                  : 'Trascrivi testo sincronizzato karaoke nel browser con Whisper'
              }
              className="inline-flex h-6 items-center gap-1 rounded bg-[#343A46] px-2.5 text-[11px] font-semibold text-[#F1F5F9] transition-colors hover:bg-[#464E5C] disabled:opacity-50 whitespace-nowrap"
            >
              <Mic className="h-3 w-3 text-[#6EE7B7]" />
              {lyricsServerReady ? 'Testo PC' : 'Testo Karaoke'}
            </button>
          </div>
        </div>

        {/* Right Exports & Expand */}
        <div className="flex flex-wrap items-center gap-1.5">
          {canExportScore && (
            <>
              <button
                type="button"
                onClick={() =>
                  exportTracksToMidi({
                    title: track.title,
                    tracks:
                      allTranscribedList.length > 1
                        ? allTranscribedList
                        : activeTrackData
                          ? [activeTrackData]
                          : [],
                    lyrics,
                    bpm: activeBpm,
                    timeSignature: clickSettings.timeSignature,
                  })
                }
                title="Esporta file MIDI (.mid) per DAW, Guitar Pro o MuseScore"
                className="inline-flex h-7 items-center gap-1 rounded border border-white/[0.12] bg-[#323844] px-2.5 text-[11px] font-medium text-[#E2E8F0] transition-colors hover:bg-[#414959] hover:text-white"
              >
                <Download className="h-3 w-3" />
                MIDI
              </button>
              <button
                type="button"
                onClick={() =>
                  exportTracksToMusicXml({
                    title: track.title,
                    tracks:
                      allTranscribedList.length > 1
                        ? allTranscribedList
                        : activeTrackData
                          ? [activeTrackData]
                          : [],
                    lyrics,
                    durationSec: track.duration,
                    bpm: activeBpm,
                    timeSignature: clickSettings.timeSignature,
                    beatOffsetSec: clickSettings.beatOffsetSec || track.beatOffset || 0,
                    trackedBeats,
                    quantize,
                  })
                }
                title="Esporta MusicXML (.musicxml) apribile in MuseScore, Guitar Pro, TuxGuitar"
                className="inline-flex h-7 items-center gap-1 rounded border border-white/[0.12] bg-[#323844] px-2.5 text-[11px] font-medium text-[#E2E8F0] transition-colors hover:bg-[#414959] hover:text-white"
              >
                <Music2 className="h-3 w-3" />
                MusicXML
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                title="Stampa o salva spartito in PDF"
                className="inline-flex h-7 items-center gap-1 rounded border border-white/[0.12] bg-[#323844] px-2 text-[11px] font-medium text-[#E2E8F0] transition-colors hover:bg-[#414959] hover:text-white"
              >
                <Printer className="h-3 w-3" />
                PDF
              </button>
            </>
          )}

          {lyrics.length > 0 && (
            <button
              type="button"
              onClick={() => exportLyricsToLrc(track.title, lyrics)}
              title="Esporta testo sincronizzato Karaoke (.lrc)"
              className="inline-flex h-7 items-center gap-1 rounded border border-[#10B981]/40 bg-[#10B981]/15 px-2.5 text-[11px] font-medium text-[#A7F3D0] transition-colors hover:bg-[#10B981]/25"
            >
              <FileText className="h-3 w-3" />
              LRC
            </button>
          )}

          {!onToggleMaximized && (
            <button
              type="button"
              onClick={() => setLocalExpanded((v) => !v)}
              title={isExpanded ? 'Torna al dock inferiore' : 'Espandi trascrizione a tutto schermo'}
              className="inline-flex h-7 items-center gap-1 rounded border border-white/[0.14] bg-[#2D323B] px-2.5 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:bg-[#3D4452] hover:text-white"
            >
              {isExpanded ? (
                <>
                  <Minimize2 className="h-3.5 w-3.5" />
                  Riduci
                </>
              ) : (
                <>
                  <Maximize2 className="h-3.5 w-3.5" />
                  Tutto schermo
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Inner Flex Workspace (No Outer Scrollbar — Toolbars Stay Pinned) */}
      <div
        className={
          isExpanded
            ? 'flex flex-1 min-h-0 flex-col gap-2 overflow-hidden p-3.5'
            : 'flex flex-1 min-h-0 flex-col gap-2 overflow-hidden'
        }
      >
        {/* Live Progress Strip */}
        {progress && (
          <div className="shrink-0 rounded border border-white/[0.1] bg-[#1E222A] px-3 py-2">
            <div className="flex items-center justify-between gap-2 text-xs text-[#E5E9F0]">
              <span className="flex items-center gap-2 truncate">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#E85D2A]" />
                {progress.label}
              </span>
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs tabular-nums text-[#FDBA74]">
                  {Math.round(progress.percent)}%
                </span>
                <button
                  type="button"
                  onClick={() => {
                    abortRef.current?.abort();
                    setProgress(null);
                  }}
                  className="rounded bg-[#343A46] px-2 py-0.5 text-[10px] text-[#E2E8F0] hover:bg-[#464E5C]"
                >
                  Annulla
                </button>
              </div>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#13161B]">
              <div
                className="h-full bg-[#E85D2A] transition-all duration-200"
                style={{ width: `${Math.max(4, Math.min(100, progress.percent))}%` }}
              />
            </div>
          </div>
        )}

        {/* Error Notice */}
        {statusError && (
          <div className="shrink-0 flex items-center justify-between gap-2 rounded border border-[#7F1D1D] bg-[#351F24] px-3 py-1.5 text-xs text-[#FECACA]">
            <span>{statusError}</span>
            <button
              type="button"
              onClick={() => setStatusError(null)}
              className="rounded p-0.5 hover:bg-white/10"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Track Switcher + Real-time View / Quantize / Sensitivity Bar */}
        {activeTrackData && (
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#181B21] bg-[#262B33] px-3 py-1.5">
            {/* Transcribed Track Tabs */}
            <div className="flex flex-wrap items-center gap-1">
              {allTranscribedList.map((td) => {
                const active = td.id === activeTrackData.id;
                return (
                  <button
                    key={td.id}
                    type="button"
                    onClick={() => {
                      setViewedTrackId(td.id);
                      setSelectedNoteId(null);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      active
                        ? 'bg-[#464E5C] text-white'
                        : 'bg-[#1D2128] text-[#AEB6C2] hover:text-white'
                    }`}
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: td.color }}
                    />
                    {td.label}
                    <span className="font-mono text-[10px] text-[#9BA3B0]">
                      ({td.notes.length})
                    </span>
                  </button>
                );
              })}
              {detectedKey && (
                <span
                  title="Tonalità stimata automaticamente dalle note trascritte"
                  className="ml-1 rounded border border-white/10 bg-[#1B1F26] px-2 py-0.5 font-mono text-[10px] text-[#FCD34D]"
                >
                  {detectedKey.label} ({detectedKey.shortLabel})
                </span>
              )}
            </div>

            {/* Live Non-Destructive Controls */}
            <div className="flex flex-wrap items-center gap-2.5 text-[11px]">
              {/* Workspace Layout Switcher: Split Score+Editor / Editor Only / Score Only */}
              <div className="flex items-center gap-0.5 rounded bg-[#1B1F26] p-0.5">
                {(
                  [
                    { id: 'split', label: 'Spartito + Editor', Icon: Columns2 },
                    { id: 'editor', label: 'Solo Editor', Icon: Grid3X3 },
                    { id: 'score', label: 'Solo Spartito', Icon: FileMusic },
                  ] as const
                ).map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setWorkspaceLayout(id)}
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                      workspaceLayout === id
                        ? 'bg-[#E85D2A] text-white'
                        : 'text-[#AEB6C2] hover:text-white'
                    }`}
                  >
                    <Icon className="h-3 w-3" />
                    {label}
                  </button>
                ))}
              </div>

              {isGuitarOrBass && workspaceLayout !== 'editor' && (
                <>
                  <div className="flex items-center gap-0.5 rounded bg-[#1B1F26] p-0.5">
                    {(
                      [
                        { id: 'both', label: 'Spartito + Tab' },
                        { id: 'tab', label: 'Solo Tab' },
                        { id: 'staff', label: 'Spartito' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setViewMode(m.id)}
                        className={`rounded px-2 py-0.5 text-[10px] font-medium transition-colors ${
                          viewMode === m.id
                            ? 'bg-[#464E5C] text-white'
                            : 'text-[#AEB6C2] hover:text-white'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  <select
                    aria-label="Accordatura tablatura"
                    value={activeTrackData.tuningId}
                    onChange={(e) => handleChangeTuning(e.target.value as GuitarTuningId)}
                    className="h-6 rounded border border-white/[0.12] bg-[#1B1F26] px-1.5 text-[11px] text-[#E2E8F0]"
                  >
                    {Object.values(GUITAR_TUNINGS).map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="Zona preferita sul manico"
                    title="Ottimizza la diteggiatura Viterbi nella zona del manico scelta"
                    value={activeTrackData.fretboardZone ?? fretboardZone}
                    onChange={(e) => handleChangeFretboardZone(e.target.value as FretboardZone)}
                    className="h-6 rounded border border-white/[0.12] bg-[#1B1F26] px-1.5 text-[11px] text-[#E2E8F0]"
                  >
                    {FRETBOARD_ZONE_OPTIONS.map((z) => (
                      <option key={z.id} value={z.id}>
                        {z.label}
                      </option>
                    ))}
                  </select>
                </>
              )}

              <div className="flex items-center gap-1 rounded bg-[#1B1F26] p-0.5">
                <span className="px-1.5 font-mono text-[10px] text-[#8E98A8]">Griglia</span>
                {([4, 8, 16] as QuantizeGrid[]).map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => setQuantize(q)}
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                      quantize === q
                        ? 'bg-[#464E5C] text-white'
                        : 'text-[#AEB6C2] hover:text-white'
                    }`}
                  >
                    1/{q}
                  </button>
                ))}
              </div>

              <label className="flex items-center gap-1.5 text-[11px] text-[#CBD5E1]">
                <span className="text-[10px] text-[#9BA3B0]">Sensibilità</span>
                <input
                  type="range"
                  min={0.25}
                  max={0.85}
                  step={0.03}
                  value={sensitivity}
                  onChange={(e) => handleSensitivityChange(Number(e.target.value))}
                  className="h-1.5 w-20 accent-[#E85D2A]"
                />
                <span className="w-7 font-mono text-[10px] tabular-nums text-[#E2E8F0]">
                  {Math.round(sensitivity * 100)}%
                </span>
              </label>

              {(undoStack[activeTrackData.id]?.length ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={handleUndo}
                  title="Annulla ultima modifica nota"
                  className="inline-flex h-6 items-center gap-1 rounded border border-white/[0.12] bg-[#323844] px-2 text-[10px] font-medium text-[#E2E8F0] hover:bg-[#414959]"
                >
                  <RotateCcw className="h-3 w-3" />
                  Annulla
                </button>
              )}
            </div>
          </div>
        )}

        {/* Inline Note & Fretboard Editor Bar (Appears when clicking any note on the VexFlow SVG) */}
        {activeTrackData && selectedNote && (
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#E85D2A]/60 bg-[#322826] px-3 py-1.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-[#E85D2A] px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                {activeTrackData.instrument === 'drums'
                  ? DRUM_PIECE_META[selectedNote.drumPiece ?? 'snare'].label
                  : midiToNoteName(selectedNote.midi)}
              </span>

              {activeTrackData.instrument === 'drums' ? (
                <div className="flex flex-wrap items-center gap-1">
                  {(Object.keys(DRUM_PIECE_META) as DrumPiece[]).map((piece) => (
                    <button
                      key={piece}
                      type="button"
                      onClick={() => {
                        handleUpdateSelectedNote((n) => ({
                          ...n,
                          drumPiece: piece,
                          midi: DRUM_PIECE_META[piece].midi,
                        }));
                        previewSelectedAudio(DRUM_PIECE_META[piece].midi, piece);
                      }}
                      className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                        selectedNote.drumPiece === piece
                          ? 'bg-[#E85D2A] text-white'
                          : 'bg-[#242830] text-[#CBD5E1] hover:text-white'
                      }`}
                    >
                      {DRUM_PIECE_META[piece].label}
                    </button>
                  ))}
                </div>
              ) : (
                <>
                  {/* Pitch Nudge */}
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        const nextMidi = Math.max(21, selectedNote.midi - 1);
                        handleUpdateSelectedNote((n) => {
                          const targetMidi = Math.max(21, n.midi - 1);
                          if (isGuitarOrBass) {
                            const updated = assignErgonomicTabPositions(
                              [{ ...n, midi: targetMidi }],
                              activeTrackData.tuningId
                            )[0];
                            return updated;
                          }
                          return { ...n, midi: targetMidi };
                        });
                        previewSelectedAudio(nextMidi);
                      }}
                      className="rounded bg-[#242830] px-2 py-0.5 font-mono text-[11px] text-[#E2E8F0] hover:bg-[#343A46]"
                    >
                      -1 st
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const nextMidi = Math.min(108, selectedNote.midi + 1);
                        handleUpdateSelectedNote((n) => {
                          const targetMidi = Math.min(108, n.midi + 1);
                          if (isGuitarOrBass) {
                            const updated = assignErgonomicTabPositions(
                              [{ ...n, midi: targetMidi }],
                              activeTrackData.tuningId
                            )[0];
                            return updated;
                          }
                          return { ...n, midi: targetMidi };
                        });
                        previewSelectedAudio(nextMidi);
                      }}
                      className="rounded bg-[#242830] px-2 py-0.5 font-mono text-[11px] text-[#E2E8F0] hover:bg-[#343A46]"
                    >
                      +1 st
                    </button>
                  </div>

                  {/* Guitar / Bass String & Fret Controls */}
                  {isGuitarOrBass && (
                    <div className="flex items-center gap-1.5 border-l border-white/15 pl-2">
                      <span className="font-mono text-[11px] text-[#FDBA74]">
                        Corda {selectedNote.string ?? 1} · Tasto {selectedNote.fret ?? 0}
                      </span>
                      <button
                        type="button"
                        title="Sposta su corda più sottile mantenendo la stessa nota"
                        onClick={() =>
                          handleUpdateSelectedNote((n) =>
                            moveNoteToAdjacentString(n, -1, activeTrackData.tuningId)
                          )
                        }
                        className="inline-flex items-center gap-0.5 rounded bg-[#242830] px-2 py-0.5 text-[11px] text-[#E2E8F0] hover:bg-[#343A46]"
                      >
                        <ArrowUp className="h-3 w-3" />
                        Corda
                      </button>
                      <button
                        type="button"
                        title="Sposta su corda più spessa mantenendo la stessa nota"
                        onClick={() =>
                          handleUpdateSelectedNote((n) =>
                            moveNoteToAdjacentString(n, 1, activeTrackData.tuningId)
                          )
                        }
                        className="inline-flex items-center gap-0.5 rounded bg-[#242830] px-2 py-0.5 text-[11px] text-[#E2E8F0] hover:bg-[#343A46]"
                      >
                        <ArrowDown className="h-3 w-3" />
                        Corda
                      </button>
                    </div>
                  )}
                </>
              )}

              {/* Duration Quick Edit */}
              <div className="flex items-center gap-1 border-l border-white/15 pl-2">
                <span className="text-[10px] text-[#CBD5E1]">Durata:</span>
                {[
                  { label: '1/16', mult: 0.25 },
                  { label: '1/8', mult: 0.5 },
                  { label: '1/4', mult: 1 },
                  { label: '1/2', mult: 2 },
                ].map((d) => (
                  <button
                    key={d.label}
                    type="button"
                    onClick={() =>
                      handleUpdateSelectedNote((n) => ({
                        ...n,
                        durationSec: (60 / activeBpm) * d.mult,
                      }))
                    }
                    className="rounded bg-[#242830] px-1.5 py-0.5 font-mono text-[10px] text-[#E2E8F0] hover:bg-[#343A46]"
                  >
                    {d.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleDeleteSelectedNote}
                className="inline-flex items-center gap-1 rounded bg-[#7F1D1D] px-2 py-0.5 text-[11px] font-medium text-[#FEE2E2] hover:bg-[#991B1B]"
              >
                <Trash2 className="h-3 w-3" />
                Elimina
              </button>
              <button
                type="button"
                onClick={() => setSelectedNoteId(null)}
                className="rounded p-1 text-[#CBD5E1] hover:bg-white/10"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Main Locked-Height Workspace Split: VexFlow Score (Scrollable) + Quick Editor (Always Visible) + Karaoke Lyrics */}
        <div
          className={`grid flex-1 min-h-0 grid-cols-1 gap-2.5 overflow-hidden ${
            lyrics.length > 0 ? 'lg:grid-cols-[minmax(0,1fr)_300px]' : ''
          }`}
        >
          {/* Left: Editable VexFlow Sheet Music & Tablature + Quick Interactive Editor */}
          <div className="flex h-full min-h-0 min-w-0 flex-col gap-2.5 overflow-hidden">
            {activeTrackData ? (
              <>
                {workspaceLayout !== 'editor' && (
                  <div className="flex-1 min-h-[180px] overflow-hidden">
                    <VexScoreCanvas
                      measures={measures}
                      instrument={activeTrackData.instrument}
                      tuningId={activeTrackData.tuningId}
                      viewMode={viewMode}
                      timeSignature={clickSettings.timeSignature}
                      currentTime={currentTime}
                      isPlaying={isPlaying}
                      selectedNoteId={selectedNoteId}
                      onSelectNote={(n) => {
                        setSelectedNoteId(n.id);
                        onSeek(n.startSec);
                        previewSelectedAudio(n.midi, n.drumPiece);
                      }}
                      onSeek={onSeek}
                    />
                  </div>
                )}

                {workspaceLayout !== 'score' && (
                  <div
                    className={
                      workspaceLayout === 'editor'
                        ? 'flex flex-1 min-h-0 flex-col overflow-hidden'
                        : 'h-[214px] shrink-0 overflow-hidden'
                    }
                  >
                    <ScoreQuickEditor
                      notes={activeTrackData.notes}
                      instrument={activeTrackData.instrument}
                      tuningId={activeTrackData.tuningId}
                      durationSec={track.duration}
                      bpm={activeBpm}
                      timeSignature={clickSettings.timeSignature}
                      beatOffsetSec={clickSettings.beatOffsetSec || track.beatOffset || 0}
                      quantize={quantize}
                      currentTime={currentTime}
                      isPlaying={isPlaying}
                      selectedNoteId={selectedNoteId}
                      ensureAudioContext={ensureAudioContext}
                      onSelectNote={setSelectedNoteId}
                      onChangeNotes={(nextNotes) => mutateActiveNotes(() => nextNotes)}
                      onSeek={onSeek}
                      tall={workspaceLayout === 'editor'}
                    />
                  </div>
                )}
              </>
            ) : (
              <div className="flex flex-1 min-h-[240px] flex-col items-center justify-center gap-3 rounded-md border border-[#181B21] bg-[#1F232A] p-6 text-center">
                <p className="text-sm font-medium text-[#E2E8F0]">
                  Seleziona una singola traccia (es. Chitarra, Basso, Batteria, Voce) o l&apos;intero brano e clicca{' '}
                  <span className="text-[#FDBA74]">Trascrivi Traccia</span>.
                </p>
                <p className="max-w-xl text-xs text-[#9BA3B0]">
                  Note e accordi vengono rilevati nel browser con <strong>Basic Pitch AI</strong>, la batteria tramite analisi multi-banda e il testo vocale sincronizzato con <strong>Whisper</strong>. Potrai poi rifinire ogni nota o tasto direttamente nella <strong>Griglia Tab (0–22)</strong>, <strong>Griglia Batteria</strong> o <strong>Piano Roll</strong> sincronizzati allo spartito.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={Boolean(progress)}
                    onClick={() => void handleTranscribe()}
                    className="inline-flex h-8 items-center gap-1.5 rounded bg-[#E85D2A] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {selectedTarget === 'all' ? 'Trascrivi Tutto con AI' : 'Trascrivi Traccia con AI'}
                  </button>
                  <button
                    type="button"
                    onClick={handleCreateBlankTrack}
                    className="inline-flex h-8 items-center gap-1.5 rounded border border-white/15 bg-[#2D323B] px-3 text-xs font-medium text-[#E2E8F0] transition-colors hover:bg-[#3A414E] hover:text-white"
                  >
                    <PenTool className="h-3.5 w-3.5 text-[#FDBA74]" />
                    Apri Editor Manuale Vuoto
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Right: Scrolling Synchronized Karaoke Lyrics Panel */}
          {lyrics.length > 0 && (
            <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-[#181B21] bg-[#1C2027]">
              <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] bg-[#242830] px-3 py-1.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F1F5F9]">
                  <Mic className="h-3.5 w-3.5 text-[#6EE7B7]" />
                  <span>Testo Sincronizzato</span>
                  <span className="font-mono text-[10px] text-[#9BA3B0]">
                    ({lyrics.length} parole)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingLyrics((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium transition-colors ${
                    editingLyrics
                      ? 'bg-[#E85D2A] text-white'
                      : 'bg-[#323844] text-[#CBD5E1] hover:text-white'
                  }`}
                >
                  <Edit3 className="h-3 w-3" />
                  {editingLyrics ? 'Fine modifica' : 'Modifica'}
                </button>
              </div>

              <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
                {lyricLines.map((line, lineIdx) => {
                  const isActiveLine = lineIdx === activeLyricLineIdx;
                  return (
                    <div
                      key={lineIdx}
                      ref={isActiveLine ? activeLyricRef : undefined}
                      className={`rounded px-2.5 py-2 transition-colors ${
                        isActiveLine
                          ? 'border border-[#E85D2A]/50 bg-[#2C2524]'
                          : 'border border-transparent bg-[#232730]/60 hover:bg-[#272C36]'
                      }`}
                    >
                      <div className="mb-1 font-mono text-[9px] tabular-nums text-[#8E98A8]">
                        {Math.floor(line.startSec / 60)}:
                        {String(Math.floor(line.startSec % 60)).padStart(2, '0')}
                      </div>
                      <div className="flex flex-wrap gap-x-1.5 gap-y-1 leading-relaxed">
                        {line.words.map((w) => {
                          const isCurrentWord =
                            currentTime >= w.startSec - 0.05 && currentTime <= w.endSec + 0.08;
                          if (editingLyrics) {
                            return (
                              <input
                                key={w.id}
                                type="text"
                                value={w.text}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setLyrics((prev) =>
                                    prev.map((item) =>
                                      item.id === w.id ? { ...item, text: val } : item
                                    )
                                  );
                                }}
                                className="w-20 rounded border border-white/15 bg-[#15181E] px-1.5 py-0.5 text-xs text-white focus:border-[#E85D2A] focus:outline-none"
                              />
                            );
                          }
                          return (
                            <button
                              key={w.id}
                              type="button"
                              onClick={() => onSeek(w.startSec)}
                              className={`rounded px-1 text-left text-sm transition-colors ${
                                isCurrentWord
                                  ? 'bg-[#E85D2A] font-bold text-white'
                                  : isActiveLine
                                    ? 'font-medium text-[#F8FAFC] hover:bg-white/10'
                                    : 'text-[#AEB6C2] hover:bg-white/10 hover:text-white'
                              }`}
                            >
                              {w.text}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return content;
};
