import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Download,
  Loader2,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  ClickSettings,
  ExportOptions,
  ExportSampleRate,
  Mp3Bitrate,
  StemControlState,
  StemId,
  WavBitDepth,
} from '../types/audio';

interface ExportPanelProps {
  trackTitle: string;
  sampleRate: number;
  activeStems: StemId[];
  clickSettings: ClickSettings;
  clickGenerated: boolean;
  exportOptions: ExportOptions;
  exportingTarget: 'mix' | 'click' | StemId | null;
  stemControls: Record<StemId, StemControlState>;
  docked?: boolean;
  onUpdateExportOptions: (patch: Partial<ExportOptions>) => void;
  onExport: (target: 'mix' | 'click' | StemId) => void;
}

const MP3_BITRATES: { value: Mp3Bitrate; label: string }[] = [
  { value: 128, label: '128 kbps' },
  { value: 192, label: '192 kbps' },
  { value: 256, label: '256 kbps' },
  { value: 320, label: '320 kbps' },
];

const WAV_BIT_DEPTHS: { value: WavBitDepth; label: string }[] = [
  { value: 16, label: '16-bit (CD)' },
  { value: 24, label: '24-bit (Studio)' },
];

const SAMPLE_RATES: { value: ExportSampleRate; label: string }[] = [
  { value: 'source', label: 'Originale' },
  { value: 44100, label: '44.1 kHz' },
  { value: 48000, label: '48 kHz' },
];

export const ExportPanel: React.FC<ExportPanelProps> = ({
  trackTitle,
  sampleRate,
  activeStems,
  clickSettings,
  clickGenerated,
  exportOptions,
  exportingTarget,
  stemControls,
  docked = false,
  onUpdateExportOptions,
  onExport,
}) => {
  const [showAdvanced, setShowAdvanced] = useState(false);

  const formatUpper = exportOptions.format.toUpperCase();
  const formatDetail =
    exportOptions.format === 'mp3'
      ? `MP3 ${exportOptions.mp3Bitrate} kbps`
      : `WAV PCM ${exportOptions.wavBitDepth}-bit`;
  const effectiveSampleRate =
    exportOptions.sampleRate === 'source' ? sampleRate : exportOptions.sampleRate;

  const hasCustomAdvanced =
    exportOptions.format !== 'mp3' ||
    exportOptions.mp3Bitrate !== 320 ||
    exportOptions.sampleRate !== 'source' ||
    exportOptions.normalize ||
    !exportOptions.includeFx;

  return (
    <section
      id="esporta"
      className={
        docked
          ? 'flex flex-col gap-3'
          : 'rounded-lg border border-[#14171D] bg-[#2D323B] p-5 sm:p-6'
      }
    >
      {/* Top Action Row */}
      <div className="flex flex-col gap-3 border-b border-white/[0.08] pb-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-[#F3F6FA]">
            Esportazione Tracce {formatUpper} ({activeStems.length} Stem + Click)
          </h2>
          <p className="mt-0.5 truncate text-[11px] text-[#AEB6C2]">
            {trackTitle} · {formatDetail} · {(effectiveSampleRate / 1000).toFixed(1)} kHz Stereo ·{' '}
            {exportOptions.includeFx ? 'Con FX' : 'Dry'}
            {exportOptions.normalize ? ' · Normalizzato' : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            aria-expanded={showAdvanced}
            onClick={() => setShowAdvanced((v) => !v)}
            className={`inline-flex h-8 items-center gap-1.5 rounded border px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              showAdvanced || hasCustomAdvanced
                ? 'border-[#E85D2A]/60 bg-[#353B47] text-white'
                : 'border-white/[0.12] bg-[#262B33] text-[#CBD5E1] hover:bg-[#343A46] hover:text-white'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#E85D2A]" />
            <span>Opzioni avanzate</span>
            <span className="rounded bg-[#1B1F26] px-1.5 py-0.5 font-mono text-[10px] text-[#CBD5E1]">
              {exportOptions.format === 'mp3'
                ? `MP3 ${exportOptions.mp3Bitrate}k`
                : `WAV ${exportOptions.wavBitDepth}b`}
            </span>
            {showAdvanced ? (
              <ChevronUp className="h-3.5 w-3.5 text-[#9BA3B0]" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-[#9BA3B0]" />
            )}
          </button>

          <button
            type="button"
            disabled={exportingTarget !== null}
            onClick={() => onExport('mix')}
            className="inline-flex h-8 items-center justify-center gap-2 rounded bg-[#E85D2A] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] disabled:opacity-50 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E85D2A]"
          >
            {exportingTarget === 'mix' ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Esportazione {formatUpper}...
              </>
            ) : (
              <>
                <Download className="h-3.5 w-3.5" />
                {clickGenerated && clickSettings.enabled
                  ? `Scarica Mix + Click (${formatUpper})`
                  : `Scarica Mix Completo (${formatUpper})`}
              </>
            )}
          </button>
        </div>
      </div>

      {/* Collapsible Advanced DAW Render Settings */}
      {showAdvanced && (
        <div className="rounded-md border border-[#171A20] bg-[#22262E] p-3">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {/* Format */}
            <div className="flex flex-col gap-1.5">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#9BA3B0]">
                Formato file
              </span>
              <div
                role="radiogroup"
                aria-label="Formato esportazione"
                className="flex items-center gap-0.5 rounded border border-black/30 bg-[#1B1F26] p-0.5"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={exportOptions.format === 'mp3'}
                  onClick={() => onUpdateExportOptions({ format: 'mp3' })}
                  className={`flex-1 rounded px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    exportOptions.format === 'mp3'
                      ? 'bg-[#E85D2A] text-white'
                      : 'text-[#AEB6C2] hover:text-white'
                  }`}
                >
                  MP3 (Default)
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={exportOptions.format === 'wav'}
                  onClick={() => onUpdateExportOptions({ format: 'wav' })}
                  className={`flex-1 rounded px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    exportOptions.format === 'wav'
                      ? 'bg-[#464E5C] text-white'
                      : 'text-[#AEB6C2] hover:text-white'
                  }`}
                >
                  WAV Lossless
                </button>
              </div>
            </div>

            {/* Quality (Bitrate for MP3, Bit Depth for WAV) */}
            <div className="flex flex-col gap-1.5">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#9BA3B0]">
                {exportOptions.format === 'mp3' ? 'Bitrate MP3' : 'Profondità WAV'}
              </span>
              {exportOptions.format === 'mp3' ? (
                <div
                  role="radiogroup"
                  aria-label="Bitrate MP3"
                  className="flex items-center gap-0.5 rounded border border-black/30 bg-[#1B1F26] p-0.5"
                >
                  {MP3_BITRATES.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={exportOptions.mp3Bitrate === opt.value}
                      onClick={() => onUpdateExportOptions({ mp3Bitrate: opt.value })}
                      className={`flex-1 rounded px-1.5 py-1 font-mono text-[10px] font-medium transition-colors whitespace-nowrap ${
                        exportOptions.mp3Bitrate === opt.value
                          ? 'bg-[#464E5C] text-white'
                          : 'text-[#AEB6C2] hover:text-white'
                      }`}
                    >
                      {opt.value}k
                    </button>
                  ))}
                </div>
              ) : (
                <div
                  role="radiogroup"
                  aria-label="Profondità bit WAV"
                  className="flex items-center gap-0.5 rounded border border-black/30 bg-[#1B1F26] p-0.5"
                >
                  {WAV_BIT_DEPTHS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={exportOptions.wavBitDepth === opt.value}
                      onClick={() => onUpdateExportOptions({ wavBitDepth: opt.value })}
                      className={`flex-1 rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                        exportOptions.wavBitDepth === opt.value
                          ? 'bg-[#464E5C] text-white'
                          : 'text-[#AEB6C2] hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Sample Rate */}
            <div className="flex flex-col gap-1.5">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#9BA3B0]">
                Frequenza campionamento
              </span>
              <div
                role="radiogroup"
                aria-label="Frequenza campionamento"
                className="flex items-center gap-0.5 rounded border border-black/30 bg-[#1B1F26] p-0.5"
              >
                {SAMPLE_RATES.map((opt) => (
                  <button
                    key={String(opt.value)}
                    type="button"
                    role="radio"
                    aria-checked={exportOptions.sampleRate === opt.value}
                    onClick={() => onUpdateExportOptions({ sampleRate: opt.value })}
                    className={`flex-1 rounded px-2 py-1 text-[10px] font-medium transition-colors whitespace-nowrap ${
                      exportOptions.sampleRate === opt.value
                        ? 'bg-[#464E5C] text-white'
                        : 'text-[#AEB6C2] hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Processing Checkboxes */}
            <div className="flex flex-col justify-center gap-1.5">
              <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-[#E2E8F0] select-none">
                <input
                  type="checkbox"
                  checked={exportOptions.includeFx}
                  onChange={(e) => onUpdateExportOptions({ includeFx: e.target.checked })}
                  className="h-3.5 w-3.5 rounded border-white/20 bg-[#1B1F26] accent-[#E85D2A]"
                />
                Includi EQ, Comp, Pan, Riverbero e Pitch
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-[#E2E8F0] select-none">
                <input
                  type="checkbox"
                  checked={exportOptions.normalize}
                  onChange={(e) => onUpdateExportOptions({ normalize: e.target.checked })}
                  className="h-3.5 w-3.5 rounded border-white/20 bg-[#1B1F26] accent-[#E85D2A]"
                />
                Normalizza picco (-0.5 dBFS)
              </label>
            </div>
          </div>
        </div>
      )}

      {/* Stem & Click Individual Export Cards */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
        {activeStems.map((id) => {
          const stem = stemControls[id];
          const busy = exportingTarget === id;
          return (
            <button
              key={id}
              type="button"
              disabled={exportingTarget !== null}
              onClick={() => onExport(id)}
              className="flex items-center justify-between gap-2 rounded border border-[#181B21] bg-[#323844] px-3 py-2.5 text-left transition-colors hover:border-white/25 hover:bg-[#3C4352] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[#E85D2A]"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className="h-4 w-1.5 shrink-0 rounded-xs"
                  style={{ backgroundColor: stem.color }}
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-[#F3F6FA]">
                    {stem.label}
                  </div>
                  <div className="font-mono text-[10px] text-[#B6BFCB]">
                    {exportOptions.includeFx
                      ? `${formatUpper} · Con FX`
                      : `${formatUpper} · Dry`}
                  </div>
                </div>
              </div>

              {busy ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#E85D2A]" />
              ) : (
                <Download className="h-4 w-4 shrink-0 text-[#CBD5E1]" />
              )}
            </button>
          );
        })}

        {/* Standalone Click Track Export */}
        <button
          type="button"
          disabled={exportingTarget !== null}
          onClick={() => onExport('click')}
          className="flex items-center justify-between gap-2 rounded border border-[#F59E0B]/40 bg-[#363329] px-3 py-2.5 text-left transition-colors hover:border-[#FBBF24]/70 hover:bg-[#413C2E] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[#E85D2A]"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className="h-4 w-1.5 shrink-0 rounded-xs bg-[#F59E0B]"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-[#FEF08A]">
                Traccia Click
              </div>
              <div className="font-mono text-[10px] tabular-nums text-[#D8CFC0]">
                {clickGenerated
                  ? `${formatUpper} · ${clickSettings.bpm} BPM · ${
                      clickSettings.followDrums
                        ? 'Live'
                        : clickSettings.timeSignature
                    }`
                  : `Genera (${formatUpper})`}
              </div>
            </div>
          </div>

          {exportingTarget === 'click' ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#FBBF24]" />
          ) : (
            <Download className="h-4 w-4 shrink-0 text-[#FBBF24]" />
          )}
        </button>
      </div>
    </section>
  );
};
