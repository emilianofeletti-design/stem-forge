import React from 'react';
import { Download, Loader2, SlidersHorizontal, Volume2, VolumeX } from 'lucide-react';
import { isEqModified, type StemControlState, type StemId } from '../types/audio';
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
  onToggleEq: (id: StemId) => void;
  onToggleComp: (id: StemId) => void;
  onToggleFx: (id: StemId) => void;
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

  return (
    <div
      className={`grid grid-cols-1 gap-3 border-b border-white/[0.07] px-3.5 py-2.5 transition-colors last:border-b-0 lg:grid-cols-[264px_1fr] lg:items-center lg:gap-4 ${
        isSelectedForFx ? 'bg-white/[0.035]' : 'hover:bg-white/[0.015]'
      }`}
    >
      {/* Left Channel Strip */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onSelectFx(stem.id)}
            title={`Seleziona ${stem.label} nell'ispettore FX`}
            className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-[#E85D2A]"
          >
            <span
              className="h-3.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: isAudible ? stem.color : '#475569' }}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <h3 className="truncate text-[13px] font-semibold leading-tight text-[#F3F5F7]">
                {stem.label}
              </h3>
              <p className="truncate text-[11px] leading-tight text-[#8A94A3]">
                {stem.shortDesc}
              </p>
            </div>
          </button>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => onToggleMute(stem.id)}
              aria-pressed={stem.muted}
              title={`Silenzia ${stem.label}`}
              className={`flex h-7 w-7 items-center justify-center rounded-md border text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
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
              className={`flex h-7 w-7 items-center justify-center rounded-md border text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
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
              title={`Apri EQ, Compressore ed effetti per ${stem.label}`}
              className={`flex h-7 w-7 items-center justify-center rounded-md border transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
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
              className="flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.09] bg-[#181C22] text-[#B4BCC8] transition-colors hover:border-white/20 hover:text-white disabled:opacity-50 shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A]"
            >
              {isExporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Volume Slider + Tabular dB */}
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

        {/* Per-Track Quick Bypass Controls: EQ, COMP, FX */}
        <div className="grid grid-cols-3 gap-1.5 pt-0.5">
          <button
            type="button"
            onClick={() => onToggleEq(stem.id)}
            aria-pressed={stem.eq.enabled}
            title={
              stem.eq.enabled
                ? `Disabilita EQ su ${stem.label}`
                : `Abilita EQ su ${stem.label}`
            }
            className={`inline-flex h-6 items-center justify-center gap-1 rounded border font-mono text-[10px] font-semibold tracking-wide transition-colors focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
              stem.eq.enabled
                ? eqModified
                  ? 'border-[#E85D2A]/60 bg-[#E85D2A]/15 text-[#FBD3C2]'
                  : 'border-white/[0.14] bg-[#1C2129] text-[#E2E8F0] hover:border-white/25'
                : 'border-white/[0.06] bg-[#101318] text-[#64748B] line-through hover:text-[#94A3B8]'
            }`}
          >
            <span>EQ</span>
            {eqModified && stem.eq.enabled && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-[#E85D2A]"
                aria-hidden="true"
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => onToggleComp(stem.id)}
            aria-pressed={stem.compressor.enabled}
            title={
              stem.compressor.enabled
                ? `Disabilita Compressore su ${stem.label}`
                : `Abilita Compressore su ${stem.label}`
            }
            className={`inline-flex h-6 items-center justify-center gap-1 rounded border font-mono text-[10px] font-semibold tracking-wide transition-colors focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
              stem.compressor.enabled
                ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#BAE6FD]'
                : 'border-white/[0.06] bg-[#101318] text-[#64748B] hover:border-white/[0.15] hover:text-[#94A3B8]'
            }`}
          >
            <span>COMP</span>
            {stem.compressor.enabled && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-[#38BDF8]"
                aria-hidden="true"
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => onToggleFx(stem.id)}
            aria-pressed={stem.fxEnabled}
            title={
              stem.fxEnabled
                ? `Disabilita effetti (Riverbero ${Math.round(stem.reverbSend * 100)}%) su ${stem.label}`
                : `Riattiva effetti (Riverbero ${Math.round(stem.reverbSend * 100)}%) su ${stem.label}`
            }
            className={`inline-flex h-6 items-center justify-center gap-1 rounded border font-mono text-[10px] font-semibold tracking-wide transition-colors focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
              stem.fxEnabled
                ? fxHasSend
                  ? 'border-[#A78BFA]/55 bg-[#A78BFA]/15 text-[#DDD6FE]'
                  : 'border-white/[0.14] bg-[#1C2129] text-[#CBD5E1] hover:border-white/25'
                : 'border-white/[0.06] bg-[#101318] text-[#64748B] line-through hover:text-[#94A3B8]'
            }`}
          >
            <span>FX</span>
            {stem.fxEnabled && fxHasSend && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-[#A78BFA]"
                aria-hidden="true"
              />
            )}
          </button>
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
        height={64}
        loopRange={loopRange}
        onSeek={onSeek}
        ariaLabel={`Forma d'onda ${stem.label}, clicca o trascina per spostare la riproduzione`}
      />
    </div>
  );
};
