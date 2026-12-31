import React, { useRef } from 'react';
import {
  Activity,
  Crosshair,
  Download,
  Loader2,
  Power,
  RefreshCw,
  RotateCcw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { ClickSettings, ClickSoundStyle, TimeSignature } from '../types/audio';
import { CLICK_SOUND_LABELS } from '../audio/clickTrack';
import { WaveformCanvas } from './WaveformCanvas';

interface ClickTrackRowProps {
  isGenerated: boolean;
  isGenerating: boolean;
  sourceLabel: string;
  hasTempoDrift: boolean;
  hasTrackedBeats: boolean;
  settings: ClickSettings;
  detectedBpm: number;
  detectedOffset: number;
  peaks: Float32Array;
  duration: number;
  currentTime: number;
  level: number;
  isExporting: boolean;
  loopRange: [number, number] | null;
  gridIntervalSec: number;
  onGenerateFromDrums: () => void;
  onUpdate: (patch: Partial<ClickSettings>) => void;
  onAlignDownbeatHere: () => void;
  onDownloadClick: () => void;
  onSeek: (seconds: number) => void;
}

const TIME_SIGNATURES: TimeSignature[] = ['4/4', '3/4', '6/8', '2/4', '5/4', '7/8'];
const SOUND_STYLES: ClickSoundStyle[] = ['wood', 'digital', 'cowbell'];
const CLICK_COLOR = '#FBBF24';

function formatDb(vol: number): string {
  if (vol <= 0.001) return '-∞ dB';
  const db = 20 * Math.log10(vol);
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

export const ClickTrackRow: React.FC<ClickTrackRowProps> = ({
  isGenerated,
  isGenerating,
  sourceLabel,
  hasTempoDrift,
  hasTrackedBeats,
  settings,
  detectedBpm,
  detectedOffset,
  peaks,
  duration,
  currentTime,
  level,
  isExporting,
  loopRange,
  gridIntervalSec,
  onGenerateFromDrums,
  onUpdate,
  onAlignDownbeatHere,
  onDownloadClick,
  onSeek,
}) => {
  const tapTimesRef = useRef<number[]>([]);

  const handleTapTempo = () => {
    const now = performance.now();
    const recent = tapTimesRef.current.filter((t) => now - t < 2400);
    recent.push(now);
    if (recent.length > 6) recent.shift();
    tapTimesRef.current = recent;

    if (recent.length >= 2) {
      let sum = 0;
      for (let i = 1; i < recent.length; i++) {
        sum += recent[i] - recent[i - 1];
      }
      const avgMs = sum / (recent.length - 1);
      const bpm = Math.max(40, Math.min(240, Math.round((60000 / avgMs) * 2) / 2));
      onUpdate({ bpm, followDrums: false, enabled: true });
    }
  };

  const clampBpm = (val: number) => Math.max(40, Math.min(240, Math.round(val * 2) / 2));

  // Lazy on-demand placeholder before the user requests the Click track
  if (!isGenerated) {
    return (
      <div className="grid grid-cols-1 border-b border-[#5B626E] bg-[#959DA8] lg:grid-cols-[264px_1fr]">
        <div className="flex items-center justify-between gap-2 border-b border-[#5B626E] px-3 py-2 lg:border-b-0 lg:border-r lg:border-[#242830]">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className="h-3.5 w-1.5 shrink-0 rounded-full bg-[#D97706]"
              aria-hidden="true"
            />
            <span className="truncate text-xs font-bold text-[#14181F]">
              Click Metronomo
            </span>
          </div>
          <span className="font-mono text-[10px] font-semibold text-[#334155]">
            Su richiesta
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 bg-[#B5BCC6] px-3.5 py-2">
          <span className="text-xs font-medium text-[#1E242E]">
            Analizza Cassa e Rullante isolati solo quando serve per un metronomo agganciato ai colpi reali
          </span>

          <button
            type="button"
            onClick={onGenerateFromDrums}
            disabled={isGenerating || duration <= 0}
            className="inline-flex h-7 items-center justify-center gap-1.5 rounded border border-[#92400E] bg-[#F59E0B] px-3 text-[11px] font-bold text-[#111827] shadow-sm transition-colors hover:bg-[#FBBF24] disabled:opacity-45 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A]"
          >
            {isGenerating ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Analisi batteria...
              </>
            ) : (
              <>
                <Activity className="h-3.5 w-3.5" />
                Genera Metronomo da Batteria
              </>
            )}
          </button>
        </div>
      </div>
    );
  }

  const isLiveDrumMode = settings.followDrums && hasTrackedBeats;

  return (
    <div className="grid grid-cols-1 border-b border-[#5B626E] bg-[#959DA8] lg:grid-cols-[264px_1fr]">
      {/* Left Channel Strip */}
      <div className="flex flex-col gap-2 border-b border-[#5B626E] bg-[#2C313A] px-3 py-2 lg:border-b-0 lg:border-r lg:border-[#1A1D22]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className="h-3.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: settings.enabled ? CLICK_COLOR : '#475569' }}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-sm font-semibold text-[#F3F5F7]">
                  Traccia Click
                </h3>
                <span className="font-mono text-[11px] tabular-nums text-[#FBBF24]">
                  {settings.bpm} BPM · {settings.timeSignature}
                </span>
              </div>
              <p className="truncate text-xs text-[#8A94A3]">
                {sourceLabel} ·{' '}
                {isLiveDrumMode
                  ? hasTempoDrift
                    ? 'Agganciato live (tempo variabile)'
                    : 'Agganciato ai colpi batteria'
                  : 'Griglia BPM fissa · dry'}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => onUpdate({ enabled: !settings.enabled })}
              aria-pressed={settings.enabled}
              title={settings.enabled ? 'Disattiva traccia Click' : 'Attiva traccia Click'}
              className={`inline-flex h-8 items-center gap-1 rounded-md border px-2.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
                settings.enabled
                  ? 'border-[#FBBF24]/70 bg-[#FBBF24]/20 text-[#FDE68A]'
                  : 'border-white/[0.09] bg-[#181C22] text-[#94A3B8] hover:border-white/20 hover:text-white'
              }`}
            >
              <Power className="h-3.5 w-3.5" />
              {settings.enabled ? 'ON' : 'OFF'}
            </button>

            <button
              type="button"
              onClick={onDownloadClick}
              disabled={isExporting}
              title="Scarica Traccia Click in WAV"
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

        {/* Volume Slider + dB */}
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => onUpdate({ enabled: !settings.enabled })}
            aria-label={settings.enabled ? 'Disattiva Click' : 'Attiva Click'}
            className="text-[#8A94A3] transition-colors hover:text-white"
          >
            {!settings.enabled || settings.volume <= 0.001 ? (
              <VolumeX className="h-4 w-4 text-[#64748B]" />
            ) : (
              <Volume2 className="h-4 w-4 text-[#FBBF24]" />
            )}
          </button>

          <input
            type="range"
            min={0}
            max={1.5}
            step={0.01}
            value={settings.volume}
            aria-label="Volume traccia Click"
            onChange={(e) => onUpdate({ volume: parseFloat(e.target.value) })}
            onDoubleClick={() => onUpdate({ volume: 0.85 })}
            className="studio-slider flex-1"
          />

          <span className="w-16 text-right font-mono text-[11px] tabular-nums text-[#A0AAB8]">
            {formatDb(settings.volume)}
          </span>
        </div>

        {/* Live Click Meter */}
        <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.05]">
          <div
            className="h-full origin-left rounded-full transition-transform duration-75"
            style={{
              backgroundColor: CLICK_COLOR,
              transform: `scaleX(${settings.enabled ? Math.min(1, level) : 0})`,
            }}
          />
        </div>

        {/* Quick IEM Pan Selector (L / C / R) */}
        <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px] text-[#8A94A3]">
          <span>Pan Click (IEM)</span>
          <div className="flex items-center gap-1 rounded bg-[#0B0D10] p-0.5">
            {[
              { label: 'L 100%', val: -1 },
              { label: 'Centro', val: 0 },
              { label: 'R 100%', val: 1 },
            ].map((opt) => (
              <button
                key={opt.label}
                type="button"
                onClick={() => onUpdate({ pan: opt.val })}
                className={`rounded px-2 py-0.5 font-mono text-[10px] transition-colors whitespace-nowrap shrink-0 ${
                  Math.abs(settings.pan - opt.val) < 0.05
                    ? 'bg-[#22262E] text-white'
                    : 'text-[#8A94A3] hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Right Column: Click Grid Waveform + Studio Click Controls */}
      <div className="flex flex-col">
        <WaveformCanvas
          peaks={peaks}
          duration={duration}
          currentTime={currentTime}
          color={CLICK_COLOR}
          dimmed={!settings.enabled || settings.volume <= 0.001}
          gainScale={settings.volume}
          height={48}
          loopRange={loopRange}
          clipStyle
          gridIntervalSec={gridIntervalSec}
          onSeek={onSeek}
          ariaLabel="Forma d'onda traccia Click sincronizzata"
        />

        {/* Click Parameters Toolbar */}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-[#1A1D22] bg-[#282D35] px-3 py-1.5 text-xs">
          {/* Dynamic Drum-Locked vs Fixed BPM Grid Mode Toggle */}
          {hasTrackedBeats && (
            <div
              role="radiogroup"
              aria-label="Modalità sincronizzazione metronomo"
              className="flex items-center gap-0.5 rounded-md bg-[#161A22] p-0.5"
            >
              <button
                type="button"
                role="radio"
                aria-checked={settings.followDrums}
                onClick={() => onUpdate({ followDrums: true, bpm: detectedBpm })}
                title="Aggancia ogni battito ai colpi reali di Cassa e Rullante (segue anche le variazioni di tempo del batterista)"
                className={`rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  settings.followDrums
                    ? 'bg-[#FBBF24]/20 text-[#FDE68A]'
                    : 'text-[#8A94A3] hover:text-white'
                }`}
              >
                Segui batteria
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={!settings.followDrums}
                onClick={() => onUpdate({ followDrums: false })}
                title="Griglia metronomica costante a BPM fissi modificabili manualmente"
                className={`rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  !settings.followDrums
                    ? 'bg-[#252B36] text-white'
                    : 'text-[#8A94A3] hover:text-white'
                }`}
              >
                Griglia fissa
              </button>
            </div>
          )}

          {/* BPM Stepper + Half/Double + Tap Tempo */}
          <div className="flex items-center gap-1 rounded-md bg-[#161A22] p-0.5">
            <button
              type="button"
              onClick={() =>
                onUpdate({ bpm: clampBpm(settings.bpm - 1), followDrums: false })
              }
              title="Diminuisci di 1 BPM (passa a Griglia fissa)"
              className="flex h-7 w-6 items-center justify-center rounded font-mono text-xs text-[#CBD5E1] hover:bg-[#232832] hover:text-white"
            >
              −
            </button>
            <input
              type="number"
              min={40}
              max={240}
              step={0.5}
              value={settings.bpm}
              aria-label="BPM traccia Click"
              onChange={(e) => {
                const parsed = parseFloat(e.target.value);
                if (Number.isFinite(parsed)) {
                  onUpdate({ bpm: clampBpm(parsed), followDrums: false });
                }
              }}
              className="h-7 w-14 bg-transparent text-center font-mono text-xs font-semibold tabular-nums text-[#F8FAFC] focus:outline-none"
            />
            <span className="pr-1 font-mono text-[10px] text-[#7E8898]">BPM</span>
            <button
              type="button"
              onClick={() =>
                onUpdate({ bpm: clampBpm(settings.bpm + 1), followDrums: false })
              }
              title="Aumenta di 1 BPM (passa a Griglia fissa)"
              className="flex h-7 w-6 items-center justify-center rounded font-mono text-xs text-[#CBD5E1] hover:bg-[#232832] hover:text-white"
            >
              +
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              onUpdate({ bpm: clampBpm(settings.bpm / 2), followDrums: false })
            }
            title="Dimezza BPM (passa a Griglia fissa)"
            className="h-8 rounded-md border border-white/[0.08] bg-[#161A22] px-2 font-mono text-[11px] text-[#CBD5E1] transition-colors hover:border-white/20 hover:text-white whitespace-nowrap shrink-0"
          >
            ÷2
          </button>

          <button
            type="button"
            onClick={() =>
              onUpdate({ bpm: clampBpm(settings.bpm * 2), followDrums: false })
            }
            title="Raddoppia BPM (passa a Griglia fissa)"
            className="h-8 rounded-md border border-white/[0.08] bg-[#161A22] px-2 font-mono text-[11px] text-[#CBD5E1] transition-colors hover:border-white/20 hover:text-white whitespace-nowrap shrink-0"
          >
            ×2
          </button>

          <button
            type="button"
            onClick={handleTapTempo}
            title="Premi a ritmo per impostare i BPM manualmente"
            className="h-8 rounded-md border border-[#FBBF24]/40 bg-[#FBBF24]/10 px-2.5 text-[11px] font-semibold text-[#FDE68A] transition-colors hover:bg-[#FBBF24]/20 whitespace-nowrap shrink-0"
          >
            Tap Tempo
          </button>

          {/* Time Signature */}
          <select
            value={settings.timeSignature}
            aria-label="Metro musicale"
            onChange={(e) =>
              onUpdate({ timeSignature: e.target.value as TimeSignature })
            }
            className="h-8 rounded-md border border-white/[0.08] bg-[#161A22] px-2 font-mono text-[11px] text-[#E2E8F0] focus:border-[#E85D2A] focus:outline-none"
          >
            {TIME_SIGNATURES.map((ts) => (
              <option key={ts} value={ts}>
                {ts}
              </option>
            ))}
          </select>

          {/* Subdivision (Quarters vs Eighths) */}
          <div className="flex items-center gap-0.5 rounded-md bg-[#161A22] p-0.5">
            <button
              type="button"
              onClick={() => onUpdate({ subdivision: 1 })}
              className={`rounded px-2 py-1 font-mono text-[11px] transition-colors whitespace-nowrap shrink-0 ${
                settings.subdivision === 1
                  ? 'bg-[#252B36] text-white'
                  : 'text-[#8A94A3] hover:text-white'
              }`}
            >
              1/4
            </button>
            <button
              type="button"
              onClick={() => onUpdate({ subdivision: 2 })}
              className={`rounded px-2 py-1 font-mono text-[11px] transition-colors whitespace-nowrap shrink-0 ${
                settings.subdivision === 2
                  ? 'bg-[#252B36] text-white'
                  : 'text-[#8A94A3] hover:text-white'
              }`}
            >
              1/8
            </button>
          </div>

          {/* Click Sound Selector */}
          <select
            value={settings.sound}
            aria-label="Suono del metronomo"
            onChange={(e) =>
              onUpdate({ sound: e.target.value as ClickSoundStyle })
            }
            className="h-8 rounded-md border border-white/[0.08] bg-[#161A22] px-2 text-[11px] text-[#E2E8F0] focus:border-[#E85D2A] focus:outline-none"
          >
            {SOUND_STYLES.map((style) => (
              <option key={style} value={style}>
                {CLICK_SOUND_LABELS[style]}
              </option>
            ))}
          </select>

          {/* Downbeat Accent Toggle */}
          <button
            type="button"
            onClick={() => onUpdate({ accentDownbeat: !settings.accentDownbeat })}
            aria-pressed={settings.accentDownbeat}
            className={`h-8 rounded-md border px-2.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
              settings.accentDownbeat
                ? 'border-[#FBBF24]/50 bg-[#FBBF24]/12 text-[#FDE68A]'
                : 'border-white/[0.08] bg-[#161A22] text-[#8A94A3] hover:text-white'
            }`}
          >
            Accento 1
          </button>

          {/* Beat Grid Phase Nudge + Lock Downbeat to Playhead */}
          <div className="flex items-center gap-1 rounded-md bg-[#161A22] p-0.5">
            <button
              type="button"
              onClick={() =>
                onUpdate({ offsetMs: Math.max(-500, settings.offsetMs - 10) })
              }
              title="Anticipa la griglia di 10 ms"
              className="h-7 rounded px-1.5 font-mono text-[11px] text-[#CBD5E1] hover:bg-[#232832] hover:text-white"
            >
              −10
            </button>
            <span className="min-w-[54px] text-center font-mono text-[11px] tabular-nums text-[#A0AAB8]">
              {settings.offsetMs > 0 ? `+${settings.offsetMs}` : settings.offsetMs} ms
            </span>
            <button
              type="button"
              onClick={() =>
                onUpdate({ offsetMs: Math.min(500, settings.offsetMs + 10) })
              }
              title="Ritarda la griglia di 10 ms"
              className="h-7 rounded px-1.5 font-mono text-[11px] text-[#CBD5E1] hover:bg-[#232832] hover:text-white"
            >
              +10
            </button>
          </div>

          <button
            type="button"
            onClick={onAlignDownbeatHere}
            title="Allinea il primo battito (1) alla posizione attuale del cursore"
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#161A22] px-2.5 text-[11px] font-medium text-[#E2E8F0] transition-colors hover:border-[#FBBF24]/60 hover:text-white whitespace-nowrap shrink-0"
          >
            <Crosshair className="h-3.5 w-3.5 text-[#FBBF24]" />
            Imposta 1 qui
          </button>

          {(settings.bpm !== detectedBpm ||
            settings.offsetMs !== 0 ||
            Math.abs(settings.beatOffsetSec - detectedOffset) > 0.005 ||
            (hasTrackedBeats && !settings.followDrums)) && (
            <button
              type="button"
              onClick={() =>
                onUpdate({
                  bpm: detectedBpm,
                  beatOffsetSec: detectedOffset,
                  offsetMs: 0,
                  followDrums: hasTrackedBeats,
                })
              }
              title="Ripristina BPM e aggancio batteria rilevati automaticamente"
              className="inline-flex h-8 items-center gap-1 rounded-md border border-white/[0.08] bg-[#161A22] px-2 text-[11px] text-[#94A3B8] transition-colors hover:text-white whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3 w-3" />
              Auto
            </button>
          )}

          <button
            type="button"
            onClick={onGenerateFromDrums}
            disabled={isGenerating}
            title="Rianalizza la traccia batteria isolata"
            className="inline-flex h-8 items-center gap-1 rounded-md border border-white/[0.08] bg-[#161A22] px-2 text-[11px] text-[#94A3B8] transition-colors hover:text-white disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3 w-3 ${isGenerating ? 'animate-spin' : ''}`} />
            Ricalcola
          </button>
        </div>
      </div>
    </div>
  );
};
