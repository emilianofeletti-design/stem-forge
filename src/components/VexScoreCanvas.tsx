import React, { useEffect, useRef, useState } from 'react';
import {
  Accidental,
  Annotation,
  Beam,
  Dot,
  Formatter,
  Renderer,
  Stave,
  StaveConnector,
  StaveNote,
  TabNote,
  TabStave,
  Voice,
} from 'vexflow/bravura';
import type { QuantizedMeasure } from '../audio/scoreQuantizer';
import {
  DRUM_PIECE_META,
  GUITAR_TUNINGS,
  midiToVexKey,
  type GuitarTuningId,
  type InstrumentProfile,
  type ScoreViewMode,
  type TranscribedNote,
} from '../types/transcription';

interface MeasureCardProps {
  measure: QuantizedMeasure;
  isFirstInRow: boolean;
  isFirstMeasure: boolean;
  instrument: InstrumentProfile;
  tuningId: GuitarTuningId;
  viewMode: ScoreViewMode;
  timeSignature: string;
  selectedNoteId: string | null;
  isActiveMeasure: boolean;
  fontsReady: boolean;
  onSelectNote: (note: TranscribedNote) => void;
  onSeekMeasure: (startSec: number) => void;
}

const MeasureCard: React.FC<MeasureCardProps> = React.memo(
  ({
    measure,
    isFirstInRow,
    isFirstMeasure,
    instrument,
    tuningId,
    viewMode,
    timeSignature,
    selectedNoteId,
    isActiveMeasure,
    fontsReady,
    onSelectNote,
    onSeekMeasure,
  }) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const noteMapRef = useRef<Map<string, TranscribedNote>>(new Map());

    const isGuitarOrBass = instrument === 'guitar' || instrument === 'bass';
    const showStaff = !isGuitarOrBass || viewMode === 'both' || viewMode === 'staff';
    const showTab = isGuitarOrBass && (viewMode === 'both' || viewMode === 'tab');
    const tuning = GUITAR_TUNINGS[tuningId];
    const width = isFirstInRow ? 310 : 265;
    const height = showStaff && showTab ? 228 : showTab ? 132 : 124;

    useEffect(() => {
      const host = containerRef.current;
      if (!host) return;
      host.innerHTML = '';
      noteMapRef.current.clear();

      try {
        const renderer = new Renderer(host, Renderer.Backends.SVG);
        renderer.resize(width, height);
        const context = renderer.getContext();
        context.setFont('Arial', 10);

        const staveX = isFirstInRow ? 14 : 2;
        const staveW = width - staveX - 4;
        const clef =
          instrument === 'drums'
            ? 'percussion'
            : instrument === 'bass'
              ? 'bass'
              : 'treble';

        let notationStave: Stave | null = null;
        let tabStave: TabStave | null = null;

        if (showStaff) {
          notationStave = new Stave(staveX, 16, staveW);
          if (isFirstInRow) notationStave.addClef(clef);
          if (isFirstMeasure) notationStave.addTimeSignature(timeSignature);
          notationStave.setContext(context).draw();
        }

        if (showTab) {
          const tabY = showStaff ? 116 : 18;
          tabStave = new TabStave(staveX, tabY, staveW, {
            numLines: tuning.openMidi.length,
          });
          if (isFirstInRow) tabStave.addTabGlyph();
          tabStave.setContext(context).draw();
        }

        if (notationStave && tabStave && isFirstInRow) {
          const connector = new StaveConnector(notationStave, tabStave);
          connector.setType(StaveConnector.type.SINGLE_LEFT);
          connector.setContext(context).draw();
        }

        const staffNotes: StaveNote[] = [];
        const tabNotes: TabNote[] = [];
        const slotRefs: Array<{
          staveNote?: StaveNote;
          tabNote?: TabNote;
          primaryNote?: TranscribedNote;
        }> = [];

        for (const slot of measure.slots) {
          const isSelected =
            !slot.isRest &&
            selectedNoteId !== null &&
            slot.notes.some((n) => n.id === selectedNoteId);
          const primaryNote = slot.notes[0];

          if (showStaff) {
            if (slot.isRest || slot.notes.length === 0) {
              const restKey = clef === 'bass' ? 'd/3' : 'b/4';
              const sn = new StaveNote({
                keys: [restKey],
                duration: slot.vexDuration,
                clef,
              });
              if (slot.dotted) Dot.buildAndAttach([sn]);
              staffNotes.push(sn);
              slotRefs.push({ staveNote: sn });
            } else if (instrument === 'drums') {
              const drumKeys = slot.notes.map((n) => {
                const piece = n.drumPiece ?? 'snare';
                return DRUM_PIECE_META[piece]?.vexKey ?? 'c/5';
              });
              const sn = new StaveNote({
                keys: drumKeys,
                duration: slot.vexDuration,
                clef: 'percussion',
              });
              if (slot.dotted) Dot.buildAndAttach([sn]);
              if (isSelected) {
                sn.setStyle({ fillStyle: '#E85D2A', strokeStyle: '#E85D2A' });
              }
              staffNotes.push(sn);
              slotRefs.push({ staveNote: sn, primaryNote });
            } else {
              const sortedChord = [...slot.notes].sort((a, b) => a.midi - b.midi);
              const parsed = sortedChord.map((n) => midiToVexKey(n.midi));
              const sn = new StaveNote({
                keys: parsed.map((p) => p.key),
                duration: slot.vexDuration,
                clef,
              });
              parsed.forEach((p, idx) => {
                if (p.accidental) {
                  sn.addModifier(new Accidental(p.accidental), idx);
                }
              });
              if (slot.dotted) Dot.buildAndAttach([sn]);
              if (slot.lyricText) {
                const ann = new Annotation(slot.lyricText)
                  .setFont('Arial', 10, 'normal')
                  .setVerticalJustification(Annotation.VerticalJustify.BOTTOM);
                sn.addModifier(ann, 0);
              }
              if (isSelected) {
                sn.setStyle({ fillStyle: '#E85D2A', strokeStyle: '#E85D2A' });
              }
              staffNotes.push(sn);
              slotRefs.push({ staveNote: sn, primaryNote });
            }
          }

          if (showTab) {
            if (slot.isRest || slot.notes.length === 0) {
              // Represent rests in tablature as invisible spacer tab notes so alignment stays locked
              const tn = new TabNote({
                positions: [{ str: 1, fret: '' }],
                duration: slot.vexDuration.replace(/r$/, ''),
              });
              tn.setStyle({ fillStyle: 'transparent', strokeStyle: 'transparent' });
              tabNotes.push(tn);
              if (!showStaff) slotRefs.push({ tabNote: tn });
              else slotRefs[slotRefs.length - 1].tabNote = tn;
            } else {
              const usedStr = new Set<number>();
              const positions = slot.notes
                .filter((n) => {
                  const s = Math.max(1, Math.min(tuning.openMidi.length, n.string ?? 1));
                  if (usedStr.has(s)) return false;
                  usedStr.add(s);
                  return true;
                })
                .map((n) => ({
                  str: Math.max(1, Math.min(tuning.openMidi.length, n.string ?? 1)),
                  fret: Math.max(0, Math.min(tuning.maxFret, n.fret ?? 0)),
                }));

              const tn = new TabNote({
                positions: positions.length > 0 ? positions : [{ str: 1, fret: 0 }],
                duration: slot.vexDuration,
              });
              if (isSelected) {
                tn.setStyle({ fillStyle: '#E85D2A', strokeStyle: '#E85D2A' });
              }
              tabNotes.push(tn);
              if (!showStaff) slotRefs.push({ tabNote: tn, primaryNote });
              else slotRefs[slotRefs.length - 1].tabNote = tn;
            }
          }
        }

        const formatWidth = Math.max(120, staveW - (isFirstInRow ? 68 : 26));
        const voicesToFormat: Voice[] = [];

        let staffVoice: Voice | null = null;
        let tabVoice: Voice | null = null;

        if (showStaff && notationStave && staffNotes.length > 0) {
          staffVoice = new Voice({
            numBeats: measure.beatsPerMeasure,
            beatValue: measure.beatUnit,
          });
          staffVoice.setMode(Voice.Mode.SOFT);
          staffVoice.addTickables(staffNotes);
          voicesToFormat.push(staffVoice);
        }

        if (showTab && tabStave && tabNotes.length > 0) {
          tabVoice = new Voice({
            numBeats: measure.beatsPerMeasure,
            beatValue: measure.beatUnit,
          });
          tabVoice.setMode(Voice.Mode.SOFT);
          tabVoice.addTickables(tabNotes);
          voicesToFormat.push(tabVoice);
        }

        if (voicesToFormat.length > 0) {
          const formatter = new Formatter();
          voicesToFormat.forEach((v) => formatter.joinVoices([v]));
          formatter.format(voicesToFormat, formatWidth);
        }

        if (staffVoice && notationStave) {
          const beamable = staffNotes.filter((n) => {
            if (n.isRest()) return false;
            const d = n.getDuration();
            return d === '8' || d === '16' || d === '32';
          });
          let beams: Beam[] = [];
          if (beamable.length >= 2) {
            try {
              beams = Beam.generateBeams(beamable);
            } catch {
              beams = [];
            }
          }
          staffVoice.draw(context, notationStave);
          beams.forEach((b) => b.setContext(context).draw());
        }

        if (tabVoice && tabStave) {
          tabVoice.draw(context, tabStave);
        }

        // Tag clickable SVG groups so clicking any notehead or tab fret selects it for editing
        for (const ref of slotRefs) {
          if (!ref.primaryNote) continue;
          const noteId = ref.primaryNote.id;
          noteMapRef.current.set(noteId, ref.primaryNote);

          const attachAttr = (el: SVGElement | null | undefined) => {
            if (!el) return;
            el.setAttribute('data-note-id', noteId);
            el.style.cursor = 'pointer';
          };

          attachAttr(ref.staveNote?.getSVGElement());
          attachAttr(ref.tabNote?.getSVGElement());
        }
      } catch (err) {
        console.warn('[StemForge VexFlow] Errore disegno battuta:', err);
      }
    }, [
      measure,
      isFirstInRow,
      isFirstMeasure,
      instrument,
      tuningId,
      tuning.openMidi.length,
      tuning.maxFret,
      viewMode,
      timeSignature,
      selectedNoteId,
      fontsReady,
      width,
      height,
      showStaff,
      showTab,
    ]);

    const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | SVGElement | null;
      const noteEl = target?.closest?.('[data-note-id]') as Element | null;
      if (noteEl) {
        const id = noteEl.getAttribute('data-note-id');
        if (id) {
          const found = noteMapRef.current.get(id);
          if (found) {
            e.stopPropagation();
            onSelectNote(found);
            return;
          }
        }
      }
      onSeekMeasure(measure.startSec);
    };

    return (
      <div
        onClick={handleClick}
        className={`relative shrink-0 select-none transition-colors ${
          isActiveMeasure
            ? 'bg-[#FFF4EE] ring-2 ring-inset ring-[#E85D2A]'
            : 'bg-[#F8F9FB] hover:bg-[#F2F4F8]'
        }`}
        style={{ width }}
        title={`Battuta ${measure.measureIndex + 1} · Clicca su una nota per editarla o sullo sfondo per spostare il playhead`}
      >
        <span
          className={`pointer-events-none absolute top-1 left-2 font-mono text-[9px] font-semibold ${
            isActiveMeasure ? 'text-[#C2410C]' : 'text-[#64748B]'
          }`}
        >
          {measure.measureIndex + 1}
        </span>
        <div ref={containerRef} className="w-full" />
      </div>
    );
  }
);

MeasureCard.displayName = 'MeasureCard';

interface VexScoreCanvasProps {
  measures: QuantizedMeasure[];
  instrument: InstrumentProfile;
  tuningId: GuitarTuningId;
  viewMode: ScoreViewMode;
  timeSignature: string;
  currentTime: number;
  isPlaying: boolean;
  selectedNoteId: string | null;
  onSelectNote: (note: TranscribedNote) => void;
  onSeek: (sec: number) => void;
}

export const VexScoreCanvas: React.FC<VexScoreCanvasProps> = ({
  measures,
  instrument,
  tuningId,
  viewMode,
  timeSignature,
  currentTime,
  isPlaying,
  selectedNoteId,
  onSelectNote,
  onSeek,
}) => {
  const [fontsReady, setFontsReady] = useState(false);

  useEffect(() => {
    let active = true;
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (active) setFontsReady(true);
      });
    } else {
      setFontsReady(true);
    }
    return () => {
      active = false;
    };
  }, []);

  const activeMeasureIdx = measures.findIndex(
    (m) => currentTime >= m.startSec - 0.02 && currentTime < m.endSec
  );

  const activeRowRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledRowRef = useRef<number>(-1);

  const measuresPerRow = 4;
  const activeRowIdx = activeMeasureIdx >= 0 ? Math.floor(activeMeasureIdx / measuresPerRow) : -1;

  useEffect(() => {
    if (!isPlaying || activeRowIdx < 0 || activeRowIdx === lastScrolledRowRef.current) {
      return;
    }
    lastScrolledRowRef.current = activeRowIdx;
    activeRowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [isPlaying, activeRowIdx]);

  if (measures.length === 0) {
    return (
      <div className="flex min-h-[160px] items-center justify-center rounded border border-[#171A20] bg-[#1F232A] p-6 text-xs text-[#9BA3B0]">
        Nessuna battuta generata.
      </div>
    );
  }

  const rows: QuantizedMeasure[][] = [];
  for (let i = 0; i < measures.length; i += measuresPerRow) {
    rows.push(measures.slice(i, i + measuresPerRow));
  }

  return (
    <div className="print-score-sheet overflow-x-auto rounded-md border border-[#171A20] bg-[#F8F9FB] p-3 text-[#111827] shadow-inner print:border-0 print:p-0">
      <div className="flex flex-col gap-3">
        {rows.map((rowMeasures, rowIdx) => (
          <div
            key={rowIdx}
            ref={rowIdx === activeRowIdx ? activeRowRef : undefined}
            className="flex flex-nowrap items-stretch border-b border-[#E2E8F0] pb-2 last:border-b-0 last:pb-0"
          >
            {rowMeasures.map((m, idxInRow) => (
              <MeasureCard
                key={m.measureIndex}
                measure={m}
                isFirstInRow={idxInRow === 0}
                isFirstMeasure={m.measureIndex === 0}
                instrument={instrument}
                tuningId={tuningId}
                viewMode={viewMode}
                timeSignature={timeSignature}
                selectedNoteId={selectedNoteId}
                isActiveMeasure={m.measureIndex === activeMeasureIdx}
                fontsReady={fontsReady}
                onSelectNote={onSelectNote}
                onSeekMeasure={onSeek}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
};
