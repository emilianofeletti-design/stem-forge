import React from 'react';
import { Download, Loader2 } from 'lucide-react';
import type { ClickSettings, StemControlState, StemId } from '../types/audio';

interface ExportPanelProps {
  trackTitle: string;
  sampleRate: number;
  activeStems: StemId[];
  clickSettings: ClickSettings;
  clickGenerated: boolean;
  includeFx: boolean;
  exportingTarget: 'mix' | 'click' | StemId | null;
  stemControls: Record<StemId, StemControlState>;
  docked?: boolean;
  onToggleIncludeFx: (val: boolean) => void;
  onExport: (target: 'mix' | 'click' | StemId) => void;
}

export const ExportPanel: React.FC<ExportPanelProps> = ({
  trackTitle,
  sampleRate,
  activeStems,
  clickSettings,
  clickGenerated,
  includeFx,
  exportingTarget,
  stemControls,
  docked = false,
  onToggleIncludeFx,
  onExport,
}) => {
  return (
    <section
      id="esporta"
      className={
        docked
          ? 'flex flex-col gap-4'
          : 'rounded-xl border border-white/[0.08] bg-[#14171C] p-5 sm:p-6'
      }
    >
      <div
        className={`flex flex-col gap-3.5 border-b border-white/[0.07] pb-4 ${
          docked ? '' : 'lg:flex-row lg:items-center lg:justify-between'
        }`}
      >
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-[#F3F5F7]">
            Esportazione WAV ({activeStems.length} Stem + Click)
          </h2>
          <p className="mt-0.5 truncate text-[11px] text-[#8A94A3]">
            {trackTitle} · PCM 16-bit · {(sampleRate / 1000).toFixed(1)} kHz Stereo
          </p>
        </div>

        <div className={`flex flex-wrap items-center gap-3 ${docked ? 'flex-col items-stretch' : ''}`}>
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#CBD5E1] select-none">
            <input
              type="checkbox"
              checked={includeFx}
              onChange={(e) => onToggleIncludeFx(e.target.checked)}
              className="h-4 w-4 rounded border-white/20 bg-[#0D0F12] accent-[#E85D2A]"
            />
            Includi EQ, Compressore, Pitch, Pan, Riverbero e velocità
          </label>

          <button
            type="button"
            disabled={exportingTarget !== null}
            onClick={() => onExport('mix')}
            className={`inline-flex items-center justify-center gap-2 rounded-lg bg-[#E85D2A] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] disabled:opacity-50 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E85D2A] ${
              docked ? 'w-full' : ''
            }`}
          >
            {exportingTarget === 'mix' ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Rendering...
              </>
            ) : (
              <>
                <Download className="h-4 w-4" />
                {clickGenerated && clickSettings.enabled
                  ? 'Scarica Mix + Click'
                  : 'Scarica Mix Completo'}
              </>
            )}
          </button>
        </div>
      </div>

      <div
        className={`grid grid-cols-1 gap-2 sm:grid-cols-2 ${
          docked
            ? ''
            : activeStems.length === 6
              ? 'mt-4 lg:grid-cols-3'
              : 'mt-4 lg:grid-cols-4'
        }`}
      >
        {activeStems.map((id) => {
          const stem = stemControls[id];
          const busy = exportingTarget === id;
          return (
            <button
              key={id}
              type="button"
              disabled={exportingTarget !== null}
              onClick={() => onExport(id)}
              className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.09] bg-[#101318] px-3 py-2.5 text-left transition-colors hover:border-white/20 hover:bg-[#171B22] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[#E85D2A]"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className="h-3.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: stem.color }}
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-[#F1F5F9]">
                    {stem.label}
                  </div>
                  <div className="font-mono text-[11px] text-[#7E8898]">
                    {includeFx ? 'WAV · FX' : 'WAV · Dry'}
                  </div>
                </div>
              </div>

              {busy ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#E85D2A]" />
              ) : (
                <Download className="h-4 w-4 shrink-0 text-[#8A94A3]" />
              )}
            </button>
          );
        })}

        {/* Standalone Click Track WAV Export */}
        <button
          type="button"
          disabled={exportingTarget !== null}
          onClick={() => onExport('click')}
          className={`flex items-center justify-between gap-2 rounded-lg border border-[#FBBF24]/25 bg-[#12161E] px-3 py-2.5 text-left transition-colors hover:border-[#FBBF24]/50 hover:bg-[#181D27] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
            docked ? 'sm:col-span-2' : ''
          }`}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className="h-3.5 w-1.5 shrink-0 rounded-full bg-[#FBBF24]"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-[#FDE68A]">
                Traccia Click
              </div>
              <div className="font-mono text-[11px] tabular-nums text-[#8A94A3]">
                {clickGenerated
                  ? `${clickSettings.bpm} BPM · ${
                      clickSettings.followDrums
                        ? 'Live Batteria'
                        : clickSettings.timeSignature
                    } · WAV`
                  : 'Genera da Batteria · WAV'}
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
