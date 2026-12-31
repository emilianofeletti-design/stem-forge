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
  compact?: boolean;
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
  compact = false,
}) => {
  return (
    <div
      className={`flex flex-col border-b border-[#1A1D22] bg-[#2C313A] px-3 lg:px-4 ${
        compact ? 'py-1.5' : 'gap-1.5 py-2'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        {/* Primary Playback Controls & LCD Timecode */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onRestart}
            disabled={duration <= 0}
            title="Torna all'inizio"
            className="flex h-8 w-8 items-center justify-center rounded border border-white/[0.14] bg-[#3B414D] text-[#E2E8F0] transition-colors hover:bg-[#474F5E] disabled:opacity-40 shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={onSkipBack}
            disabled={duration <= 0}
            title="Indietro di 5 secondi"
            className="flex h-8 w-8 items-center justify-center rounded border border-white/[0.14] bg-[#3B414D] text-[#E2E8F0] transition-colors hover:bg-[#474F5E] disabled:opacity-40 shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A]"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={onTogglePlay}
            disabled={duration <= 0}
            className="inline-flex h-8 items-center gap-1.5 rounded bg-[#16A34A] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#15803D] disabled:opacity-45 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#22C55E]"
          >
            {isPlaying ? (
              <>
                <Pause className="h-3.5 w-3.5 fill-current" />
                Pausa
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                Play
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onToggleLoop}
            disabled={duration <= 0}
            aria-pressed={loopEnabled}
            title="Attiva loop sezione A–B"
            className={`inline-flex h-8 items-center gap-1.5 rounded border px-2.5 text-xs font-medium transition-colors disabled:opacity-40 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
              loopEnabled
                ? 'border-[#E85D2A] bg-[#E85D2A]/25 text-[#FDE2D6]'
                : 'border-white/[0.14] bg-[#3B414D] text-[#CBD5E1] hover:bg-[#474F5E] hover:text-white'
            }`}
          >
            <Repeat className="h-3.5 w-3.5" />
            Loop A–B
          </button>

          <button
            type="button"
            onClick={onToggleClick}
            disabled={clickGenerating || duration <= 0}
            aria-pressed={clickGenerated && clickEnabled}
            title={
              clickGenerated
                ? 'Attiva o disattiva la traccia Click sincronizzata (tasto C)'
                : 'Genera e attiva il metronomo dalla batteria isolata (tasto C)'
            }
            className={`inline-flex h-8 items-center gap-1.5 rounded border px-2.5 text-xs font-medium transition-colors disabled:opacity-45 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
              clickGenerated && clickEnabled
                ? 'border-[#FBBF24] bg-[#FBBF24]/20 text-[#FEF08A]'
                : 'border-white/[0.14] bg-[#3B414D] text-[#CBD5E1] hover:bg-[#474F5E] hover:text-white'
            }`}
          >
            {clickGenerating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FBBF24]" />
            ) : (
              <Activity className="h-3.5 w-3.5" />
            )}
            <span>{clickGenerating ? 'Click...' : 'Click'}</span>
            {clickGenerated && !clickGenerating && (
              <span className="font-mono text-[11px] tabular-nums opacity-90">
                {clickBpm}
              </span>
            )}
          </button>

          <div className="ml-1 hidden items-baseline gap-1.5 rounded border border-black/40 bg-[#1B1E24] px-2.5 py-1 font-mono text-xs tabular-nums shadow-[inset_0_1px_2px_rgba(0,0,0,0.65)] sm:flex">
            <span className="font-semibold text-[#86EFAC]">
              {formatTimecode(currentTime)}
            </span>
            <span className="text-[#64748B]">/</span>
            <span className="text-[#94A3B8]">{formatTimecode(duration)}</span>
          </div>
        </div>

        {/* Speed + Quick Pitch Transpose + Master Volume */}
        <div className="flex flex-wrap items-center gap-3">
          {/* Quick Key / Pitch Stepper */}
          <div
            className="flex items-center gap-0.5 rounded border border-black/30 bg-[#1E2229] p-0.5"
            aria-label="Spostamento tonalità in semitoni"
          >
            <button
              type="button"
              onClick={() => onPitchSemitonesChange(Math.max(-12, pitchSemitones - 1))}
              disabled={pitchSemitones <= -12}
              title="Abbassa di 1 semitono"
              className="flex h-6 w-6 items-center justify-center rounded font-mono text-xs text-[#CBD5E1] transition-colors hover:bg-[#363C47] hover:text-white disabled:opacity-35"
            >
              −
            </button>
            <button
              type="button"
              onClick={() => onPitchSemitonesChange(0)}
              title="Tonalità (clicca per azzerare a 0 semitoni)"
              className={`min-w-[50px] rounded px-1.5 py-0.5 text-center font-mono text-[11px] tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                pitchSemitones !== 0
                  ? 'bg-[#E85D2A]/25 text-[#FBD3C2]'
                  : 'text-[#CBD5E1] hover:text-white'
              }`}
            >
              {pitchSemitones > 0 ? `+${pitchSemitones}` : pitchSemitones} st
            </button>
            <button
              type="button"
              onClick={() => onPitchSemitonesChange(Math.min(12, pitchSemitones + 1))}
              disabled={pitchSemitones >= 12}
              title="Alza di 1 semitono"
              className="flex h-6 w-6 items-center justify-center rounded font-mono text-xs text-[#CBD5E1] transition-colors hover:bg-[#363C47] hover:text-white disabled:opacity-35"
            >
              +
            </button>
          </div>

          <div className="flex items-center gap-0.5 rounded border border-black/30 bg-[#1E2229] p-0.5">
            {SPEED_OPTIONS.map((spd) => (
              <button
                key={spd}
                type="button"
                onClick={() => onPlaybackRateChange(spd)}
                className={`rounded px-2 py-0.5 font-mono text-[11px] tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                  Math.abs(playbackRate - spd) < 0.01
                    ? 'bg-[#464D5B] text-white'
                    : 'text-[#A0AAB8] hover:text-white'
                }`}
              >
                {spd}×
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <Volume2 className="h-3.5 w-3.5 text-[#CBD5E1]" />
            <div className="flex w-24 flex-col gap-1">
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
              <div className="h-1 w-full overflow-hidden rounded-full bg-[#171A20]">
                <div
                  className="h-full origin-left rounded-full bg-[#10E068] transition-transform duration-75"
                  style={{ transform: `scaleX(${Math.min(1, masterLevel)})` }}
                />
              </div>
            </div>
            <span className="w-9 text-right font-mono text-[11px] tabular-nums text-[#E2E8F0]">
              {Math.round(masterVolume * 100)}%
            </span>
          </div>
        </div>
      </div>

      {/* Quick Mix Presets Row (hidden in compact full-screen Transcription mode) */}
      {!compact && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.08] pt-1.5">
          <span className="mr-1 text-[11px] font-medium text-[#A0AAB8]">Preset mix</span>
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
                    ? 'border-[#22C55E] bg-[#16A34A]/25 text-[#BBF7D0]'
                    : 'border-white/[0.12] bg-[#373D48] text-[#D8DFE8] hover:bg-[#454C5A] hover:text-white'
                }`}
              >
                {preset.name}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
