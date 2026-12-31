import React, { useRef } from 'react';
import { Download, Loader2, Sliders } from 'lucide-react';
import type {
  ClickSettings,
  MasterEffectsState,
  StemControlState,
  StemId,
} from '../types/audio';

interface VerticalFaderProps {
  value: number;
  min?: number;
  max?: number;
  defaultValue?: number;
  accentColor?: string;
  ariaLabel: string;
  onChange: (val: number) => void;
}

const VerticalFader: React.FC<VerticalFaderProps> = ({
  value,
  min = 0,
  max = 1.5,
  defaultValue = 1,
  accentColor = '#E85D2A',
  ariaLabel,
  onChange,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const clamped = Math.max(min, Math.min(max, value));
  const pct = max > min ? ((clamped - min) / (max - min)) * 100 : 0;
  const unityPct = max > min ? ((1 - min) / (max - min)) * 100 : 66.7;

  const updateFromClientY = (clientY: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    const next = min + ratio * (max - min);
    onChange(Math.round(next * 100) / 100);
  };

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-orientation="vertical"
      aria-valuemin={Math.round(min * 100)}
      aria-valuemax={Math.round(max * 100)}
      aria-valuenow={Math.round(clamped * 100)}
      onPointerDown={(e) => {
        draggingRef.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        updateFromClientY(e.clientY);
      }}
      onPointerMove={(e) => {
        if (draggingRef.current) {
          updateFromClientY(e.clientY);
        }
      }}
      onPointerUp={(e) => {
        if (draggingRef.current) {
          draggingRef.current = false;
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      }}
      onDoubleClick={() => onChange(defaultValue)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          onChange(Math.min(max, Math.round((clamped + 0.05) * 100) / 100));
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          onChange(Math.max(min, Math.round((clamped - 0.05) * 100) / 100));
        }
      }}
      className="relative flex h-full w-7 cursor-ns-resize select-none items-center justify-center focus-visible:outline-2 focus-visible:outline-[#E85D2A]"
      title="Trascina per regolare il volume · Doppio clic per 0 dB"
    >
      {/* Subtle hardware scale ticks */}
      <div className="pointer-events-none absolute inset-y-1.5 left-0 flex flex-col justify-between">
        <span className="h-px w-1.5 bg-white/25" />
        <span className="h-px w-1 bg-white/15" />
        <span className="h-px w-1.5 bg-white/30" />
        <span className="h-px w-1 bg-white/15" />
        <span className="h-px w-1 bg-white/15" />
        <span className="h-px w-1.5 bg-white/20" />
      </div>

      {/* Unity 0 dB tick mark */}
      <div
        className="pointer-events-none absolute inset-x-0.5 h-px bg-white/25"
        style={{ bottom: `${unityPct}%` }}
      />

      {/* Recessed Fader Slot */}
      <div className="relative h-full w-[5px] overflow-hidden rounded-full bg-[#0E1115] shadow-[inset_0_1px_2px_rgba(0,0,0,0.95)]">
        <div
          className="absolute right-0 bottom-0 left-0 rounded-full opacity-65"
          style={{ height: `${pct}%`, backgroundColor: accentColor }}
        />
      </div>

      {/* Brushed Hardware Fader Cap */}
      <div
        className="pointer-events-none absolute left-1/2 flex h-[22px] w-[19px] -translate-x-1/2 translate-y-1/2 flex-col items-center justify-center rounded-[3px] border border-[#11151B] bg-gradient-to-b from-[#DCE2EA] via-[#9BA3B0] to-[#6D7582] shadow-[0_2px_4px_rgba(0,0,0,0.8)]"
        style={{ bottom: `${pct}%` }}
      >
        <span className="h-[2px] w-3.5 rounded-full bg-[#151920]" />
      </div>
    </div>
  );
};

interface VerticalVuMeterProps {
  level: number;
  dimmed?: boolean;
  stereo?: boolean;
}

const VerticalVuMeter: React.FC<VerticalVuMeterProps> = ({
  level,
  dimmed = false,
  stereo = false,
}) => {
  const clamped = dimmed ? 0 : Math.min(1, Math.max(0, level * 1.4));
  const secondary = dimmed ? 0 : Math.min(1, Math.max(0, level * 1.32));

  return (
    <div
      className={`flex h-full items-end gap-[2px] rounded-[2px] border border-black/50 bg-[#111419] p-[2px] shadow-[inset_0_1px_3px_rgba(0,0,0,0.8)] ${
        stereo ? 'w-[20px]' : 'w-[12px]'
      }`}
      aria-hidden="true"
    >
      <div className="relative h-full flex-1 overflow-hidden rounded-[1px] bg-[#181D24]">
        <div
          className="absolute inset-x-0 bottom-0 h-full origin-bottom transition-transform duration-75"
          style={{
            transform: `scaleY(${clamped})`,
            background:
              'linear-gradient(to top, #10E068 0%, #22C55E 64%, #F59E0B 86%, #EF4444 100%)',
          }}
        />
      </div>
      {stereo && (
        <div className="relative h-full flex-1 overflow-hidden rounded-[1px] bg-[#181D24]">
          <div
            className="absolute inset-x-0 bottom-0 h-full origin-bottom transition-transform duration-75"
            style={{
              transform: `scaleY(${secondary})`,
              background:
                'linear-gradient(to top, #10E068 0%, #22C55E 64%, #F59E0B 86%, #EF4444 100%)',
            }}
          />
        </div>
      )}
    </div>
  );
};

function formatDb(vol: number): string {
  if (vol <= 0.001) return '-∞ dB';
  const db = 20 * Math.log10(vol);
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

function formatPanShort(pan: number): string {
  if (Math.abs(pan) < 0.03) return 'center';
  return pan < 0
    ? `${Math.round(Math.abs(pan) * 100)}%L`
    : `${Math.round(pan * 100)}%R`;
}

interface MixerConsoleProps {
  activeStems: StemId[];
  stemControls: Record<StemId, StemControlState>;
  stemLevels: Record<StemId, number>;
  masterFx: MasterEffectsState;
  masterLevel: number;
  selectedFxTarget: 'master' | StemId;
  anySolo: boolean;
  hasTrack: boolean;
  exportingTarget: 'mix' | 'click' | StemId | null;
  clickSettings: ClickSettings;
  clickGenerated: boolean;
  clickGenerating: boolean;
  clickLevel: number;
  onSelectChannel: (target: 'master' | StemId) => void;
  onOpenChannelFx: (target: 'master' | StemId, tab?: 'eq' | 'comp' | 'fx') => void;
  onMasterVolumeChange: (val: number) => void;
  onToggleMasterEq: () => void;
  onToggleMasterComp: () => void;
  onToggleMasterReverb: () => void;
  onVolumeChange: (id: StemId, val: number) => void;
  onPanChange: (id: StemId, pan: number) => void;
  onReverbSendChange: (id: StemId, send: number) => void;
  onToggleMute: (id: StemId) => void;
  onToggleSolo: (id: StemId) => void;
  onToggleEq: (id: StemId) => void;
  onToggleComp: (id: StemId) => void;
  onToggleFx: (id: StemId) => void;
  onDownloadStem: (id: StemId) => void;
  onToggleClick: () => void;
  onUpdateClickVolume: (vol: number) => void;
  onDownloadClick: () => void;
}

export const MixerConsole: React.FC<MixerConsoleProps> = ({
  activeStems,
  stemControls,
  stemLevels,
  masterFx,
  masterLevel,
  selectedFxTarget,
  anySolo,
  hasTrack,
  exportingTarget,
  clickSettings,
  clickGenerated,
  clickGenerating,
  clickLevel,
  onSelectChannel,
  onOpenChannelFx,
  onMasterVolumeChange,
  onToggleMasterEq,
  onToggleMasterComp,
  onToggleMasterReverb,
  onVolumeChange,
  onPanChange,
  onReverbSendChange,
  onToggleMute,
  onToggleSolo,
  onToggleEq,
  onToggleComp,
  onToggleFx,
  onDownloadStem,
  onToggleClick,
  onUpdateClickVolume,
  onDownloadClick,
}) => {
  const masterSelected = selectedFxTarget === 'master';

  return (
    <div className="flex h-full min-h-0 w-full overflow-x-auto bg-[#7A828E]">
      {/* Pinned MASTER Channel Strip (REAPER Left Dock) */}
      <div
        onClick={() => onSelectChannel('master')}
        className={`sticky left-0 z-10 flex h-full w-[116px] shrink-0 flex-col border-r-2 border-[#1F232A] transition-colors ${
          masterSelected ? 'bg-[#B9C0CA]' : 'bg-[#949CA7]'
        }`}
      >
        {/* Top Dark Graphite Master Insert FX Header */}
        <div className="grid grid-cols-3 gap-1 border-b border-[#1D2128] bg-[#2B3038] p-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleMasterEq();
            }}
            title="Attiva/Disattiva EQ Master"
            className={`h-5 rounded-[2px] border font-mono text-[9px] font-bold transition-colors ${
              masterFx.eq.enabled
                ? 'border-[#15803D] bg-[#22C55E] text-[#052E16]'
                : 'border-white/[0.12] bg-[#1C2026] text-[#8A94A3] hover:text-white'
            }`}
          >
            EQ
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleMasterComp();
            }}
            title="Attiva/Disattiva Compressore Master"
            className={`h-5 rounded-[2px] border font-mono text-[9px] font-bold transition-colors ${
              masterFx.compressor.enabled
                ? 'border-[#0284C7] bg-[#38BDF8] text-[#082F49]'
                : 'border-white/[0.12] bg-[#1C2026] text-[#8A94A3] hover:text-white'
            }`}
          >
            CMP
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleMasterReverb();
            }}
            title="Attiva/Disattiva Riverbero Master"
            className={`h-5 rounded-[2px] border font-mono text-[9px] font-bold transition-colors ${
              masterFx.reverb.enabled
                ? 'border-[#7C3AED] bg-[#A78BFA] text-[#2E1065]'
                : 'border-white/[0.12] bg-[#1C2026] text-[#8A94A3] hover:text-white'
            }`}
          >
            REV
          </button>
        </div>

        {/* Master Name Plate */}
        <div className="flex items-center justify-between border-b border-[#5D6572] bg-[#2C313A] px-2 py-1">
          <span className="text-[11px] font-bold tracking-wider text-[#F8FAFC]">
            MASTER
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenChannelFx('master', 'eq');
            }}
            title="Apri EQ & Compressore Master"
            className="text-[#CBD5E1] transition-colors hover:text-white"
          >
            <Sliders className="h-3 w-3" />
          </button>
        </div>

        {/* dB Readout LCD */}
        <div className="mx-1.5 mt-1.5 rounded-[2px] border border-black/40 bg-[#1B1F25] py-0.5 text-center font-mono text-[10px] font-semibold tabular-nums text-[#E2E8F0]">
          {formatDb(masterFx.volume)}
        </div>

        {/* Recessed Dark Meter & Vertical Master Fader Well */}
        <div className="mx-1.5 mt-1.5 mb-1.5 flex min-h-[110px] flex-1 items-center justify-center gap-2.5 rounded-[3px] border border-[#3B414C] bg-[#20242B] px-2 py-2 shadow-[inset_0_1px_3px_rgba(0,0,0,0.65)]">
          <VerticalVuMeter level={masterLevel} stereo />
          <VerticalFader
            value={masterFx.volume}
            min={0}
            max={1.5}
            defaultValue={1}
            accentColor="#10E068"
            ariaLabel="Volume Master"
            onChange={onMasterVolumeChange}
          />
        </div>

        {/* Bottom Footer Label */}
        <div className="flex items-center justify-between border-t border-[#5D6572] bg-[#363C46] px-2 py-1 font-mono text-[10px] font-semibold text-[#D8DFE8]">
          <span>OUT 1-2</span>
          <span className="text-[#22C55E]">M</span>
        </div>
      </div>

      {/* Vertical Channel Strips for Every Active Stem */}
      <div className="flex h-full flex-1 items-stretch divide-x divide-[#575F6B]">
        {activeStems.map((id, idx) => {
          const stem = stemControls[id];
          const isSelected = selectedFxTarget === id;
          const isAudible = !stem.muted && (!anySolo || stem.solo);
          const isExporting = exportingTarget === id;

          return (
            <div
              key={id}
              onClick={() => onSelectChannel(id)}
              className={`flex h-full w-[104px] shrink-0 flex-col transition-colors ${
                isSelected
                  ? 'bg-[#C7CDD6]'
                  : isAudible
                    ? 'bg-[#A1A9B4] hover:bg-[#ACB4BF]'
                    : 'bg-[#868E99]'
              }`}
            >
              {/* Top Dark Graphite Insert FX Header (Green LEDs like REAPER) */}
              <div className="grid grid-cols-3 gap-1 border-b border-[#1D2128] bg-[#2B3038] p-1.5">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleEq(id);
                  }}
                  title={stem.eq.enabled ? 'Disattiva EQ' : 'Attiva EQ'}
                  className={`h-5 rounded-[2px] border font-mono text-[9px] font-bold transition-colors ${
                    stem.eq.enabled
                      ? 'border-[#15803D] bg-[#22C55E] text-[#052E16]'
                      : 'border-white/[0.12] bg-[#1C2026] text-[#8A94A3] hover:text-white'
                  }`}
                >
                  EQ
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleComp(id);
                  }}
                  title={
                    stem.compressor.enabled
                      ? 'Disattiva Compressore'
                      : 'Attiva Compressore'
                  }
                  className={`h-5 rounded-[2px] border font-mono text-[9px] font-bold transition-colors ${
                    stem.compressor.enabled
                      ? 'border-[#0284C7] bg-[#38BDF8] text-[#082F49]'
                      : 'border-white/[0.12] bg-[#1C2026] text-[#8A94A3] hover:text-white'
                  }`}
                >
                  CMP
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleFx(id);
                  }}
                  title={
                    stem.fxEnabled
                      ? 'Disattiva Mandata Effetti'
                      : 'Attiva Mandata Effetti'
                  }
                  className={`h-5 rounded-[2px] border font-mono text-[9px] font-bold transition-colors ${
                    stem.fxEnabled
                      ? 'border-[#7C3AED] bg-[#A78BFA] text-[#2E1065]'
                      : 'border-white/[0.12] bg-[#1C2026] text-[#8A94A3] hover:text-white'
                  }`}
                >
                  FX
                </button>
              </div>

              {/* Colored Channel Name Plate */}
              <div
                className="flex items-center justify-between gap-1 border-b border-[#4B5360] px-1.5 py-1"
                style={{
                  backgroundColor: `${stem.color}CC`,
                }}
              >
                <span className="truncate text-[11px] font-bold text-[#11151C]">
                  {stem.label}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenChannelFx(id, 'eq');
                  }}
                  title={`Apri EQ / Compressore per ${stem.label}`}
                  className="shrink-0 rounded bg-black/20 p-0.5 text-[#11151C] transition-colors hover:bg-black/30"
                >
                  <Sliders className="h-3 w-3" />
                </button>
              </div>

              {/* Pan & Reverb Send Micro Controls on Silver Faceplate */}
              <div
                className="flex flex-col gap-0.5 px-2 pt-1.5"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between font-mono text-[9px] font-semibold text-[#1E242E]">
                  <span>PAN</span>
                  <span className="tabular-nums">{formatPanShort(stem.pan)}</span>
                </div>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.02}
                  value={stem.pan}
                  aria-label={`Panoramica ${stem.label}`}
                  onChange={(e) => onPanChange(id, parseFloat(e.target.value))}
                  onDoubleClick={() => onPanChange(id, 0)}
                  className="studio-slider-silver h-2.5 w-full"
                />

                <div className="flex items-center justify-between font-mono text-[9px] font-semibold text-[#2A313D]">
                  <span>REV</span>
                  <span className="tabular-nums">
                    {stem.fxEnabled ? `${Math.round(stem.reverbSend * 100)}%` : 'OFF'}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={stem.reverbSend}
                  aria-label={`Mandata riverbero ${stem.label}`}
                  onChange={(e) =>
                    onReverbSendChange(id, parseFloat(e.target.value))
                  }
                  className={`studio-slider-silver h-2.5 w-full ${
                    stem.fxEnabled ? '' : 'opacity-40'
                  }`}
                />
              </div>

              {/* dB Value Box */}
              <div className="mx-1.5 mt-1 rounded-[2px] border border-black/35 bg-[#1B1F25] py-0.5 text-center font-mono text-[10px] font-semibold tabular-nums text-[#E2E8F0]">
                {formatDb(stem.volume)}
              </div>

              {/* Recessed Dark VU Meter + Vertical Fader + Hardware M/S Stack */}
              <div
                className="mx-1.5 mt-1.5 mb-1.5 flex min-h-[86px] flex-1 items-center justify-between gap-1 rounded-[3px] border border-[#3B414C] bg-[#20242B] px-1.5 py-1.5 shadow-[inset_0_1px_3px_rgba(0,0,0,0.65)]"
                onClick={(e) => e.stopPropagation()}
              >
                <VerticalVuMeter
                  level={stemLevels[id] ?? 0}
                  dimmed={!isAudible}
                />

                <VerticalFader
                  value={stem.volume}
                  min={0}
                  max={1.5}
                  defaultValue={1}
                  accentColor={stem.color}
                  ariaLabel={`Volume ${stem.label}`}
                  onChange={(v) => onVolumeChange(id, v)}
                />

                <div className="flex flex-col gap-1">
                  <button
                    type="button"
                    aria-pressed={stem.muted}
                    onClick={() => onToggleMute(id)}
                    title={`Mute ${stem.label}`}
                    className={`h-6 w-6 rounded-[3px] border font-mono text-[10px] font-bold transition-colors ${
                      stem.muted
                        ? 'border-[#991B1B] bg-[#DC2626] text-white'
                        : 'border-[#5D6470] bg-[#E8ECF1] text-[#1E232B] hover:bg-white'
                    }`}
                  >
                    M
                  </button>
                  <button
                    type="button"
                    aria-pressed={stem.solo}
                    onClick={() => onToggleSolo(id)}
                    title={`Solo ${stem.label}`}
                    className={`h-6 w-6 rounded-[3px] border font-mono text-[10px] font-bold transition-colors ${
                      stem.solo
                        ? 'border-[#B45309] bg-[#F59E0B] text-[#111827]'
                        : 'border-[#5D6470] bg-[#E8ECF1] text-[#1E232B] hover:bg-white'
                    }`}
                  >
                    S
                  </button>
                  <button
                    type="button"
                    disabled={isExporting || !hasTrack}
                    onClick={() => onDownloadStem(id)}
                    title={`Scarica ${stem.label} WAV`}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-[3px] border border-white/[0.15] bg-[#363C46] text-[#E2E8F0] transition-colors hover:bg-[#49515F] disabled:opacity-35"
                  >
                    {isExporting ? (
                      <Loader2 className="h-3 w-3 animate-spin text-[#FBBF24]" />
                    ) : (
                      <Download className="h-3 w-3" />
                    )}
                  </button>
                </div>
              </div>

              {/* Channel Index Footer */}
              <div className="flex items-center justify-between border-t border-[#575F6B] bg-[#363C46] px-2 py-1 font-mono text-[10px] font-bold text-[#E2E8F0]">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: stem.color }}
                />
                <span>{idx + 1}</span>
              </div>
            </div>
          );
        })}

        {/* Dedicated Vertical CLICK Channel Strip */}
        <div className="flex h-full w-[104px] shrink-0 flex-col bg-[#969FA9]">
          <div className="border-b border-[#1D2128] bg-[#2B3038] p-1.5">
            <button
              type="button"
              disabled={clickGenerating || !hasTrack}
              onClick={onToggleClick}
              className={`h-5 w-full rounded-[2px] border font-mono text-[9px] font-bold transition-colors disabled:opacity-45 ${
                clickGenerated && clickSettings.enabled
                  ? 'border-[#B45309] bg-[#F59E0B] text-[#111827]'
                  : 'border-white/[0.14] bg-[#1C2026] text-[#CBD5E1] hover:text-white'
              }`}
            >
              {clickGenerating
                ? 'ANALISI...'
                : !clickGenerated
                  ? 'GENERA'
                  : clickSettings.enabled
                    ? 'CLICK ON'
                    : 'CLICK OFF'}
            </button>
          </div>

          <div className="flex items-center justify-between border-b border-[#4B5360] bg-[#F59E0B]/85 px-2 py-1">
            <span className="truncate text-[11px] font-bold text-[#11151C]">
              Click
            </span>
            <span className="font-mono text-[10px] font-bold tabular-nums text-[#11151C]">
              {clickGenerated ? clickSettings.bpm : '—'}
            </span>
          </div>

          <div className="mx-1.5 mt-1.5 rounded-[2px] border border-black/35 bg-[#1B1F25] py-0.5 text-center font-mono text-[10px] font-semibold tabular-nums text-[#FDE68A]">
            {formatDb(clickSettings.volume)}
          </div>

          <div className="mx-1.5 mt-1.5 mb-1.5 flex min-h-[110px] flex-1 items-center justify-between gap-1 rounded-[3px] border border-[#3B414C] bg-[#20242B] px-1.5 py-2 shadow-[inset_0_1px_3px_rgba(0,0,0,0.65)]">
            <VerticalVuMeter
              level={clickLevel}
              dimmed={!clickGenerated || !clickSettings.enabled}
            />
            <VerticalFader
              value={clickSettings.volume}
              min={0}
              max={1.5}
              defaultValue={0.7}
              accentColor="#FBBF24"
              ariaLabel="Volume Click Metronomo"
              onChange={onUpdateClickVolume}
            />
            <div className="flex flex-col gap-1">
              <button
                type="button"
                disabled={exportingTarget === 'click' || !hasTrack}
                onClick={onDownloadClick}
                title="Scarica traccia Click WAV"
                className="inline-flex h-6 w-6 items-center justify-center rounded-[3px] border border-[#F59E0B]/50 bg-[#363C46] text-[#FDE68A] transition-colors hover:bg-[#49515F] disabled:opacity-35"
              >
                {exportingTarget === 'click' ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Download className="h-3 w-3" />
                )}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-[#575F6B] bg-[#363C46] px-2 py-1 font-mono text-[10px] font-bold text-[#FDE68A]">
            <span>BPM</span>
            <span>C</span>
          </div>
        </div>
      </div>
    </div>
  );
};
