export type StemId = 'vocals' | 'drums' | 'bass' | 'other';

export interface StemEQ {
  low: number; // -12 to +12 dB (120 Hz lowshelf)
  mid: number; // -12 to +12 dB (1200 Hz peaking)
  high: number; // -12 to +12 dB (7500 Hz highshelf)
}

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
  eq: StemEQ;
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
  eq: StemEQ;
  reverb: ReverbSettings;
}

export interface SeparatedTrack {
  id: string;
  title: string;
  artist: string;
  sourceType: 'youtube' | 'file' | 'capture' | 'demo';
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
  masterEq: StemEQ;
  reverb: Partial<ReverbSettings>;
}

export const STEM_ORDER: StemId[] = ['vocals', 'drums', 'bass', 'other'];

export const INITIAL_STEM_CONTROLS: Record<StemId, StemControlState> = {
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
    eq: { low: 0, mid: 0, high: 0 },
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
    eq: { low: 0, mid: 0, high: 0 },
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
    eq: { low: 0, mid: 0, high: 0 },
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
    eq: { low: 0, mid: 0, high: 0 },
  },
};

export const INITIAL_MASTER_FX: MasterEffectsState = {
  volume: 0.92,
  playbackRate: 1,
  eq: { low: 0, mid: 0, high: 0 },
  reverb: {
    enabled: true,
    preset: 'studio',
    wet: 0.22,
    decay: 1.8,
    damping: 6800,
  },
};

export const MIX_PRESETS: MixPreset[] = [
  {
    id: 'original',
    name: 'Mix Originale',
    description: 'Bilanciamento neutro di tutte le 4 tracce',
    stemVolumes: { vocals: 1, drums: 1, bass: 1, other: 1 },
    stemReverb: { vocals: 0.18, drums: 0.06, bass: 0, other: 0.22 },
    masterEq: { low: 0, mid: 0, high: 0 },
    reverb: { enabled: true, wet: 0.18, preset: 'studio', decay: 1.6 },
  },
  {
    id: 'karaoke',
    name: 'Strumentale',
    description: 'Rimuove la voce mantenendo base completa',
    stemVolumes: { vocals: 0, drums: 1.05, bass: 1.05, other: 1.05 },
    stemReverb: { vocals: 0, drums: 0.08, bass: 0, other: 0.25 },
    masterEq: { low: 1, mid: 0, high: 1 },
    reverb: { enabled: true, wet: 0.2, preset: 'studio', decay: 1.8 },
  },
  {
    id: 'acapella',
    name: 'Solo Voce',
    description: 'Isola la voce con riverbero plate morbido',
    stemVolumes: { vocals: 1.15, drums: 0, bass: 0, other: 0 },
    stemReverb: { vocals: 0.45, drums: 0, bass: 0, other: 0 },
    masterEq: { low: -2, mid: 1.5, high: 2 },
    reverb: { enabled: true, wet: 0.35, preset: 'plate', decay: 2.2 },
  },
  {
    id: 'rhythm',
    name: 'Sezione Ritmica',
    description: 'Focus su batteria e basso con punch extra',
    stemVolumes: { vocals: 0, drums: 1.12, bass: 1.15, other: 0.15 },
    stemReverb: { vocals: 0, drums: 0.1, bass: 0, other: 0.15 },
    masterEq: { low: 3.5, mid: -1, high: 1.5 },
    reverb: { enabled: true, wet: 0.12, preset: 'studio', decay: 1.1 },
  },
  {
    id: 'ambient',
    name: 'Spazio Ambient',
    description: 'Atmosfera estesa con sala riverberata',
    stemVolumes: { vocals: 0.95, drums: 0.45, bass: 0.85, other: 1.15 },
    stemReverb: { vocals: 0.65, drums: 0.25, bass: 0.05, other: 0.8 },
    masterEq: { low: 1, mid: -1.5, high: 2.5 },
    reverb: { enabled: true, wet: 0.55, preset: 'ambient', decay: 4.0 },
  },
];
