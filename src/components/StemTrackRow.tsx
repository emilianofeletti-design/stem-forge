import React from 'react';
import { Download, Loader2, SlidersHorizontal, Volume2, VolumeX } from 'lucide-react';
import { isEqModified, type StemControlState, type StemId } from '../types/audio';
import { WaveformCanvas } from './WaveformCanvas';

interface StemTrackRowProps {
  trackIndex: number;
  stem: StemControlState;
  peaks: Float32Array;
  duration: number;
  currentTime: number;
  level: number; // 0 to 1 real-time RMS
  anySolo: boolean;
  isSelectedForFx: boolean;
  isExporting: boolean;
  loopRange: [number, number] | null;
  gridIntervalSec: number;
  onVolumeChange: (id: StemId, volume: number) => void;
  onToggleMute: (id: StemId) => void;
  onToggleSolo: (id: StemId) => void;
  onToggleEq: (id: StemId) => void;
  onToggleComp: (id: StemId) => void;
  onToggleFx: (id: StemId) => void;
  onSelectFx: (id: StemId) => void;
  onDownloadStem: (id: StemId) => void;
  onSeek: (seconds: number) => void;
}

function formatDb(vol: number): string {
  if (vol <= 0.001) return '-∞';
  const db = 20 * Math.log10(vol);
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)}`;
}

export const StemTrackRow: React.FC<StemTrackRowProps> = ({
  trackIndex,
  stem,
  peaks,
  duration,
  currentTime,
  level,
  anySolo,
  isSelectedForFx,
  isExporting,
  loopRange,
  gridIntervalSec,
  onVolumeChange,
  onToggleMute,
  onToggleSolo,
  onToggleEq,
  onToggleComp,
  onToggleFx,
  onSelectFx,
  onDownloadStem,
  onSeek,
}) => {
  const isAudible = anySolo ? stem.solo && !stem.muted : !stem.muted;
  const eqModified = isEqModified(stem.eq);
  const fxHasSend = stem.reverbSend > 0.005;
  const meterScale = isAudible ? Math.min(1, level * 1.35) : 0;

  return (
    <div
      className={`grid grid-cols-1 border-b border-[#5B626E] transition-colors lg:grid-cols-[264px_1fr] ${
        isSelectedForFx ? 'bg-[#BCC3CE]' : 'bg-[#A1A8B3] hover:bg-[#ABB2BC]'
      }`}
    >
      {/* Left REAPER-style Brushed Silver Track Control Panel (TCP) + Vertical Edge Peak Meter */}
      <div className="flex items-stretch border-b border-[#5B626E] lg:border-b-0 lg:border-r lg:border-[#242830]">
        {/* Track Number & Signature Color Bar */}
        <button
          type="button"
          onClick={() => onSelectFx(stem.id)}
          title={`Seleziona ${stem.label}`}
          className="flex w-6 shrink-0 flex-col items-center justify-center border-r border-[#68707D] font-mono text-[10px] font-bold text-[#14181F] transition-colors hover:brightness-105"
          style={{
            backgroundColor: isAudible ? `${stem.color}99` : '#7C8491',
            boxShadow: `inset 3px 0 0 ${isAudible ? stem.color : '#475569'}`,
          }}
        >
          {trackIndex}
        </button>

        {/* Compact 2-Row TCP Controls */}
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-1 px-2 py-1.5">
          {/* Row 1: Track Name Plate + Hardware M / S / FX / WAV */}
          <div className="flex items-center justify-between gap-1.5">
            <button
              type="button"
              onClick={() => onSelectFx(stem.id)}
              title={`Apri EQ / Compressore / FX per ${stem.label}`}
              className="min-w-0 flex-1 truncate rounded-[3px] bg-[#2D323A] px-1.5 py-0.5 text-left text-[11px] font-semibold leading-tight text-[#F1F5F9] shadow-[inset_0_1px_2px_rgba(0,0,0,0.5)] hover:bg-[#383E48] focus-visible:outline-2 focus-visible:outline-[#E85D2A]"
            >
              {stem.label}
            </button>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => onToggleMute(stem.id)}
                aria-pressed={stem.muted}
                title={`Silenzia ${stem.label}`}
                className={`flex h-5 w-5 items-center justify-center rounded-[3px] border font-mono text-[10px] font-bold shadow-[0_1px_0_rgba(0,0,0,0.28)] transition-colors focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
                  stem.muted
                    ? 'border-[#991B1B] bg-[#DC2626] text-white'
                    : 'border-[#5D6470] bg-[#E8ECF1] text-[#1E232B] hover:bg-white'
                }`}
              >
                M
              </button>
              <button
                type="button"
                onClick={() => onToggleSolo(stem.id)}
                aria-pressed={stem.solo}
                title={`Ascolta solo ${stem.label}`}
                className={`flex h-5 w-5 items-center justify-center rounded-[3px] border font-mono text-[10px] font-bold shadow-[0_1px_0_rgba(0,0,0,0.28)] transition-colors focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
                  stem.solo
                    ? 'border-[#B45309] bg-[#F59E0B] text-[#111827]'
                    : 'border-[#5D6470] bg-[#E8ECF1] text-[#1E232B] hover:bg-white'
                }`}
              >
                S
              </button>
              <button
                type="button"
                onClick={() => onSelectFx(stem.id)}
                aria-pressed={isSelectedForFx}
                title={`Apri pannello effetti per ${stem.label}`}
                className={`flex h-5 w-5 items-center justify-center rounded-[3px] border transition-colors focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
                  isSelectedForFx
                    ? 'border-[#15803D] bg-[#22C55E] text-[#052E16]'
                    : 'border-[#5D6470] bg-[#363C46] text-[#E2E8F0] hover:bg-[#464E5B]'
                }`}
              >
                <SlidersHorizontal className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => onDownloadStem(stem.id)}
                disabled={isExporting || duration <= 0}
                title={`Scarica ${stem.label} WAV`}
                className="flex h-5 w-5 items-center justify-center rounded-[3px] border border-[#5D6470] bg-[#363C46] text-[#E2E8F0] transition-colors hover:bg-[#464E5B] disabled:opacity-40"
              >
                {isExporting ? (
                  <Loader2 className="h-3 w-3 animate-spin text-[#FBBF24]" />
                ) : (
                  <Download className="h-3 w-3" />
                )}
              </button>
            </div>
          </div>

          {/* Row 2: Compact Horizontal Volume + dB + EQ / C / FX Bypass LEDs */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onToggleMute(stem.id)}
              aria-label={stem.muted ? `Riattiva ${stem.label}` : `Muta ${stem.label}`}
              className="shrink-0 text-[#1F242C] hover:text-black"
            >
              {!isAudible || stem.volume <= 0.001 ? (
                <VolumeX className="h-3.5 w-3.5 text-[#475569]" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" />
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
              className="studio-slider-silver min-w-0 flex-1"
            />

            <span className="w-8 shrink-0 text-right font-mono text-[10px] font-semibold tabular-nums text-[#1A1F27]">
              {formatDb(stem.volume)}
            </span>

            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={() => onToggleEq(stem.id)}
                aria-pressed={stem.eq.enabled}
                title={stem.eq.enabled ? `Disabilita EQ` : `Abilita EQ`}
                className={`h-[18px] rounded-[2px] border px-1 font-mono text-[9px] font-bold transition-colors ${
                  stem.eq.enabled
                    ? eqModified
                      ? 'border-[#15803D] bg-[#22C55E] text-[#052E16]'
                      : 'border-[#16A34A] bg-[#16A34A]/80 text-white'
                    : 'border-[#4B525E] bg-[#2B3038] text-[#8A94A3] line-through'
                }`}
              >
                EQ
              </button>
              <button
                type="button"
                onClick={() => onToggleComp(stem.id)}
                aria-pressed={stem.compressor.enabled}
                title={stem.compressor.enabled ? `Disabilita Compressore` : `Abilita Compressore`}
                className={`h-[18px] rounded-[2px] border px-1 font-mono text-[9px] font-bold transition-colors ${
                  stem.compressor.enabled
                    ? 'border-[#0284C7] bg-[#38BDF8] text-[#082F49]'
                    : 'border-[#4B525E] bg-[#2B3038] text-[#8A94A3]'
                }`}
              >
                C
              </button>
              <button
                type="button"
                onClick={() => onToggleFx(stem.id)}
                aria-pressed={stem.fxEnabled}
                title={stem.fxEnabled ? `Disabilita FX` : `Abilita FX`}
                className={`h-[18px] rounded-[2px] border px-1 font-mono text-[9px] font-bold transition-colors ${
                  stem.fxEnabled
                    ? fxHasSend
                      ? 'border-[#7C3AED] bg-[#A78BFA] text-[#2E1065]'
                      : 'border-[#4B525E] bg-[#3B424E] text-[#E2E8F0]'
                    : 'border-[#4B525E] bg-[#2B3038] text-[#8A94A3] line-through'
                }`}
              >
                FX
              </button>
            </div>
          </div>
        </div>

        {/* REAPER-style Recessed Vertical Peak Meter on TCP Right Edge */}
        <div
          className="hidden w-[10px] shrink-0 items-end bg-[#1A1E24] p-[1.5px] lg:flex"
          aria-hidden="true"
        >
          <div className="relative h-full w-full overflow-hidden rounded-[1px] bg-[#101318]">
            <div
              className="absolute inset-x-0 bottom-0 h-full origin-bottom transition-transform duration-75"
              style={{
                transform: `scaleY(${meterScale})`,
                background:
                  'linear-gradient(to top, #10E068 0%, #22C55E 65%, #F59E0B 88%, #EF4444 100%)',
              }}
            />
          </div>
        </div>
      </div>

      {/* Right Full-Bleed Light-Slate DAW Arrangement Lane with Colored Media Clip */}
      <WaveformCanvas
        peaks={peaks}
        duration={duration}
        currentTime={currentTime}
        color={stem.color}
        dimmed={!isAudible || stem.volume <= 0.001}
        gainScale={stem.volume}
        height={56}
        loopRange={loopRange}
        clipStyle
        altLane={trackIndex % 2 === 0}
        gridIntervalSec={gridIntervalSec}
        onSeek={onSeek}
        ariaLabel={`Forma d'onda ${stem.label}, clicca o trascina per spostare la riproduzione`}
      />
    </div>
  );
};
