import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Music, Plus, Trash2, Volume2, VolumeX } from 'lucide-react';
import type { TimeSignature } from '../types/audio';
import {
  DRUM_PIECE_META,
  GUITAR_TUNINGS,
  midiToNoteName,
  type DrumPiece,
  type GuitarTuningId,
  type InstrumentProfile,
  type QuantizeGrid,
  type TranscribedNote,
} from '../types/transcription';
import { parseTimeSignature } from '../audio/scoreQuantizer';
import { assignErgonomicTabPositions } from '../audio/musicTranscriber';
import { playDrumPiecePreview, playMidiNotePreview } from '../audio/notePreviewSynth';

export type QuickEditorMode = 'tab-grid' | 'piano-roll' | 'drum-grid';

interface ScoreQuickEditorProps {
  notes: TranscribedNote[];
  instrument: InstrumentProfile;
  tuningId: GuitarTuningId;
  durationSec: number;
  bpm: number;
  timeSignature: TimeSignature;
  beatOffsetSec: number;
  quantize: QuantizeGrid;
  currentTime: number;
  isPlaying: boolean;
  selectedNoteId: string | null;
  ensureAudioContext: () => AudioContext;
  onSelectNote: (noteId: string | null) => void;
  onChangeNotes: (nextNotes: TranscribedNote[]) => void;
  onSeek: (sec: number) => void;
  tall?: boolean;
}

const DRUM_ROWS: DrumPiece[] = ['crash', 'openhat', 'hihat', 'tom', 'snare', 'kick'];

let editorUid = 1;
function createEditorNoteId(): string {
  editorUid += 1;
  return `ed-${Date.now().toString(36)}-${editorUid}`;
}

function isBlackKey(midi: number): boolean {
  const pc = ((midi % 12) + 12) % 12;
  return pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;
}

export const ScoreQuickEditor: React.FC<ScoreQuickEditorProps> = ({
  notes,
  instrument,
  tuningId,
  durationSec,
  bpm,
  timeSignature,
  beatOffsetSec,
  quantize,
  currentTime,
  isPlaying,
  selectedNoteId,
  ensureAudioContext,
  onSelectNote,
  onChangeNotes,
  onSeek,
  tall = false,
}) => {
  const isGuitarOrBass = instrument === 'guitar' || instrument === 'bass';
  const isDrum = instrument === 'drums';

  const [mode, setMode] = useState<QuickEditorMode>(() =>
    isDrum ? 'drum-grid' : isGuitarOrBass ? 'tab-grid' : 'piano-roll'
  );
  const [soundPreview, setSoundPreview] = useState(true);
  const [zoomX, setZoomX] = useState<number>(34); // pixels per grid step
  const [activeTabCell, setActiveTabCell] = useState<{
    stringNum: number;
    stepIdx: number;
  } | null>(null);
  const digitBufferRef = useRef<{ digits: string; ts: number }>({ digits: '', ts: 0 });
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  // Sync default editor mode when switching instrument type
  useEffect(() => {
    if (isDrum) setMode('drum-grid');
    else if (isGuitarOrBass && mode === 'drum-grid') setMode('tab-grid');
    else if (!isGuitarOrBass && !isDrum && mode !== 'piano-roll') setMode('piano-roll');
  }, [isDrum, isGuitarOrBass, mode]);

  const safeBpm = Math.max(40, Math.min(240, bpm || 120));
  const { beatsPerMeasure, beatUnit } = parseTimeSignature(timeSignature);
  const quarterSec = 60 / safeBpm;
  const beatSec = quarterSec * (4 / beatUnit);
  const measureSec = beatSec * beatsPerMeasure;
  const sixteenthsPerMeasure = Math.max(4, Math.round(beatsPerMeasure * (16 / beatUnit)));
  const gridStride = quantize === 4 ? 4 : quantize === 8 ? 2 : 1;
  const stepsPerMeasure = Math.max(1, Math.round(sixteenthsPerMeasure / gridStride));
  const stepSec = measureSec / stepsPerMeasure;

  const totalMeasures = Math.max(
    4,
    Math.min(180, Math.ceil(Math.max(durationSec, measureSec * 4) / measureSec))
  );
  const totalSteps = totalMeasures * stepsPerMeasure;
  const timelineWidth = totalSteps * zoomX;

  const tuning = GUITAR_TUNINGS[tuningId];

  const previewNoteSound = (midi: number, drumPiece?: DrumPiece) => {
    if (!soundPreview) return;
    const ctx = ensureAudioContext();
    if (isDrum || drumPiece) {
      playDrumPiecePreview(ctx, drumPiece ?? 'snare');
    } else {
      playMidiNotePreview(ctx, midi, instrument);
    }
  };

  // Auto-scroll horizontally gently during playback to follow the playhead
  const playheadPx = Math.max(0, ((currentTime - beatOffsetSec) / stepSec) * zoomX);
  useEffect(() => {
    if (!isPlaying) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    const viewLeft = el.scrollLeft;
    const viewRight = viewLeft + el.clientWidth;
    if (playheadPx > viewRight - 90 || playheadPx < viewLeft + 20) {
      el.scrollLeft = Math.max(0, playheadPx - 120);
    }
  }, [isPlaying, playheadPx]);

  // Helper: map a note's startSec to nearest grid step index
  const secToStep = (sec: number) =>
    Math.max(0, Math.min(totalSteps - 1, Math.round((sec - beatOffsetSec) / stepSec)));
  const stepToSec = (step: number) => Math.max(0, beatOffsetSec + step * stepSec);

  // =========================================================================
  // 1. KEYBOARD SHORTCUTS FOR TAB GRID (Guitar Pro style: 0-9 fret typing!)
  // =========================================================================
  useEffect(() => {
    if (mode !== 'tab-grid' || !activeTabCell || !isGuitarOrBass) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }

      const { stringNum, stepIdx } = activeTabCell;
      const numStrings = tuning.openMidi.length;

      // Navigation arrows
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        setActiveTabCell({ stringNum, stepIdx: Math.min(totalSteps - 1, stepIdx + 1) });
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setActiveTabCell({ stringNum, stepIdx: Math.max(0, stepIdx - 1) });
        return;
      }
      if (e.key === 'ArrowUp' && !e.shiftKey) {
        e.preventDefault();
        setActiveTabCell({ stringNum: Math.max(1, stringNum - 1), stepIdx });
        return;
      }
      if (e.key === 'ArrowDown' && !e.shiftKey) {
        e.preventDefault();
        setActiveTabCell({ stringNum: Math.min(numStrings, stringNum + 1), stepIdx });
        return;
      }

      // Delete note at cell
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        const existing = notes.find(
          (n) => (n.string ?? 1) === stringNum && secToStep(n.startSec) === stepIdx
        );
        if (existing) {
          onChangeNotes(notes.filter((n) => n.id !== existing.id));
          onSelectNote(null);
        }
        return;
      }

      // Direct fret entry (0..22, supports rapid 2-digit numbers like "1" then "2" -> 12!)
      if (/^[0-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        const now = performance.now();
        let combined = e.key;
        if (
          now - digitBufferRef.current.ts < 650 &&
          digitBufferRef.current.digits.length === 1
        ) {
          const twoDigit = Number(digitBufferRef.current.digits + e.key);
          if (twoDigit <= tuning.maxFret) {
            combined = String(twoDigit);
          }
        }
        digitBufferRef.current = { digits: combined, ts: now };

        const fret = Math.min(tuning.maxFret, Number(combined));
        const openMidi = tuning.openMidi[stringNum - 1] ?? 40;
        const midi = openMidi + fret;
        const startSec = stepToSec(stepIdx);

        const existing = notes.find(
          (n) => (n.string ?? 1) === stringNum && secToStep(n.startSec) === stepIdx
        );

        let nextNotes: TranscribedNote[];
        let focusId: string;
        if (existing) {
          focusId = existing.id;
          nextNotes = notes.map((n) =>
            n.id === existing.id ? { ...n, fret, midi, string: stringNum } : n
          );
        } else {
          focusId = createEditorNoteId();
          nextNotes = [
            ...notes,
            {
              id: focusId,
              midi,
              startSec,
              durationSec: stepSec,
              velocity: 0.85,
              confidence: 1,
              string: stringNum,
              fret,
            },
          ];
        }
        onChangeNotes(nextNotes);
        onSelectNote(focusId);
        previewNoteSound(midi);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  });

  // Delete selected note in Piano Roll / Drum Grid via Delete/Backspace
  useEffect(() => {
    if (mode === 'tab-grid' || !selectedNoteId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        onChangeNotes(notes.filter((n) => n.id !== selectedNoteId));
        onSelectNote(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [mode, selectedNoteId, notes, onChangeNotes, onSelectNote]);

  // =========================================================================
  // 2. TAB GRID LOOKUP MAP
  // =========================================================================
  const tabCellMap = useMemo(() => {
    const map = new Map<string, TranscribedNote>();
    if (!isGuitarOrBass) return map;
    for (const n of notes) {
      const s = Math.max(1, Math.min(tuning.openMidi.length, n.string ?? 1));
      const step = Math.max(0, Math.min(totalSteps - 1, Math.round((n.startSec - beatOffsetSec) / stepSec)));
      map.set(`${s}:${step}`, n);
    }
    return map;
  }, [notes, isGuitarOrBass, tuning.openMidi.length, totalSteps, beatOffsetSec, stepSec]);

  // =========================================================================
  // 3. DRUM GRID LOOKUP MAP
  // =========================================================================
  const drumCellMap = useMemo(() => {
    const map = new Map<string, TranscribedNote>();
    if (!isDrum) return map;
    for (const n of notes) {
      const piece = n.drumPiece ?? 'snare';
      const step = Math.max(0, Math.min(totalSteps - 1, Math.round((n.startSec - beatOffsetSec) / stepSec)));
      map.set(`${piece}:${step}`, n);
    }
    return map;
  }, [notes, isDrum, totalSteps, beatOffsetSec, stepSec]);

  const handleToggleDrumCell = (piece: DrumPiece, stepIdx: number) => {
    const key = `${piece}:${stepIdx}`;
    const existing = drumCellMap.get(key);
    if (existing) {
      onChangeNotes(notes.filter((n) => n.id !== existing.id));
      if (selectedNoteId === existing.id) onSelectNote(null);
    } else {
      const id = createEditorNoteId();
      const meta = DRUM_PIECE_META[piece];
      onChangeNotes([
        ...notes,
        {
          id,
          midi: meta.midi,
          drumPiece: piece,
          startSec: stepToSec(stepIdx),
          durationSec: Math.min(0.2, stepSec),
          velocity: 0.88,
          confidence: 1,
        },
      ]);
      onSelectNote(id);
      previewNoteSound(meta.midi, piece);
    }
  };

  // =========================================================================
  // 4. PIANO ROLL RANGE & DRAG INTERACTION (signal / REAPER style)
  // =========================================================================
  const { minMidi, maxMidi } = useMemo(() => {
    if (notes.length === 0) {
      if (instrument === 'bass') return { minMidi: 28, maxMidi: 55 };
      if (instrument === 'guitar') return { minMidi: 40, maxMidi: 76 };
      if (instrument === 'vocals') return { minMidi: 48, maxMidi: 80 };
      return { minMidi: 36, maxMidi: 84 };
    }
    let lo = 127;
    let hi = 0;
    for (const n of notes) {
      if (n.midi < lo) lo = n.midi;
      if (n.midi > hi) hi = n.midi;
    }
    return {
      minMidi: Math.max(21, lo - 5),
      maxMidi: Math.min(108, hi + 5),
    };
  }, [notes, instrument]);

  const pianoPitches = useMemo(() => {
    const arr: number[] = [];
    for (let m = maxMidi; m >= minMidi; m--) arr.push(m);
    return arr;
  }, [minMidi, maxMidi]);

  const rowHeight = 20;
  const pianoRollHeight = pianoPitches.length * rowHeight;

  const dragStateRef = useRef<{
    noteId: string;
    kind: 'move' | 'resize';
    startX: number;
    startY: number;
    origStartSec: number;
    origDurationSec: number;
    origMidi: number;
    lastPreviewMidi: number;
  } | null>(null);

  const [dragPreviewNote, setDragPreviewNote] = useState<TranscribedNote | null>(null);

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      const d = dragStateRef.current;
      if (!d) return;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      const baseNote = notes.find((n) => n.id === d.noteId);
      if (!baseNote) return;

      if (d.kind === 'resize') {
        const deltaSteps = Math.round(dx / zoomX);
        const origSteps = Math.max(1, Math.round(d.origDurationSec / stepSec));
        const nextSteps = Math.max(1, origSteps + deltaSteps);
        setDragPreviewNote({ ...baseNote, durationSec: nextSteps * stepSec });
      } else {
        const deltaSteps = Math.round(dx / zoomX);
        const origStep = Math.round((d.origStartSec - beatOffsetSec) / stepSec);
        const nextStep = Math.max(0, Math.min(totalSteps - 1, origStep + deltaSteps));
        const deltaSemitones = -Math.round(dy / rowHeight);
        const nextMidi = Math.max(minMidi, Math.min(maxMidi, d.origMidi + deltaSemitones));

        if (nextMidi !== d.lastPreviewMidi) {
          d.lastPreviewMidi = nextMidi;
          previewNoteSound(nextMidi);
        }

        setDragPreviewNote({
          ...baseNote,
          startSec: stepToSec(nextStep),
          midi: nextMidi,
        });
      }
    };

    const onMouseUp = () => {
      const d = dragStateRef.current;
      if (!d) return;
      dragStateRef.current = null;
      if (dragPreviewNote) {
        let updated = notes.map((n) =>
          n.id === dragPreviewNote.id ? dragPreviewNote : n
        );
        if (isGuitarOrBass) {
          updated = assignErgonomicTabPositions(updated, tuningId);
        }
        onChangeNotes(updated);
      }
      setDragPreviewNote(null);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  });

  const handleAddNoteInPianoRoll = (e: React.MouseEvent<HTMLDivElement>) => {
    if (dragStateRef.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = e.clientX - rect.left;
    const relY = e.clientY - rect.top;
    const stepIdx = Math.max(0, Math.min(totalSteps - 1, Math.floor(relX / zoomX)));
    const rowIdx = Math.max(0, Math.min(pianoPitches.length - 1, Math.floor(relY / rowHeight)));
    const midi = pianoPitches[rowIdx];

    const id = createEditorNoteId();
    const newNote: TranscribedNote = {
      id,
      midi,
      startSec: stepToSec(stepIdx),
      durationSec: stepSec,
      velocity: 0.85,
      confidence: 1,
    };

    let nextNotes = [...notes, newNote];
    if (isGuitarOrBass) {
      nextNotes = assignErgonomicTabPositions(nextNotes, tuningId);
    }
    onChangeNotes(nextNotes);
    onSelectNote(id);
    previewNoteSound(midi);
  };

  const renderNotes = dragPreviewNote
    ? notes.map((n) => (n.id === dragPreviewNote.id ? dragPreviewNote : n))
    : notes;

  return (
    <div className="flex flex-col rounded-md border border-[#171A20] bg-[#1E222A] overflow-hidden">
      {/* Compact Editor Sub-Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#16191F] bg-[#262B34] px-3 py-1.5 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-0.5 rounded bg-[#1A1E25] p-0.5">
            {isGuitarOrBass && (
              <button
                type="button"
                onClick={() => setMode('tab-grid')}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  mode === 'tab-grid'
                    ? 'bg-[#E85D2A] text-white'
                    : 'text-[#AEB6C2] hover:text-white'
                }`}
              >
                <Keyboard className="h-3 w-3" />
                Griglia Tab (0–22)
              </button>
            )}
            {isDrum && (
              <button
                type="button"
                onClick={() => setMode('drum-grid')}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  mode === 'drum-grid'
                    ? 'bg-[#E85D2A] text-white'
                    : 'text-[#AEB6C2] hover:text-white'
                }`}
              >
                Griglia Batteria
              </button>
            )}
            {!isDrum && (
              <button
                type="button"
                onClick={() => setMode('piano-roll')}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  mode === 'piano-roll'
                    ? 'bg-[#E85D2A] text-white'
                    : 'text-[#AEB6C2] hover:text-white'
                }`}
              >
                <Music className="h-3 w-3" />
                Piano Roll
              </button>
            )}
          </div>

          <span className="hidden text-[10px] text-[#9BA3B0] xl:inline">
            {mode === 'tab-grid'
              ? 'Clicca una cella e digita il tasto (0–22) · Frecce per muoverti · Canc per eliminare'
              : mode === 'drum-grid'
                ? 'Clicca qualsiasi cella per aggiungere o rimuovere colpi di batteria'
                : 'Clic su area vuota aggiunge nota · Trascina per spostare · Bordo destro cambia durata · Clic destro elimina'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-[10px] text-[#9BA3B0]">
            <span>Zoom</span>
            <input
              type="range"
              min={22}
              max={56}
              step={2}
              value={zoomX}
              onChange={(e) => setZoomX(Number(e.target.value))}
              className="h-1.5 w-16 accent-[#E85D2A]"
            />
          </label>

          <button
            type="button"
            onClick={() => setSoundPreview((v) => !v)}
            title={soundPreview ? 'Disattiva anteprima sonora note' : 'Attiva anteprima sonora note'}
            className={`inline-flex h-6 items-center gap-1 rounded border px-2 text-[10px] font-medium transition-colors ${
              soundPreview
                ? 'border-[#10B981]/40 bg-[#10B981]/15 text-[#A7F3D0]'
                : 'border-white/10 bg-[#1A1E25] text-[#9BA3B0]'
            }`}
          >
            {soundPreview ? (
              <Volume2 className="h-3 w-3" />
            ) : (
              <VolumeX className="h-3 w-3" />
            )}
            Suono
          </button>

          {selectedNoteId && (
            <button
              type="button"
              onClick={() => {
                onChangeNotes(notes.filter((n) => n.id !== selectedNoteId));
                onSelectNote(null);
              }}
              className="inline-flex h-6 items-center gap-1 rounded bg-[#7F1D1D] px-2 text-[10px] font-medium text-[#FEE2E2] hover:bg-[#991B1B]"
            >
              <Trash2 className="h-3 w-3" />
              Elimina
            </button>
          )}
        </div>
      </div>

      {/* Main Scrollable Grid Area */}
      <div
        ref={scrollContainerRef}
        className="relative flex-1 overflow-auto bg-[#191D24]"
        style={
          tall
            ? { maxHeight: '62vh', minHeight: '320px' }
            : { maxHeight: '340px', minHeight: '210px' }
        }
      >
        {/* ============================================================= */}
        {/* MODE A: GUITAR / BASS TABLATURE GRID (GUITAR PRO STYLE)       */}
        {/* ============================================================= */}
        {mode === 'tab-grid' && isGuitarOrBass && (
          <div className="flex min-w-max flex-col">
            {/* Measure Ruler Row */}
            <div className="sticky top-0 z-20 flex border-b border-[#111419] bg-[#242830]">
              <div className="sticky left-0 z-30 flex w-14 shrink-0 items-center justify-center border-r border-[#111419] bg-[#242830] font-mono text-[10px] font-semibold text-[#9BA3B0]">
                TAB
              </div>
              <div className="relative flex" style={{ width: timelineWidth }}>
                {Array.from({ length: totalMeasures }).map((_, mIdx) => (
                  <button
                    key={mIdx}
                    type="button"
                    onClick={() => onSeek(stepToSec(mIdx * stepsPerMeasure))}
                    className="flex h-6 shrink-0 items-center border-r border-white/15 pl-1.5 font-mono text-[10px] text-[#AEB6C2] hover:bg-white/5 hover:text-white"
                    style={{ width: stepsPerMeasure * zoomX }}
                  >
                    {mIdx + 1}
                  </button>
                ))}
              </div>
            </div>

            {/* String Rows */}
            <div className="relative">
              {/* Live Playhead Vertical Line */}
              <div
                className="pointer-events-none absolute top-0 bottom-0 z-10 w-[2px] bg-[#E85D2A]"
                style={{ left: 56 + playheadPx }}
              />

              {tuning.stringNames.map((strName, sIdx) => {
                const stringNum = sIdx + 1;
                return (
                  <div
                    key={stringNum}
                    className="flex items-center border-b border-white/[0.06] last:border-b-0"
                    style={{ height: 32 }}
                  >
                    <div className="sticky left-0 z-20 flex h-full w-14 shrink-0 items-center justify-between border-r border-[#111419] bg-[#262B33] px-2 font-mono text-xs font-bold text-[#E2E8F0]">
                      <span className="text-[10px] text-[#8E98A8]">{stringNum}</span>
                      <span>{strName}</span>
                    </div>

                    <div
                      className="relative flex h-full items-center"
                      style={{ width: timelineWidth }}
                    >
                      {/* Horizontal guitar string wire */}
                      <div
                        className="pointer-events-none absolute right-0 left-0 bg-[#4A5363]"
                        style={{ height: stringNum >= 4 ? 2 : 1 }}
                      />

                      {Array.from({ length: totalSteps }).map((_, stepIdx) => {
                        const cellNote = tabCellMap.get(`${stringNum}:${stepIdx}`);
                        const isCursor =
                          activeTabCell?.stringNum === stringNum &&
                          activeTabCell?.stepIdx === stepIdx;
                        const isSelected = cellNote && cellNote.id === selectedNoteId;
                        const isMeasureEnd = (stepIdx + 1) % stepsPerMeasure === 0;
                        const isBeatStart = stepIdx % Math.max(1, Math.round(stepsPerMeasure / beatsPerMeasure)) === 0;

                        return (
                          <button
                            key={stepIdx}
                            type="button"
                            onClick={() => {
                              setActiveTabCell({ stringNum, stepIdx });
                              if (cellNote) {
                                onSelectNote(cellNote.id);
                                previewNoteSound(cellNote.midi);
                              } else {
                                onSelectNote(null);
                              }
                            }}
                            onDoubleClick={() => {
                              if (cellNote) return;
                              const openMidi = tuning.openMidi[stringNum - 1] ?? 40;
                              const id = createEditorNoteId();
                              onChangeNotes([
                                ...notes,
                                {
                                  id,
                                  midi: openMidi,
                                  startSec: stepToSec(stepIdx),
                                  durationSec: stepSec,
                                  velocity: 0.85,
                                  confidence: 1,
                                  string: stringNum,
                                  fret: 0,
                                },
                              ]);
                              setActiveTabCell({ stringNum, stepIdx });
                              onSelectNote(id);
                              previewNoteSound(openMidi);
                            }}
                            className={`relative flex h-full shrink-0 items-center justify-center border-r transition-colors ${
                              isMeasureEnd
                                ? 'border-white/25'
                                : isBeatStart
                                  ? 'border-white/[0.08]'
                                  : 'border-white/[0.03]'
                            } ${
                              isCursor
                                ? 'bg-[#E85D2A]/25 ring-2 ring-inset ring-[#E85D2A]'
                                : 'hover:bg-white/[0.05]'
                            }`}
                            style={{ width: zoomX }}
                          >
                            {cellNote !== undefined && (
                              <span
                                className={`z-10 inline-flex h-5 min-w-[20px] items-center justify-center rounded px-1 font-mono text-xs font-bold shadow ${
                                  isSelected
                                    ? 'bg-[#E85D2A] text-white'
                                    : 'bg-[#E2E8F0] text-[#111827]'
                                }`}
                              >
                                {cellNote.fret ?? 0}
                              </span>
                            )}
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

        {/* ============================================================= */}
        {/* MODE B: DRUM STEP SEQUENCER GRID                              */}
        {/* ============================================================= */}
        {mode === 'drum-grid' && isDrum && (
          <div className="flex min-w-max flex-col">
            <div className="sticky top-0 z-20 flex border-b border-[#111419] bg-[#242830]">
              <div className="sticky left-0 z-30 flex w-28 shrink-0 items-center justify-center border-r border-[#111419] bg-[#242830] font-mono text-[10px] font-semibold text-[#9BA3B0]">
                BATTERIA
              </div>
              <div className="relative flex" style={{ width: timelineWidth }}>
                {Array.from({ length: totalMeasures }).map((_, mIdx) => (
                  <button
                    key={mIdx}
                    type="button"
                    onClick={() => onSeek(stepToSec(mIdx * stepsPerMeasure))}
                    className="flex h-6 shrink-0 items-center border-r border-white/15 pl-1.5 font-mono text-[10px] text-[#AEB6C2] hover:bg-white/5 hover:text-white"
                    style={{ width: stepsPerMeasure * zoomX }}
                  >
                    {mIdx + 1}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative">
              <div
                className="pointer-events-none absolute top-0 bottom-0 z-10 w-[2px] bg-[#E85D2A]"
                style={{ left: 112 + playheadPx }}
              />

              {DRUM_ROWS.map((piece) => {
                const meta = DRUM_PIECE_META[piece];
                return (
                  <div
                    key={piece}
                    className="flex items-center border-b border-white/[0.06] last:border-b-0"
                    style={{ height: 30 }}
                  >
                    <button
                      type="button"
                      onClick={() => previewNoteSound(meta.midi, piece)}
                      className="sticky left-0 z-20 flex h-full w-28 shrink-0 items-center justify-between border-r border-[#111419] bg-[#262B33] px-2.5 text-left text-[11px] font-medium text-[#E2E8F0] hover:bg-[#323844]"
                    >
                      <span className="truncate">{meta.label}</span>
                      <span className="font-mono text-[9px] text-[#9BA3B0]">
                        {meta.shortLabel}
                      </span>
                    </button>

                    <div className="flex h-full" style={{ width: timelineWidth }}>
                      {Array.from({ length: totalSteps }).map((_, stepIdx) => {
                        const hit = drumCellMap.get(`${piece}:${stepIdx}`);
                        const isMeasureEnd = (stepIdx + 1) % stepsPerMeasure === 0;
                        const beatGroup = Math.floor(
                          stepIdx / Math.max(1, Math.round(stepsPerMeasure / beatsPerMeasure))
                        );

                        return (
                          <button
                            key={stepIdx}
                            type="button"
                            onClick={() => handleToggleDrumCell(piece, stepIdx)}
                            className={`flex h-full shrink-0 items-center justify-center border-r transition-colors ${
                              isMeasureEnd ? 'border-white/25' : 'border-white/[0.05]'
                            } ${
                              beatGroup % 2 === 0 ? 'bg-[#1D2129]' : 'bg-[#181B22]'
                            } hover:bg-white/[0.08]`}
                            style={{ width: zoomX }}
                          >
                            {hit && (
                              <span
                                className={`h-4 w-4 rounded-sm shadow ${
                                  hit.id === selectedNoteId
                                    ? 'bg-[#FBBF24] ring-2 ring-white'
                                    : piece === 'kick'
                                      ? 'bg-[#E85D2A]'
                                      : piece === 'snare'
                                        ? 'bg-[#38BDF8]'
                                        : piece === 'tom'
                                          ? 'bg-[#A78BFA]'
                                          : 'bg-[#F59E0B]'
                                }`}
                              />
                            )}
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

        {/* ============================================================= */}
        {/* MODE C: DAW PIANO ROLL (signal / REAPER STYLE)                */}
        {/* ============================================================= */}
        {mode === 'piano-roll' && !isDrum && (
          <div className="flex min-w-max flex-col">
            {/* Measure Ruler */}
            <div className="sticky top-0 z-20 flex border-b border-[#111419] bg-[#242830]">
              <div className="sticky left-0 z-30 flex w-14 shrink-0 items-center justify-center border-r border-[#111419] bg-[#242830] font-mono text-[10px] font-semibold text-[#9BA3B0]">
                <Plus className="h-3 w-3 mr-0.5 text-[#E85D2A]" />
                MIDI
              </div>
              <div className="relative flex" style={{ width: timelineWidth }}>
                {Array.from({ length: totalMeasures }).map((_, mIdx) => (
                  <button
                    key={mIdx}
                    type="button"
                    onClick={() => onSeek(stepToSec(mIdx * stepsPerMeasure))}
                    className="flex h-6 shrink-0 items-center border-r border-white/15 pl-1.5 font-mono text-[10px] text-[#AEB6C2] hover:bg-white/5 hover:text-white"
                    style={{ width: stepsPerMeasure * zoomX }}
                  >
                    {mIdx + 1}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex">
              {/* Vertical Interactive Piano Keyboard */}
              <div className="sticky left-0 z-20 flex w-14 shrink-0 flex-col border-r border-[#111419]">
                {pianoPitches.map((midi) => {
                  const black = isBlackKey(midi);
                  const isC = midi % 12 === 0;
                  return (
                    <button
                      key={midi}
                      type="button"
                      onClick={() => previewNoteSound(midi)}
                      style={{ height: rowHeight }}
                      className={`flex items-center justify-end border-b border-black/30 pr-1.5 font-mono text-[9px] transition-colors ${
                        black
                          ? 'bg-[#1D2128] text-[#8E98A8] hover:bg-[#313744]'
                          : isC
                            ? 'bg-[#E2E8F0] font-bold text-[#111827] hover:bg-white'
                            : 'bg-[#CBD5E1] text-[#334155] hover:bg-[#E2E8F0]'
                      }`}
                    >
                      {isC || !black ? midiToNoteName(midi) : ''}
                    </button>
                  );
                })}
              </div>

              {/* Interactive Note Canvas */}
              <div
                onClick={handleAddNoteInPianoRoll}
                className="relative cursor-crosshair select-none"
                style={{ width: timelineWidth, height: pianoRollHeight }}
              >
                {/* Horizontal Pitch Rows */}
                {pianoPitches.map((midi, idx) => (
                  <div
                    key={midi}
                    className={`pointer-events-none absolute right-0 left-0 border-b border-white/[0.04] ${
                      isBlackKey(midi) ? 'bg-[#161920]' : 'bg-[#1E222B]'
                    }`}
                    style={{ top: idx * rowHeight, height: rowHeight }}
                  />
                ))}

                {/* Vertical Measure & Beat Grid Lines */}
                {Array.from({ length: totalSteps }).map((_, sIdx) => {
                  const isMeasureStart = sIdx % stepsPerMeasure === 0;
                  const isBeatStart =
                    sIdx % Math.max(1, Math.round(stepsPerMeasure / beatsPerMeasure)) === 0;
                  return (
                    <div
                      key={sIdx}
                      className={`pointer-events-none absolute top-0 bottom-0 border-l ${
                        isMeasureStart
                          ? 'border-white/20'
                          : isBeatStart
                            ? 'border-white/[0.08]'
                            : 'border-white/[0.03]'
                      }`}
                      style={{ left: sIdx * zoomX }}
                    />
                  );
                })}

                {/* Live Playhead */}
                <div
                  className="pointer-events-none absolute top-0 bottom-0 z-20 w-[2px] bg-[#E85D2A]"
                  style={{ left: playheadPx }}
                />

                {/* Editable MIDI Note Bars */}
                {renderNotes.map((n) => {
                  if (n.midi < minMidi || n.midi > maxMidi) return null;
                  const top = (maxMidi - n.midi) * rowHeight + 1;
                  const left = Math.max(0, ((n.startSec - beatOffsetSec) / stepSec) * zoomX);
                  const width = Math.max(16, (n.durationSec / stepSec) * zoomX - 2);
                  const isSelected = n.id === selectedNoteId;

                  return (
                    <div
                      key={n.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectNote(n.id);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onChangeNotes(notes.filter((item) => item.id !== n.id));
                        if (selectedNoteId === n.id) onSelectNote(null);
                      }}
                      onMouseDown={(e) => {
                        if (e.button !== 0) return;
                        e.stopPropagation();
                        onSelectNote(n.id);
                        previewNoteSound(n.midi);
                        dragStateRef.current = {
                          noteId: n.id,
                          kind: 'move',
                          startX: e.clientX,
                          startY: e.clientY,
                          origStartSec: n.startSec,
                          origDurationSec: n.durationSec,
                          origMidi: n.midi,
                          lastPreviewMidi: n.midi,
                        };
                      }}
                      style={{ top, left, width, height: rowHeight - 2 }}
                      title={`${midiToNoteName(n.midi)} · Trascina per spostare, bordo destro per durata, clic destro per eliminare`}
                      className={`group absolute z-10 flex cursor-grab items-center justify-between rounded-[3px] border px-1 font-mono text-[9px] font-semibold active:cursor-grabbing ${
                        isSelected
                          ? 'border-white bg-[#E85D2A] text-white shadow-md'
                          : 'border-[#FDBA74]/60 bg-[#3B82F6]/85 text-white hover:bg-[#2563EB]'
                      }`}
                    >
                      <span className="truncate pointer-events-none">
                        {midiToNoteName(n.midi)}
                      </span>
                      {/* Right-Edge Resize Handle */}
                      <div
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          onSelectNote(n.id);
                          dragStateRef.current = {
                            noteId: n.id,
                            kind: 'resize',
                            startX: e.clientX,
                            startY: e.clientY,
                            origStartSec: n.startSec,
                            origDurationSec: n.durationSec,
                            origMidi: n.midi,
                            lastPreviewMidi: n.midi,
                          };
                        }}
                        className="h-full w-2 shrink-0 cursor-ew-resize rounded-r bg-white/25 opacity-60 hover:opacity-100"
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
