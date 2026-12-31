export type StemId =
  | 'vocals'
  | 'drums'
  | 'kick'
  | 'snare'
  | 'hihat'
  | 'bass'
  | 'guitar'
  | 'guitarL'
  | 'guitarR'
  | 'guitarLead'
  | 'piano'
  | 'other';

export type SeparationMode = '4-stems' | '6-stems' | '8-stems' | '10-stems';
export type SeparationEngine = 'server' | 'cascade-fast' | 'cascade' | 'htdemucs' | 'fast';
export type Stage1Profile = 'metal' | 'balanced' | 'ensemble';

export const ALL_STEM_IDS: StemId[] = [
  'vocals',
  'drums',
  'kick',
  'snare',
  'hihat',
  'bass',
  'guitar',
  'guitarL',
  'guitarR',
  'guitarLead',
  'piano',
  'other',
];

export const SEPARATION_MODE_CONFIG: Record<
  SeparationMode,
  {
    id: SeparationMode;
    label: string;
    shortLabel: string;
    description: string;
    stems: StemId[];
  }
> = {
  '4-stems': {
    id: '4-stems',
    label: '4 Stem',
    shortLabel: '4 Stem',
    description: 'Voce, Batteria, Basso, Strumenti',
    stems: ['vocals', 'drums', 'bass', 'other'],
  },
  '6-stems': {
    id: '6-stems',
    label: '6 Stem',
    shortLabel: '6 Stem',
    description: 'Voce, Batteria, Basso, Chitarra, Piano, Altri',
    stems: ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'],
  },
  '8-stems': {
    id: '8-stems',
    label: '8 Stem',
    shortLabel: '8 Stem',
    description: '6 Stem + Cassa, Rullante/Tom e Piatti/Hi-Hat separati',
    stems: ['vocals', 'kick', 'snare', 'hihat', 'bass', 'guitar', 'piano', 'other'],
  },
  '10-stems': {
    id: '10-stems',
    label: '10 Stem Pro',
    shortLabel: '10 Stem Pro',
    description: 'Batteria divisa + 3 Chitarre (Ritmica L, Ritmica R, Solista)',
    stems: [
      'vocals',
      'kick',
      'snare',
      'hihat',
      'bass',
      'guitarL',
      'guitarR',
      'guitarLead',
      'piano',
      'other',
    ],
  },
};

export const SEPARATION_MODE_ORDER: SeparationMode[] = [
  '4-stems',
  '6-stems',
  '8-stems',
  '10-stems',
];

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
    id: 'kick-sub',
    name: 'Cassa Sub & Click',
    bands: [
      { id: 1, label: 'Banda 1', enabled: true, type: 'highpass', frequency: 30, gain: 0, q: 0.8 },
      { id: 2, label: 'Banda 2', enabled: true, type: 'peaking', frequency: 58, gain: 5.0, q: 1.3 },
      { id: 3, label: 'Banda 3', enabled: true, type: 'peaking', frequency: 260, gain: -4.5, q: 1.6 },
      { id: 4, label: 'Banda 4', enabled: true, type: 'peaking', frequency: 3100, gain: 3.0, q: 1.8 },
      { id: 5, label: 'Banda 5', enabled: true, type: 'lowpass', frequency: 6200, gain: 0, q: 0.75 },
      { id: 6, label: 'Banda 6', enabled: false, type: 'highshelf', frequency: 10000, gain: 0, q: 0.71 },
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
    id: 'guitar-piano',
    name: 'Chitarra & Piano Nitidi',
    bands: [
      { id: 1, label: 'Banda 1', enabled: true, type: 'highpass', frequency: 95, gain: 0, q: 0.75 },
      { id: 2, label: 'Banda 2', enabled: true, type: 'peaking', frequency: 280, gain: -2.0, q: 1.3 },
      { id: 3, label: 'Banda 3', enabled: true, type: 'peaking', frequency: 1400, gain: 2.0, q: 1.1 },
      { id: 4, label: 'Banda 4', enabled: true, type: 'peaking', frequency: 3400, gain: 3.0, q: 1.3 },
      { id: 5, label: 'Banda 5', enabled: true, type: 'highshelf', frequency: 8500, gain: 2.5, q: 0.71 },
      { id: 6, label: 'Banda 6', enabled: false, type: 'lowpass', frequency: 16000, gain: 0, q: 0.71 },
    ],
  },
  {
    id: 'guitar-lead',
    name: 'Chitarra Solista (Lead)',
    bands: [
      { id: 1, label: 'Banda 1', enabled: true, type: 'highpass', frequency: 115, gain: 0, q: 0.8 },
      { id: 2, label: 'Banda 2', enabled: true, type: 'peaking', frequency: 320, gain: -2.5, q: 1.4 },
      { id: 3, label: 'Banda 3', enabled: true, type: 'peaking', frequency: 1100, gain: 3.0, q: 1.3 },
      { id: 4, label: 'Banda 4', enabled: true, type: 'peaking', frequency: 2900, gain: 4.0, q: 1.4 },
      { id: 5, label: 'Banda 5', enabled: true, type: 'peaking', frequency: 4800, gain: 2.0, q: 1.6 },
      { id: 6, label: 'Banda 6', enabled: true, type: 'lowpass', frequency: 9200, gain: 0, q: 0.75 },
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

export interface CompressorSettings {
  enabled: boolean;
  threshold: number; // -50 to 0 dB
  ratio: number; // 1 to 20
  attack: number; // 0.001 to 0.12 s
  release: number; // 0.02 to 1.0 s
  knee: number; // 0 to 40 dB
  makeupGainDb: number; // -6 to +18 dB
}

export interface CompressorPreset {
  id: string;
  name: string;
  settings: Omit<CompressorSettings, 'enabled'>;
}

export function createDefaultCompressor(): CompressorSettings {
  return {
    enabled: false,
    threshold: -18,
    ratio: 3.5,
    attack: 0.01,
    release: 0.15,
    knee: 10,
    makeupGainDb: 0,
  };
}

export const COMPRESSOR_PRESETS: CompressorPreset[] = [
  {
    id: 'vocal-studio',
    name: 'Voce Studio',
    settings: {
      threshold: -20,
      ratio: 4,
      attack: 0.008,
      release: 0.14,
      knee: 12,
      makeupGainDb: 3,
    },
  },
  {
    id: 'drums-punch',
    name: 'Batteria Punch',
    settings: {
      threshold: -16,
      ratio: 4.5,
      attack: 0.018,
      release: 0.1,
      knee: 6,
      makeupGainDb: 2.5,
    },
  },
  {
    id: 'bass-tight',
    name: 'Basso Solido',
    settings: {
      threshold: -22,
      ratio: 5,
      attack: 0.012,
      release: 0.16,
      knee: 8,
      makeupGainDb: 3.5,
    },
  },
  {
    id: 'guitar-tight',
    name: 'Chitarra Compatta',
    settings: {
      threshold: -18,
      ratio: 3.5,
      attack: 0.015,
      release: 0.18,
      knee: 10,
      makeupGainDb: 2,
    },
  },
  {
    id: 'master-glue',
    name: 'Master Colla',
    settings: {
      threshold: -14,
      ratio: 2.2,
      attack: 0.025,
      release: 0.22,
      knee: 14,
      makeupGainDb: 1.5,
    },
  },
  {
    id: 'limiter-hard',
    name: 'Limiter Spinto',
    settings: {
      threshold: -8,
      ratio: 12,
      attack: 0.002,
      release: 0.08,
      knee: 2,
      makeupGainDb: 4,
    },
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
  fxEnabled: boolean; // non-destructive bypass for per-stem reverb/FX send
  eq: ParametricEQ;
  compressor: CompressorSettings;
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
  compressor: CompressorSettings;
  reverb: ReverbSettings;
}

export type ClickSoundStyle = 'wood' | 'digital' | 'cowbell';
export type TimeSignature = '4/4' | '3/4' | '6/8' | '2/4' | '5/4' | '7/8';

export interface ClickSettings {
  enabled: boolean;
  bpm: number; // 40 to 240
  followDrums: boolean; // true = dynamic beat-locked to isolated drums, false = fixed BPM grid
  timeSignature: TimeSignature;
  subdivision: 1 | 2; // 1 = quarters, 2 = eighths
  sound: ClickSoundStyle;
  accentDownbeat: boolean;
  beatOffsetSec: number; // detected or tapped beat-1 phase anchor in seconds
  offsetMs: number; // user fine nudge -500..+500 ms
  volume: number; // 0 to 1.5
  pan: number; // -1 (L) to +1 (R) — ideal for L=Click / R=Mix live IEM
}

export function createInitialClickSettings(
  bpm = 120,
  beatOffsetSec = 0,
  followDrums = true
): ClickSettings {
  return {
    enabled: false,
    bpm,
    followDrums,
    timeSignature: '4/4',
    subdivision: 1,
    sound: 'wood',
    accentDownbeat: true,
    beatOffsetSec,
    offsetMs: 0,
    volume: 0.85,
    pan: 0,
  };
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
  bpm: number | null;
  beatOffset: number;
  mode: SeparationMode;
  engineUsed: SeparationEngine;
  engineBackend?: 'webgpu' | 'wasm' | 'dsp' | 'server';
  activeStems: StemId[];
  stems: Partial<Record<StemId, AudioBuffer>>;
  peaks: Partial<Record<StemId, Float32Array>>;
  clickBuffer: AudioBuffer | null;
  clickPeaks: Float32Array | null;
  masterPeaks: Float32Array;
}

export interface SeparationProgress {
  stage: 'decoding' | 'downloading' | 'analyzing' | 'separating' | 'finalizing';
  label: string;
  percent: number;
}

export type ExportFormat = 'mp3' | 'wav';
export type Mp3Bitrate = 128 | 192 | 256 | 320;
export type WavBitDepth = 16 | 24;
export type ExportSampleRate = 'source' | 44100 | 48000;

export interface ExportOptions {
  format: ExportFormat;
  mp3Bitrate: Mp3Bitrate;
  wavBitDepth: WavBitDepth;
  sampleRate: ExportSampleRate;
  normalize: boolean;
  includeFx: boolean;
}

export function createDefaultExportOptions(): ExportOptions {
  return {
    format: 'mp3',
    mp3Bitrate: 320,
    wavBitDepth: 16,
    sampleRate: 'source',
    normalize: false,
    includeFx: true,
  };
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

export function createZeroStemLevels(): Record<StemId, number> {
  return {
    vocals: 0,
    drums: 0,
    kick: 0,
    snare: 0,
    hihat: 0,
    bass: 0,
    guitar: 0,
    guitarL: 0,
    guitarR: 0,
    guitarLead: 0,
    piano: 0,
    other: 0,
  };
}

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
      fxEnabled: true,
      eq: createDefaultEq(),
      compressor: createDefaultCompressor(),
    },
    drums: {
      id: 'drums',
      label: 'Batteria',
      shortDesc: 'Kit percussivo completo (cassa, rullante, piatti)',
      color: '#38BDF8',
      mutedColor: '#2B3E4A',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      reverbSend: 0.08,
      fxEnabled: true,
      eq: createDefaultEq(),
      compressor: createDefaultCompressor(),
    },
    kick: {
      id: 'kick',
      label: 'Cassa (Kick)',
      shortDesc: 'Sub-punch 35–160 Hz e attacco battente',
      color: '#3B82F6',
      mutedColor: '#283650',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      reverbSend: 0,
      fxEnabled: true,
      eq: createDefaultEq(),
      compressor: createDefaultCompressor(),
    },
    snare: {
      id: 'snare',
      label: 'Rullante & Tom',
      shortDesc: 'Corpo medio-basso, pacca e transienti rullante',
      color: '#06B6D4',
      mutedColor: '#233F47',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      reverbSend: 0.14,
      fxEnabled: true,
      eq: createDefaultEq(),
      compressor: createDefaultCompressor(),
    },
    hihat: {
      id: 'hihat',
      label: 'Piatti & Hi-Hat',
      shortDesc: 'Hi-hat, crash, ride e brillantezza percussiva',
      color: '#67E8F9',
      mutedColor: '#2E454A',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      reverbSend: 0.1,
      fxEnabled: true,
      eq: createDefaultEq(),
      compressor: createDefaultCompressor(),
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
      fxEnabled: true,
      eq: createDefaultEq(),
      compressor: createDefaultCompressor(),
    },
    guitar: {
      id: 'guitar',
      label: 'Chitarra',
      shortDesc: 'Corde pizzicate, riff ritmici e panning stereo',
      color: '#F59E0B',
      mutedColor: '#4A3B22',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      reverbSend: 0.22,
      fxEnabled: true,
      eq: createDefaultEq(),
      compressor: createDefaultCompressor(),
    },
    guitarL: {
      id: 'guitarL',
      label: 'Chitarra Ritmica L',
      shortDesc: 'Chitarra panned sinistra · accordi e riff lato L',
      color: '#F59E0B',
      mutedColor: '#4A3B22',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      reverbSend: 0.18,
      fxEnabled: true,
      eq: createDefaultEq(),
      compressor: createDefaultCompressor(),
    },
    guitarR: {
      id: 'guitarR',
      label: 'Chitarra Ritmica R',
      shortDesc: 'Chitarra panned destra · doppia traccia lato R',
      color: '#FB923C',
      mutedColor: '#4A3624',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      reverbSend: 0.18,
      fxEnabled: true,
      eq: createDefaultEq(),
      compressor: createDefaultCompressor(),
    },
    guitarLead: {
      id: 'guitarLead',
      label: 'Chitarra Solista',
      shortDesc: 'Assoli, melodie e armoniche lead centrali',
      color: '#EAB308',
      mutedColor: '#463D1F',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      reverbSend: 0.28,
      fxEnabled: true,
      eq: createDefaultEq(),
      compressor: createDefaultCompressor(),
    },
    piano: {
      id: 'piano',
      label: 'Piano & Tastiere',
      shortDesc: 'Armoniche tonali, accordi e tastiere',
      color: '#EC4899',
      mutedColor: '#4A293B',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      reverbSend: 0.26,
      fxEnabled: true,
      eq: createDefaultEq(),
      compressor: createDefaultCompressor(),
    },
    other: {
      id: 'other',
      label: 'Altri Strumenti',
      shortDesc: 'Synth, pad stereo, archi e atmosfere',
      color: '#C084FC',
      mutedColor: '#3E3348',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      reverbSend: 0.28,
      fxEnabled: true,
      eq: createDefaultEq(),
      compressor: createDefaultCompressor(),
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
    compressor: createDefaultCompressor(),
    reverb: {
      enabled: true,
      preset: 'studio',
      wet: 0.22,
      decay: 1.8,
      damping: 6800,
    },
  };
}

export const MIX_PRESETS: MixPreset[] = [
  {
    id: 'original',
    name: 'Mix Originale',
    description: 'Bilanciamento neutro di tutte le tracce attive',
    stemVolumes: {
      vocals: 1,
      drums: 1,
      kick: 1,
      snare: 1,
      hihat: 1,
      bass: 1,
      guitar: 1,
      guitarL: 1,
      guitarR: 1,
      guitarLead: 1,
      piano: 1,
      other: 1,
    },
    stemReverb: {
      vocals: 0.18,
      drums: 0.06,
      kick: 0,
      snare: 0.12,
      hihat: 0.08,
      bass: 0,
      guitar: 0.2,
      guitarL: 0.18,
      guitarR: 0.18,
      guitarLead: 0.28,
      piano: 0.24,
      other: 0.25,
    },
    masterEqPresetId: 'flat',
    reverb: { enabled: true, wet: 0.18, preset: 'studio', decay: 1.6 },
  },
  {
    id: 'karaoke',
    name: 'Strumentale',
    description: 'Rimuove la voce mantenendo base completa',
    stemVolumes: {
      vocals: 0,
      drums: 1.05,
      kick: 1.05,
      snare: 1.05,
      hihat: 1.02,
      bass: 1.05,
      guitar: 1.05,
      guitarL: 1.05,
      guitarR: 1.05,
      guitarLead: 1.05,
      piano: 1.05,
      other: 1.05,
    },
    stemReverb: {
      vocals: 0,
      drums: 0.08,
      kick: 0,
      snare: 0.14,
      hihat: 0.08,
      bass: 0,
      guitar: 0.22,
      guitarL: 0.2,
      guitarR: 0.2,
      guitarLead: 0.3,
      piano: 0.25,
      other: 0.26,
    },
    masterEqPresetId: 'master-air',
    reverb: { enabled: true, wet: 0.2, preset: 'studio', decay: 1.8 },
  },
  {
    id: 'acapella',
    name: 'Solo Voce',
    description: 'Isola la voce con EQ presenza e riverbero plate',
    stemVolumes: {
      vocals: 1.15,
      drums: 0,
      kick: 0,
      snare: 0,
      hihat: 0,
      bass: 0,
      guitar: 0,
      guitarL: 0,
      guitarR: 0,
      guitarLead: 0,
      piano: 0,
      other: 0,
    },
    stemReverb: {
      vocals: 0.45,
      drums: 0,
      kick: 0,
      snare: 0,
      hihat: 0,
      bass: 0,
      guitar: 0,
      guitarL: 0,
      guitarR: 0,
      guitarLead: 0,
      piano: 0,
      other: 0,
    },
    masterEqPresetId: 'vocal-presence',
    reverb: { enabled: true, wet: 0.35, preset: 'plate', decay: 2.2 },
  },
  {
    id: 'rhythm',
    name: 'Sezione Ritmica',
    description: 'Focus su batteria (cassa, rullante, piatti) e basso',
    stemVolumes: {
      vocals: 0,
      drums: 1.12,
      kick: 1.18,
      snare: 1.12,
      hihat: 1.05,
      bass: 1.15,
      guitar: 0.12,
      guitarL: 0.12,
      guitarR: 0.12,
      guitarLead: 0,
      piano: 0.1,
      other: 0.1,
    },
    stemReverb: {
      vocals: 0,
      drums: 0.1,
      kick: 0,
      snare: 0.18,
      hihat: 0.08,
      bass: 0,
      guitar: 0.15,
      guitarL: 0.15,
      guitarR: 0.15,
      guitarLead: 0,
      piano: 0.15,
      other: 0.15,
    },
    masterEqPresetId: 'drum-punch',
    reverb: { enabled: true, wet: 0.14, preset: 'studio', decay: 1.1 },
  },
  {
    id: 'drumless',
    name: 'Senza Batteria',
    description: 'Rimuove cassa, rullante e piatti (ideale per batteristi)',
    stemVolumes: {
      vocals: 1.02,
      drums: 0,
      kick: 0,
      snare: 0,
      hihat: 0,
      bass: 1.08,
      guitar: 1.05,
      guitarL: 1.05,
      guitarR: 1.05,
      guitarLead: 1.05,
      piano: 1.05,
      other: 1.04,
    },
    stemReverb: {
      vocals: 0.2,
      drums: 0,
      kick: 0,
      snare: 0,
      hihat: 0,
      bass: 0,
      guitar: 0.22,
      guitarL: 0.2,
      guitarR: 0.2,
      guitarLead: 0.28,
      piano: 0.26,
      other: 0.28,
    },
    masterEqPresetId: 'flat',
    reverb: { enabled: true, wet: 0.18, preset: 'studio', decay: 1.6 },
  },
  {
    id: 'guitarless',
    name: 'Senza Chitarre',
    description: 'Rimuove tutte le tracce di chitarra (ideale per chitarristi)',
    stemVolumes: {
      vocals: 1.02,
      drums: 1.05,
      kick: 1.05,
      snare: 1.05,
      hihat: 1.02,
      bass: 1.08,
      guitar: 0,
      guitarL: 0,
      guitarR: 0,
      guitarLead: 0,
      piano: 1.04,
      other: 1.02,
    },
    stemReverb: {
      vocals: 0.2,
      drums: 0.08,
      kick: 0,
      snare: 0.14,
      hihat: 0.08,
      bass: 0,
      guitar: 0,
      guitarL: 0,
      guitarR: 0,
      guitarLead: 0,
      piano: 0.26,
      other: 0.26,
    },
    masterEqPresetId: 'flat',
    reverb: { enabled: true, wet: 0.18, preset: 'studio', decay: 1.6 },
  },
  {
    id: 'guitars-only',
    name: 'Solo Chitarre',
    description: 'Isola ritmiche L/R e solista per trascrivere riff e assoli',
    stemVolumes: {
      vocals: 0,
      drums: 0,
      kick: 0,
      snare: 0,
      hihat: 0,
      bass: 0,
      guitar: 1.15,
      guitarL: 1.12,
      guitarR: 1.12,
      guitarLead: 1.2,
      piano: 0,
      other: 0,
    },
    stemReverb: {
      vocals: 0,
      drums: 0,
      kick: 0,
      snare: 0,
      hihat: 0,
      bass: 0,
      guitar: 0.2,
      guitarL: 0.18,
      guitarR: 0.18,
      guitarLead: 0.3,
      piano: 0,
      other: 0,
    },
    masterEqPresetId: 'guitar-piano',
    reverb: { enabled: true, wet: 0.22, preset: 'studio', decay: 1.6 },
  },
  {
    id: 'ambient',
    name: 'Spazio Ambient',
    description: 'Atmosfera estesa con calore analogico e riverbero',
    stemVolumes: {
      vocals: 0.95,
      drums: 0.45,
      kick: 0.4,
      snare: 0.42,
      hihat: 0.55,
      bass: 0.85,
      guitar: 1.1,
      guitarL: 1.05,
      guitarR: 1.05,
      guitarLead: 1.15,
      piano: 1.15,
      other: 1.2,
    },
    stemReverb: {
      vocals: 0.65,
      drums: 0.25,
      kick: 0.05,
      snare: 0.45,
      hihat: 0.35,
      bass: 0.05,
      guitar: 0.72,
      guitarL: 0.68,
      guitarR: 0.68,
      guitarLead: 0.78,
      piano: 0.78,
      other: 0.85,
    },
    masterEqPresetId: 'analog-warm',
    reverb: { enabled: true, wet: 0.55, preset: 'ambient', decay: 4.0 },
  },
];
