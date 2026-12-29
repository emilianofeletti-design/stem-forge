import React from 'react';
import { Download, Loader2, SlidersHorizontal, Volume2, VolumeX } from 'lucide-react';
import type { StemControlState, StemId } from '../types/audio';
import { WaveformCanvas } from './WaveformCanvas';

interface StemTrackRowProps {
  stem: StemControlState;
  peaks: Float32Array;
  duration: number;
  currentTime: number;
  level: number; // 0 to 1 real-time RMS
  anySolo: boolean;
  isSelectedForFx: boolean;
  isExporting: boolean;
  loopRange: [number, number] | null;
  onVolumeChange: (id: StemId, volume: number) => void;
  onToggleMute: (id: StemId) => void;
  onToggleSolo: (id: StemId) => void;
  onSelectFx: (id: StemId) => void;
  onDownloadStem: (id: StemId) => void;
  onSeek: (seconds: number) => void;
}

function formatDb(vol: number): string {
  if (vol <= 0.001) return '-∞ dB';
  const db = 20 * Math.log10(vol);
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

export const StemTrackRow: React.FC<StemTrackRowProps> = ({
  stem,
  peaks,
  duration,
  currentTime,
  level,
  anySolo,
  isSelectedForFx,
  isExporting,
  loopRange,
  onVolumeChange,
  onToggleMute,
  onToggleSolo,
  onSelectFx,
  onDownloadStem,
  onSeek,
}) => {
  const isAudible = anySolo ? stem.solo && !stem.muted : !stem.muted;
  const hasCustomFx =
    stem.eq.low !== 0 ||
    stem.eq.mid !== 0 ||
    stem.eq.high !== 0 ||
    Math.abs(stem.pan) > 0.02;

  return (
    <div
      className={`grid grid-cols-1 gap-4 border-b border-white/[0.07] px-4 py-3.5 transition-colors last:border-b-0 lg:grid-cols-[290px_1fr] lg:items-center lg:gap-5 ${
        isSelectedForFx ? 'bg-white/[0.03]' : 'hover:bg-white/[0.015]'
      }`}
    >
      {/* Left Channel Strip */}
      <div className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className="h-3.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: isAudible ? stem.color : '#475569' }}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-sm font-semibold text-[#F3F5F7]">
                  {stem.label}
                </h3>
                {hasCustomFx && (
                  <span className="font-mono text-[11px] text-[#E85D2A]">EQ</span>
                )}
              </div>
              <p className="truncate text-xs text-[#8A94A3]">{stem.shortDesc}</p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => onToggleMute(stem.id)}
              aria-pressed={stem.muted}
              title={`Silenzia ${stem.label}`}
              className={`flex h-8 w-8 items-center justify-center rounded-md border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
                stem.muted
                  ? 'border-[#DC2626]/60 bg-[#DC2626]/20 text-[#FCA5A5]'
                  : 'border-white/[0.09] bg-[#181C22] text-[#B4BCC8] hover:border-white/20 hover:text-white'
              }`}
            >
              M
            </button>
            <button
              type="button"
              onClick={() => onToggleSolo(stem.id)}
              aria-pressed={stem.solo}
              title={`Ascolta solo ${stem.label}`}
              className={`flex h-8 w-8 items-center justify-center rounded-md border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
                stem.solo
                  ? 'border-[#D97706]/70 bg-[#D97706]/25 text-[#FDE68A]'
                  : 'border-white/[0.09] bg-[#181C22] text-[#B4BCC8] hover:border-white/20 hover:text-white'
              }`}
            >
              S
            </button>
            <button
              type="button"
              onClick={() => onSelectFx(stem.id)}
              aria-pressed={isSelectedForFx}
              title={`Apri EQ ed effetti per ${stem.label}`}
              className={`flex h-8 w-8 items-center justify-center rounded-md border transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
                isSelectedForFx
                  ? 'border-[#E85D2A] bg-[#E85D2A]/15 text-[#F59E7C]'
                  : 'border-white/[0.09] bg-[#181C22] text-[#B4BCC8] hover:border-white/20 hover:text-white'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onDownloadStem(stem.id)}
              disabled={isExporting}
              title={`Scarica ${stem.label} in WAV`}
              className="flex h-8 w-8 items-center justify-center rounded-md border border-white/[0.09] bg-[#181C22] text-[#B4BCC8] transition-colors hover:border-white/20 hover:text-white disabled:opacity-50 shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A]"
            >
              {isExporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Volume Slider + Tabular dB + Live Level Meter */}
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => onToggleMute(stem.id)}
            aria-label={stem.muted ? `Riattiva ${stem.label}` : `Muta ${stem.label}`}
            className="text-[#8A94A3] transition-colors hover:text-white"
          >
            {!isAudible || stem.volume <= 0.001 ? (
              <VolumeX className="h-4 w-4 text-[#64748B]" />
            ) : (
              <Volume2 className="h-4 w-4" />
            )}
          </button>

          <input
            type="range"
            min={0}
            max={1.5}
            step={0.01}
            value={stem.volume}
            aria-label={`Volume ${stem.label}`}
            onChange={(e) => onVolumeChange(stem.id, parseFloat(e.target.value))}
            onDoubleClick={() => onVolumeChange(stem.id, 1)}
            className="studio-slider flex-1"
          />

          <span className="w-16 text-right font-mono text-[11px] tabular-nums text-[#A0AAB8]">
            {formatDb(stem.volume)}
          </span>
        </div>

        {/* Real-time RMS Signal Meter */}
        <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.05]">
          <div
            className="h-full origin-left rounded-full transition-transform duration-75"
            style={{
              backgroundColor: stem.color,
              transform: `scaleX(${isAudible ? Math.min(1, level) : 0})`,
            }}
          />
        </div>
      </div>

      {/* Right Interactive Waveform */}
      <WaveformCanvas
        peaks={peaks}
        duration={duration}
        currentTime={currentTime}
        color={stem.color}
        dimmed={!isAudible || stem.volume <= 0.001}
        gainScale={stem.volume}
        height={66}
        loopRange={loopRange}
        onSeek={onSeek}
        ariaLabel={`Forma d'onda ${stem.label}, clicca o trascina per spostare la riproduzione`}
      />
    </div>
  );
};
