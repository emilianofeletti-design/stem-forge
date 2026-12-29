export type StemId = 'vocals' | 'drums' | 'bass' | 'other';

export type EQFilterType =
  | 'peaking'
  | 'lowshelf'
  | 'highshelf'
  | 'highpass'
  | 'lowpass'
  | 'bandpass'
  | 'notch';

export interface EQBand {
  id: number; // 1..6
  label: string;
  enabled: boolean;
  type: EQFilterType;
  frequency: number; // 20 to 20000 Hz
  gain: number; // -18 to +18 dB (used by peaking, lowshelf, highshelf)
  q: number; // 0.2 to 12
}

export interface ParametricEQ {
  enabled: boolean;
  bands: EQBand[];
}

export const EQ_FILTER_TYPES: Array<{
  type: EQFilterType;
  label: string;
  shortLabel: string;
  usesGain: boolean;
}> = [
  { type: 'peaking', label: 'Campana (Bell)', shortLabel: 'Bell', usesGain: true },
  { type: 'lowshelf', label: 'Low Shelf', shortLabel: 'Low Shelf', usesGain: true },
  { type: 'highshelf', label: 'High Shelf', shortLabel: 'High Shelf', usesGain: true },
  { type: 'highpass', label: 'Taglia Bassi (HPF)', shortLabel: 'HPF', usesGain: false },
  { type: 'lowpass', label: 'Taglia Alti (LPF)', shortLabel: 'LPF', usesGain: false },
  { type: 'bandpass', label: 'Passa Banda (BPF)', shortLabel: 'BPF', usesGain: false },
  { type: 'notch', label: 'Notch (Elimina)', shortLabel: 'Notch', usesGain: false },
];

export const BAND_COLORS = [
  '#F43F5E', // Band 1 - Sub / HPF
  '#FB923C', // Band 2 - Bass / Low Shelf
  '#FACC15', // Band 3 - Low-Mid
  '#34D399', // Band 4 - Mid
  '#38BDF8', // Band 5 - High-Mid
  '#C084FC', // Band 6 - Air / High Shelf
];

export function createDefaultEq(): ParametricEQ {
  return {
    enabled: true,
    bands: [
      { id: 1, label: 'Banda 1', enabled: false, type: 'highpass', frequency: 32, gain: 0, q: 0.71 },
      { id: 2, label: 'Banda 2', enabled: true, type: 'lowshelf', frequency: 95, gain: 0, q: 0.71 },
      { id: 3, label: 'Banda 3', enabled: true, type: 'peaking', frequency: 320, gain: 0, q: 1.2 },
      { id: 4, label: 'Banda 4', enabled: true, type: 'peaking', frequency: 1200, gain: 0, q: 1.1 },
      { id: 5, label: 'Banda 5', enabled: true, type: 'peaking', frequency: 4200, gain: 0, q: 1.2 },
      { id: 6, label: 'Banda 6', enabled: true, type: 'highshelf', frequency: 10000, gain: 0, q: 0.71 },
    ],
  };
}

export function cloneEq(eq: ParametricEQ): ParametricEQ {
  return {
    enabled: eq.enabled,
    bands: eq.bands.map((b) => ({ ...b })),
  };
}

export function isEqModified(eq: ParametricEQ): boolean {
  if (!eq.enabled) return false;
  return eq.bands.some((b) => {
    if (!b.enabled) return false;
    if (b.type === 'highpass' || b.type === 'lowpass' || b.type === 'bandpass' || b.type === 'notch') {
      return true;
    }
    return Math.abs(b.gain) > 0.05;
  });
}

export interface EQPreset {
  id: string;
  name: string;
  bands: EQBand[];
}

export const EQ_PRESETS: EQPreset[] = [
  {
    id: 'flat',
    name: 'Neutro (Flat)',
    bands: createDefaultEq().bands,
  },
  {
    id: 'vocal-presence',
    name: 'Presenza Voce',
    bands: [
      { id: 1, label: 'Banda 1', enabled: true, type: 'highpass', frequency: 85, gain: 0, q: 0.75 },
      { id: 2, label: 'Banda 2', enabled: true, type: 'peaking', frequency: 240, gain: -2.5, q: 1.4 },
      { id: 3, label: 'Banda 3', enabled: true, type: 'peaking', frequency: 850, gain: -1.0, q: 1.2 },
      { id: 4, label: 'Banda 4', enabled: true, type: 'peaking', frequency: 3200, gain: 3.5, q: 1.3 },
      { id: 5, label: 'Banda 5', enabled: true, type: 'peaking', frequency: 6500, gain: 1.5, q: 1.8 },
      { id: 6, label: 'Banda 6', enabled: true, type: 'highshelf', frequency: 11000, gain: 3.0, q: 0.71 },
    ],
  },
  {
    id: 'drum-punch',
    name: 'Punch Batteria',
    bands: [
      { id: 1, label: 'Banda 1', enabled: true, type: 'highpass', frequency: 34, gain: 0, q: 0.8 },
      { id: 2, label: 'Banda 2', enabled: true, type: 'peaking', frequency: 68, gain: 4.0, q: 1.3 },
      { id: 3, label: 'Banda 3', enabled: true, type: 'peaking', frequency: 420, gain: -3.5, q: 1.5 },
      { id: 4, label: 'Banda 4', enabled: true, type: 'peaking', frequency: 2400, gain: 2.5, q: 1.4 },
      { id: 5, label: 'Banda 5', enabled: true, type: 'peaking', frequency: 5200, gain: 2.0, q: 1.6 },
      { id: 6, label: 'Banda 6', enabled: true, type: 'highshelf', frequency: 10500, gain: 3.5, q: 0.71 },
    ],
  },
  {
    id: 'clean-sub',
    name: 'Sub Basso Pulito',
    bands: [
      { id: 1, label: 'Banda 1', enabled: true, type: 'highpass', frequency: 28, gain: 0, q: 0.71 },
      { id: 2, label: 'Banda 2', enabled: true, type: 'peaking', frequency: 72, gain: 4.5, q: 1.2 },
      { id: 3, label: 'Banda 3', enabled: true, type: 'peaking', frequency: 210, gain: -2.0, q: 1.4 },
      { id: 4, label: 'Banda 4', enabled: true, type: 'peaking', frequency: 780, gain: 2.5, q: 1.3 },
      { id: 5, label: 'Banda 5', enabled: true, type: 'lowpass', frequency: 2800, gain: 0, q: 0.75 },
      { id: 6, label: 'Banda 6', enabled: false, type: 'highshelf', frequency: 10000, gain: 0, q: 0.71 },
    ],
  },
  {
    id: 'master-air',
    name: 'Mastering Aria',
    bands: [
      { id: 1, label: 'Banda 1', enabled: true, type: 'highpass', frequency: 28, gain: 0, q: 0.71 },
      { id: 2, label: 'Banda 2', enabled: true, type: 'lowshelf', frequency: 85, gain: 2.0, q: 0.71 },
      { id: 3, label: 'Banda 3', enabled: true, type: 'peaking', frequency: 340, gain: -1.5, q: 1.3 },
      { id: 4, label: 'Banda 4', enabled: true, type: 'peaking', frequency: 1800, gain: 0.5, q: 1.0 },
      { id: 5, label: 'Banda 5', enabled: true, type: 'peaking', frequency: 5400, gain: 1.5, q: 1.2 },
      { id: 6, label: 'Banda 6', enabled: true, type: 'highshelf', frequency: 12000, gain: 3.0, q: 0.71 },
    ],
  },
  {
    id: 'analog-warm',
    name: 'Calore Analogico',
    bands: [
      { id: 1, label: 'Banda 1', enabled: false, type: 'highpass', frequency: 30, gain: 0, q: 0.71 },
      { id: 2, label: 'Banda 2', enabled: true, type: 'lowshelf', frequency: 140, gain: 3.5, q: 0.65 },
      { id: 3, label: 'Banda 3', enabled: true, type: 'peaking', frequency: 500, gain: 1.0, q: 0.9 },
      { id: 4, label: 'Banda 4', enabled: true, type: 'peaking', frequency: 2600, gain: -2.0, q: 1.1 },
      { id: 5, label: 'Banda 5', enabled: true, type: 'highshelf', frequency: 8000, gain: -2.5, q: 0.71 },
      { id: 6, label: 'Banda 6', enabled: true, type: 'lowpass', frequency: 15500, gain: 0, q: 0.71 },
    ],
  },
  {
    id: 'radio-lofi',
    name: 'Radio / Lo-Fi',
    bands: [
      { id: 1, label: 'Banda 1', enabled: true, type: 'highpass', frequency: 340, gain: 0, q: 1.1 },
      { id: 2, label: 'Banda 2', enabled: false, type: 'lowshelf', frequency: 95, gain: 0, q: 0.71 },
      { id: 3, label: 'Banda 3', enabled: true, type: 'peaking', frequency: 980, gain: 4.0, q: 1.5 },
      { id: 4, label: 'Banda 4', enabled: true, type: 'peaking', frequency: 2100, gain: 2.5, q: 1.6 },
      { id: 5, label: 'Banda 5', enabled: true, type: 'lowpass', frequency: 3400, gain: 0, q: 1.0 },
      { id: 6, label: 'Banda 6', enabled: false, type: 'highshelf', frequency: 10000, gain: 0, q: 0.71 },
    ],
  },
];

export interface StemControlState {
  id: StemId;
  label: string;
  shortDesc: string;
  color: string;
  mutedColor: string;
  volume: number; // 0 to 1.5 (1.0 = 0 dB)
  pan: number; // -1 (L) to +1 (R)
  muted: boolean;
  solo: boolean;
  reverbSend: number; // 0 to 1
  eq: ParametricEQ;
}

export type ReverbPresetId = 'studio' | 'hall' | 'plate' | 'ambient';

export interface ReverbSettings {
  enabled: boolean;
  preset: ReverbPresetId;
  wet: number; // 0 to 1
  decay: number; // 0.4 to 5.5 seconds
  damping: number; // 1200 to 14000 Hz
}

export interface MasterEffectsState {
  volume: number; // 0 to 1.25
  playbackRate: number; // 0.75 to 1.25
  pitchSemitones: number; // -12 to +12 semitones
  pitchCents: number; // -50 to +50 fine tune cents
  pitchPreserveTempo: boolean; // true = independent pitch shift, false = analog varispeed
  eq: ParametricEQ;
  reverb: ReverbSettings;
}

export interface SeparatedTrack {
  id: string;
  title: string;
  artist: string;
  sourceType: 'youtube' | 'file' | 'capture';
  sourceUrl?: string;
  thumbnailUrl?: string;
  duration: number;
  sampleRate: number;
  bpm?: number;
  stems: Record<StemId, AudioBuffer>;
  peaks: Record<StemId, Float32Array>;
  masterPeaks: Float32Array;
}

export interface SeparationProgress {
  stage: 'decoding' | 'analyzing' | 'separating' | 'finalizing';
  label: string;
  percent: number;
}

export interface YouTubeMetadata {
  videoId: string;
  url: string;
  title: string;
  author: string;
  thumbnailUrl: string;
}

export interface MixPreset {
  id: string;
  name: string;
  description: string;
  stemVolumes: Record<StemId, number>;
  stemReverb: Record<StemId, number>;
  masterEqPresetId: string;
  reverb: Partial<ReverbSettings>;
}

export const STEM_ORDER: StemId[] = ['vocals', 'drums', 'bass', 'other'];

export function createInitialStemControls(): Record<StemId, StemControlState> {
  return {
    vocals: {
      id: 'vocals',
      label: 'Voce',
      shortDesc: 'Linea vocale e formanti centrali',
      color: '#F07144',
      mutedColor: '#4A3832',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      reverbSend: 0.2,
      eq: createDefaultEq(),
    },
    drums: {
      id: 'drums',
      label: 'Batteria',
      shortDesc: 'Transienti percussivi, cassa, rullante e piatti',
      color: '#38BDF8',
      mutedColor: '#2B3E4A',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      reverbSend: 0.08,
      eq: createDefaultEq(),
    },
    bass: {
      id: 'bass',
      label: 'Basso',
      shortDesc: 'Sub-bassi e armoniche gravi',
      color: '#34D399',
      mutedColor: '#29423A',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      reverbSend: 0,
      eq: createDefaultEq(),
    },
    other: {
      id: 'other',
      label: 'Strumenti',
      shortDesc: 'Armonia, synth, chitarre e tastiere stereo',
      color: '#C084FC',
      mutedColor: '#3E3348',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      reverbSend: 0.25,
      eq: createDefaultEq(),
    },
  };
}

export function createInitialMasterFx(): MasterEffectsState {
  return {
    volume: 0.92,
    playbackRate: 1,
    pitchSemitones: 0,
    pitchCents: 0,
    pitchPreserveTempo: true,
    eq: createDefaultEq(),
    reverb: {
      enabled: true,
      preset: 'studio',
      wet: 0.22,
      decay: 1.8,
      damping: 6800,
    },
  };
}

export const INITIAL_STEM_CONTROLS: Record<StemId, StemControlState> =
  createInitialStemControls();

export const INITIAL_MASTER_FX: MasterEffectsState = createInitialMasterFx();

export const MIX_PRESETS: MixPreset[] = [
  {
    id: 'original',
    name: 'Mix Originale',
    description: 'Bilanciamento neutro di tutte le 4 tracce',
    stemVolumes: { vocals: 1, drums: 1, bass: 1, other: 1 },
    stemReverb: { vocals: 0.18, drums: 0.06, bass: 0, other: 0.22 },
    masterEqPresetId: 'flat',
    reverb: { enabled: true, wet: 0.18, preset: 'studio', decay: 1.6 },
  },
  {
    id: 'karaoke',
    name: 'Strumentale',
    description: 'Rimuove la voce mantenendo base completa',
    stemVolumes: { vocals: 0, drums: 1.05, bass: 1.05, other: 1.05 },
    stemReverb: { vocals: 0, drums: 0.08, bass: 0, other: 0.25 },
    masterEqPresetId: 'master-air',
    reverb: { enabled: true, wet: 0.2, preset: 'studio', decay: 1.8 },
  },
  {
    id: 'acapella',
    name: 'Solo Voce',
    description: 'Isola la voce con EQ presenza e riverbero plate',
    stemVolumes: { vocals: 1.15, drums: 0, bass: 0, other: 0 },
    stemReverb: { vocals: 0.45, drums: 0, bass: 0, other: 0 },
    masterEqPresetId: 'vocal-presence',
    reverb: { enabled: true, wet: 0.35, preset: 'plate', decay: 2.2 },
  },
  {
    id: 'rhythm',
    name: 'Sezione Ritmica',
    description: 'Focus su batteria e basso con punch extra',
    stemVolumes: { vocals: 0, drums: 1.12, bass: 1.15, other: 0.15 },
    stemReverb: { vocals: 0, drums: 0.1, bass: 0, other: 0.15 },
    masterEqPresetId: 'drum-punch',
    reverb: { enabled: true, wet: 0.12, preset: 'studio', decay: 1.1 },
  },
  {
    id: 'ambient',
    name: 'Spazio Ambient',
    description: 'Atmosfera estesa con calore analogico e riverbero',
    stemVolumes: { vocals: 0.95, drums: 0.45, bass: 0.85, other: 1.15 },
    stemReverb: { vocals: 0.65, drums: 0.25, bass: 0.05, other: 0.8 },
    masterEqPresetId: 'analog-warm',
    reverb: { enabled: true, wet: 0.55, preset: 'ambient', decay: 4.0 },
  },
];
