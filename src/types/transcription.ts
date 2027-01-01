import type { StemId, TimeSignature } from './audio';

export type InstrumentProfile =
  | 'guitar'
  | 'bass'
  | 'piano'
  | 'vocals'
  | 'drums'
  | 'other';

export type GuitarTuningId =
  | 'standard-6'
  | 'drop-d'
  | 'eb-standard'
  | 'bass-4'
  | 'bass-5';

export interface GuitarTuningSpec {
  id: GuitarTuningId;
  label: string;
  /** Open string MIDI pitches from String 1 (thinnest/top line) to String N (thickest/bottom line) */
  openMidi: number[];
  stringNames: string[];
  maxFret: number;
}

export const GUITAR_TUNINGS: Record<GuitarTuningId, GuitarTuningSpec> = {
  'standard-6': {
    id: 'standard-6',
    label: 'Chitarra Standard (EADGBE)',
    openMidi: [64, 59, 55, 50, 45, 40], // E4 B3 G3 D3 A2 E2
    stringNames: ['e', 'B', 'G', 'D', 'A', 'E'],
    maxFret: 22,
  },
  'drop-d': {
    id: 'drop-d',
    label: 'Chitarra Drop D (DADGBE)',
    openMidi: [64, 59, 55, 50, 45, 38],
    stringNames: ['e', 'B', 'G', 'D', 'A', 'D'],
    maxFret: 22,
  },
  'eb-standard': {
    id: 'eb-standard',
    label: 'Chitarra Eb (-1 semitono)',
    openMidi: [63, 58, 54, 49, 44, 39],
    stringNames: ['eb', 'Bb', 'Gb', 'Db', 'Ab', 'Eb'],
    maxFret: 22,
  },
  'bass-4': {
    id: 'bass-4',
    label: 'Basso 4 corde (EADG)',
    openMidi: [43, 38, 33, 28], // G2 D2 A1 E1
    stringNames: ['G', 'D', 'A', 'E'],
    maxFret: 20,
  },
  'bass-5': {
    id: 'bass-5',
    label: 'Basso 5 corde (BEADG)',
    openMidi: [43, 38, 33, 28, 23], // G2 D2 A1 E1 B0
    stringNames: ['G', 'D', 'A', 'E', 'B'],
    maxFret: 20,
  },
};

export type DrumPiece = 'kick' | 'snare' | 'hihat' | 'openhat' | 'crash' | 'tom';

export const DRUM_PIECE_META: Record<
  DrumPiece,
  { label: string; shortLabel: string; midi: number; vexKey: string; notehead?: string }
> = {
  kick: { label: 'Cassa', shortLabel: 'BD', midi: 36, vexKey: 'f/4' },
  snare: { label: 'Rullante', shortLabel: 'SD', midi: 38, vexKey: 'c/5' },
  tom: { label: 'Tom', shortLabel: 'TM', midi: 45, vexKey: 'd/5' },
  hihat: { label: 'Hi-Hat chiuso', shortLabel: 'HH', midi: 42, vexKey: 'g/5/x2' },
  openhat: { label: 'Hi-Hat aperto', shortLabel: 'OH', midi: 46, vexKey: 'g/5/x2' },
  crash: { label: 'Crash / Piatti', shortLabel: 'CR', midi: 49, vexKey: 'a/5/x2' },
};

export type QuantizeGrid = 4 | 8 | 16;

export type ScoreViewMode = 'both' | 'tab' | 'staff';

export type TranscriptionStyleProfile =
  | 'auto'
  | 'guitar-lead'
  | 'guitar-distorted'
  | 'guitar-clean'
  | 'bass-mono'
  | 'vocals-mono'
  | 'piano-poly';

export type StereoFocusMode = 'full' | 'center' | 'left' | 'right';

export type FretboardZone = 'auto' | 'low' | 'mid' | 'high';

export const TRANSCRIPTION_PROFILE_OPTIONS: Array<{
  id: TranscriptionStyleProfile;
  label: string;
  hint: string;
}> = [
  { id: 'auto', label: 'Auto (per strumento)', hint: 'Sceglie filtro EQ e soglie ideali per la traccia' },
  { id: 'guitar-lead', label: 'Chitarra Lead / Assolo', hint: 'Isola la melodia principale monofonica eliminando gli accordi ritmici di sottofondo' },
  { id: 'guitar-distorted', label: 'Chitarra Distorta / Metal', hint: 'Taglia fizz e armonici fantasma (+12/+19 st) da overdrive' },
  { id: 'guitar-clean', label: 'Chitarra Pulita / Acustica', hint: 'Massima sensibilità su arpeggi, fingerstyle e accordi puliti' },
  { id: 'bass-mono', label: 'Basso Monofonico', hint: 'Filtro <850 Hz e linea singola pulita senza accordi fantasma' },
  { id: 'vocals-mono', label: 'Voce Monofonica', hint: 'Isola la melodia vocale principale eliminando note doppie' },
  { id: 'piano-poly', label: 'Piano / Polifonico', hint: 'Ampia estensione e polifonia fino a 7 note simultanee' },
];

export const STEREO_FOCUS_OPTIONS: Array<{
  id: StereoFocusMode;
  label: string;
  hint: string;
}> = [
  { id: 'full', label: 'Stereo (L+R)', hint: 'Analizza tutta la traccia stereo' },
  { id: 'center', label: 'Centro (Lead)', hint: 'Estrae la chitarra centrale attenuando le ritmiche doppie L/R' },
  { id: 'left', label: 'Sinistra (L)', hint: 'Isola la chitarra pannata a sinistra' },
  { id: 'right', label: 'Destra (R)', hint: 'Isola la chitarra pannata a destra' },
];

export const FRETBOARD_ZONE_OPTIONS: Array<{
  id: FretboardZone;
  label: string;
  centerFret: number;
  minFret: number;
  maxFret: number;
}> = [
  { id: 'auto', label: 'Manico: Libero', centerFret: 5, minFret: 0, maxFret: 22 },
  { id: 'low', label: 'Tasti 0–5', centerFret: 2.5, minFret: 0, maxFret: 6 },
  { id: 'mid', label: 'Tasti 5–12', centerFret: 8, minFret: 4, maxFret: 13 },
  { id: 'high', label: 'Tasti 12–22', centerFret: 15, minFret: 11, maxFret: 22 },
];

export interface TranscribedNote {
  id: string;
  /** Standard MIDI pitch (21..108) or GM drum note (36, 38, 42, 45, 46, 49) */
  midi: number;
  startSec: number;
  durationSec: number;
  /** Normalized amplitude 0..1 */
  velocity: number;
  /** Model confidence 0..1 used for real-time sensitivity filtering */
  confidence: number;
  /** 1-indexed string (1 = thinnest) for guitar/bass tablature */
  string?: number;
  /** Fret number (0..22) for guitar/bass tablature */
  fret?: number;
  drumPiece?: DrumPiece;
}

export interface LyricWord {
  id: string;
  text: string;
  startSec: number;
  endSec: number;
}

export interface TranscribedTrackData {
  id: string;
  label: string;
  color: string;
  instrument: InstrumentProfile;
  engineUsed:
    | 'yourmt3-local'
    | 'mr-mt3-local'
    | 'dettato-local'
    | 'basic-pitch-onnx'
    | 'drum-onset-dsp'
    | 'polyphonic-dsp'
    | 'manual';
  styleProfile?: TranscriptionStyleProfile;
  stereoFocus?: StereoFocusMode;
  fretboardZone?: FretboardZone;
  tuningId: GuitarTuningId;
  /** Currently visible & user-edited notes */
  notes: TranscribedNote[];
  /** Raw candidate pool with confidence scores for instant threshold filtering without re-running AI */
  rawCandidateNotes: TranscribedNote[];
}

export interface TranscriptionProgress {
  label: string;
  percent: number;
}

export interface TranscriptionProject {
  trackId: string;
  title: string;
  bpm: number;
  timeSignature: TimeSignature;
  beatOffsetSec: number;
  quantize: QuantizeGrid;
  sensitivity: number;
  tracks: Record<string, TranscribedTrackData>;
  lyrics: LyricWord[];
  lyricsLanguage: string;
  lyricsModelUsed?: string;
}

export function stemIdToInstrument(id: StemId | 'mix'): InstrumentProfile {
  if (id === 'vocals') return 'vocals';
  if (id === 'bass') return 'bass';
  if (
    id === 'guitar' ||
    id === 'guitarL' ||
    id === 'guitarR' ||
    id === 'guitarLead'
  ) {
    return 'guitar';
  }
  if (id === 'drums' || id === 'kick' || id === 'snare' || id === 'hihat') {
    return 'drums';
  }
  if (id === 'piano') return 'piano';
  return 'other';
}

export function defaultTuningForInstrument(inst: InstrumentProfile): GuitarTuningId {
  return inst === 'bass' ? 'bass-4' : 'standard-6';
}

const NOTE_NAMES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiToNoteName(midi: number): string {
  const clamped = Math.max(0, Math.min(127, Math.round(midi)));
  const name = NOTE_NAMES_SHARP[clamped % 12];
  const oct = Math.floor(clamped / 12) - 1;
  return `${name}${oct}`;
}

export function midiToVexKey(midi: number): { key: string; accidental?: string } {
  const clamped = Math.max(21, Math.min(108, Math.round(midi)));
  const pc = clamped % 12;
  const oct = Math.floor(clamped / 12) - 1;
  const map: { letter: string; acc?: string }[] = [
    { letter: 'c' },
    { letter: 'c', acc: '#' },
    { letter: 'd' },
    { letter: 'd', acc: '#' },
    { letter: 'e' },
    { letter: 'f' },
    { letter: 'f', acc: '#' },
    { letter: 'g' },
    { letter: 'g', acc: '#' },
    { letter: 'a' },
    { letter: 'a', acc: '#' },
    { letter: 'b' },
  ];
  const item = map[pc];
  return {
    key: `${item.letter}${item.acc ?? ''}/${oct}`,
    accidental: item.acc,
  };
}
