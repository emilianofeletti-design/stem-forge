import React from 'react';
import { Download, Loader2 } from 'lucide-react';
import { STEM_ORDER, type StemControlState, type StemId } from '../types/audio';

interface ExportPanelProps {
  trackTitle: string;
  sampleRate: number;
  includeFx: boolean;
  exportingTarget: 'mix' | StemId | null;
  stemControls: Record<StemId, StemControlState>;
  onToggleIncludeFx: (val: boolean) => void;
  onExport: (target: 'mix' | StemId) => void;
}

export const ExportPanel: React.FC<ExportPanelProps> = ({
  trackTitle,
  sampleRate,
  includeFx,
  exportingTarget,
  stemControls,
  onToggleIncludeFx,
  onExport,
}) => {
  return (
    <section
      id="esporta"
      className="rounded-xl border border-white/[0.08] bg-[#14171C] p-5 sm:p-6"
    >
      <div className="flex flex-col gap-4 border-b border-white/[0.07] pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-[#F3F5F7]">
            Esportazione Tracce WAV
          </h2>
          <p className="mt-0.5 text-xs text-[#8A94A3]">
            {trackTitle} · PCM Stereo 16-bit · {(sampleRate / 1000).toFixed(1)} kHz · Rendering offline nel browser
          </p>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2.5 text-xs text-[#CBD5E1] select-none">
          <input
            type="checkbox"
            checked={includeFx}
            onChange={(e) => onToggleIncludeFx(e.target.checked)}
            className="h-4 w-4 rounded border-white/20 bg-[#0D0F12] accent-[#E85D2A]"
          />
          Includi EQ, Pitch, Pan, Riverbero e velocità attivi
        </label>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
        {STEM_ORDER.map((id) => {
          const stem = stemControls[id];
          const busy = exportingTarget === id;
          return (
            <button
              key={id}
              type="button"
              disabled={exportingTarget !== null}
              onClick={() => onExport(id)}
              className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.09] bg-[#101318] px-3.5 py-3 text-left transition-colors hover:border-white/20 hover:bg-[#171B22] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[#E85D2A]"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className="h-3 w-1.5 shrink-0 rounded-full"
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

        <button
          type="button"
          disabled={exportingTarget !== null}
          onClick={() => onExport('mix')}
          className="flex items-center justify-center gap-2 rounded-lg bg-[#E85D2A] px-4 py-3 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] disabled:opacity-50 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E85D2A]"
        >
          {exportingTarget === 'mix' ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Rendering...
            </>
          ) : (
            <>
              <Download className="h-4 w-4" />
              Scarica Mix Completo
            </>
          )}
        </button>
      </div>
    </section>
  );
};
