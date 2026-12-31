import React from 'react';
import {
  Activity,
  Loader2,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  SkipBack,
  Volume2,
} from 'lucide-react';
import { MIX_PRESETS, type MixPreset } from '../types/audio';

interface TransportBarProps {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  masterVolume: number;
  masterLevel: number;
  playbackRate: number;
  pitchSemitones: number;
  loopEnabled: boolean;
  clickEnabled: boolean;
  clickGenerated: boolean;
  clickGenerating: boolean;
  clickBpm: number;
  activePresetId: string | null;
  onTogglePlay: () => void;
  onRestart: () => void;
  onSkipBack: () => void;
  onToggleLoop: () => void;
  onToggleClick: () => void;
  onMasterVolumeChange: (val: number) => void;
  onPlaybackRateChange: (rate: number) => void;
  onPitchSemitonesChange: (semitones: number) => void;
  onApplyPreset: (preset: MixPreset) => void;
}

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.0';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const tenths = Math.floor((seconds % 1) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

const SPEED_OPTIONS = [0.75, 0.9, 1, 1.1, 1.25];

export const TransportBar: React.FC<TransportBarProps> = ({
  isPlaying,
  currentTime,
  duration,
  masterVolume,
  masterLevel,
  playbackRate,
  pitchSemitones,
  loopEnabled,
  clickEnabled,
  clickGenerated,
  clickGenerating,
  clickBpm,
  activePresetId,
  onTogglePlay,
  onRestart,
  onSkipBack,
  onToggleLoop,
  onToggleClick,
  onMasterVolumeChange,
  onPlaybackRateChange,
  onPitchSemitonesChange,
  onApplyPreset,
}) => {
  return (
    <div className="flex flex-col gap-2 border-b border-white/[0.08] bg-[#14171C] px-3.5 py-2.5 lg:px-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Primary Playback Controls & Timecode */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onRestart}
            title="Torna all'inizio"
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/[0.09] bg-[#1A1E25] text-[#CBD5E1] transition-colors hover:border-white/20 hover:text-white shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={onSkipBack}
            title="Indietro di 5 secondi"
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/[0.09] bg-[#1A1E25] text-[#CBD5E1] transition-colors hover:border-white/20 hover:text-white shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A]"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={onTogglePlay}
            className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#E85D2A] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E85D2A]"
          >
            {isPlaying ? (
              <>
                <Pause className="h-3.5 w-3.5 fill-current" />
                Pausa
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                Riproduci
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onToggleLoop}
            aria-pressed={loopEnabled}
            title="Attiva loop sezione A–B"
            className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
              loopEnabled
                ? 'border-[#E85D2A] bg-[#E85D2A]/15 text-[#F6A586]'
                : 'border-white/[0.09] bg-[#1A1E25] text-[#94A3B8] hover:border-white/20 hover:text-white'
            }`}
          >
            <Repeat className="h-3.5 w-3.5" />
            Loop A–B
          </button>

          <button
            type="button"
            onClick={onToggleClick}
            disabled={clickGenerating}
            aria-pressed={clickGenerated && clickEnabled}
            title={
              clickGenerated
                ? 'Attiva o disattiva la traccia Click sincronizzata (tasto C)'
                : 'Genera e attiva il metronomo dalla batteria isolata (tasto C)'
            }
            className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:opacity-60 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
              clickGenerated && clickEnabled
                ? 'border-[#FBBF24]/70 bg-[#FBBF24]/15 text-[#FDE68A]'
                : 'border-white/[0.09] bg-[#1A1E25] text-[#94A3B8] hover:border-white/20 hover:text-white'
            }`}
          >
            {clickGenerating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FBBF24]" />
            ) : (
              <Activity className="h-3.5 w-3.5" />
            )}
            <span>{clickGenerating ? 'Click...' : 'Click'}</span>
            {clickGenerated && !clickGenerating && (
              <span className="font-mono text-[11px] tabular-nums opacity-85">
                {clickBpm}
              </span>
            )}
          </button>

          <div className="ml-1 hidden items-baseline gap-1.5 rounded-md border border-white/[0.06] bg-[#0B0D10] px-2.5 py-1.5 font-mono text-xs tabular-nums sm:flex">
            <span className="font-semibold text-[#F8FAFC]">
              {formatTimecode(currentTime)}
            </span>
            <span className="text-[#64748B]">/</span>
            <span className="text-[#8A94A3]">{formatTimecode(duration)}</span>
          </div>
        </div>

        {/* Speed + Quick Pitch Transpose + Master Volume */}
        <div className="flex flex-wrap items-center gap-3.5">
          {/* Quick Key / Pitch Stepper */}
          <div
            className="flex items-center gap-1 rounded-lg bg-[#0D0F12] p-1"
            aria-label="Spostamento tonalità in semitoni"
          >
            <button
              type="button"
              onClick={() => onPitchSemitonesChange(Math.max(-12, pitchSemitones - 1))}
              disabled={pitchSemitones <= -12}
              title="Abbassa di 1 semitono"
              className="flex h-7 w-7 items-center justify-center rounded-md font-mono text-xs text-[#CBD5E1] transition-colors hover:bg-[#232832] hover:text-white disabled:opacity-35"
            >
              −
            </button>
            <button
              type="button"
              onClick={() => onPitchSemitonesChange(0)}
              title="Tonalità (clicca per azzerare a 0 semitoni)"
              className={`min-w-[54px] rounded-md px-1.5 py-1 text-center font-mono text-[11px] tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                pitchSemitones !== 0
                  ? 'bg-[#E85D2A]/20 text-[#F6A586]'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              {pitchSemitones > 0 ? `+${pitchSemitones}` : pitchSemitones} st
            </button>
            <button
              type="button"
              onClick={() => onPitchSemitonesChange(Math.min(12, pitchSemitones + 1))}
              disabled={pitchSemitones >= 12}
              title="Alza di 1 semitono"
              className="flex h-7 w-7 items-center justify-center rounded-md font-mono text-xs text-[#CBD5E1] transition-colors hover:bg-[#232832] hover:text-white disabled:opacity-35"
            >
              +
            </button>
          </div>

          <div className="flex items-center gap-1 rounded-lg bg-[#0D0F12] p-1">
            {SPEED_OPTIONS.map((spd) => (
              <button
                key={spd}
                type="button"
                onClick={() => onPlaybackRateChange(spd)}
                className={`rounded-md px-2 py-1 font-mono text-[11px] tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                  Math.abs(playbackRate - spd) < 0.01
                    ? 'bg-[#232832] text-white'
                    : 'text-[#8A94A3] hover:text-white'
                }`}
              >
                {spd}×
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2.5">
            <Volume2 className="h-4 w-4 text-[#8A94A3]" />
            <div className="flex w-28 flex-col gap-1">
              <input
                type="range"
                min={0}
                max={1.25}
                step={0.01}
                value={masterVolume}
                aria-label="Volume Master"
                onChange={(e) => onMasterVolumeChange(parseFloat(e.target.value))}
                className="studio-slider w-full"
              />
              <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
                <div
                  className="h-full origin-left rounded-full bg-[#E85D2A] transition-transform duration-75"
                  style={{ transform: `scaleX(${Math.min(1, masterLevel)})` }}
                />
              </div>
            </div>
            <span className="w-9 text-right font-mono text-[11px] tabular-nums text-[#A0AAB8]">
              {Math.round(masterVolume * 100)}%
            </span>
          </div>
        </div>
      </div>

      {/* Quick Mix Presets Row */}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.06] pt-2">
        <span className="mr-1 text-[11px] text-[#7E8898]">Preset mix</span>
        {MIX_PRESETS.map((preset) => {
          const active = activePresetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => onApplyPreset(preset)}
              title={preset.description}
              className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
                active
                  ? 'border-[#E85D2A]/70 bg-[#E85D2A]/15 text-[#F6A586]'
                  : 'border-white/[0.08] bg-[#101318] text-[#94A3B8] hover:border-white/20 hover:text-white'
              }`}
            >
              {preset.name}
            </button>
          );
        })}
      </div>
    </div>
  );
};
