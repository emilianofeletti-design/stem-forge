import React from 'react';
import type {
  EQBand,
  MasterEffectsState,
  ParametricEQ,
  ReverbPresetId,
  StemControlState,
  StemId,
} from '../types/audio';
import { REVERB_PRESETS } from '../audio/reverbIR';
import type { StemAudioEngine } from '../audio/audioEngine';
import { ParametricEqEditor } from './ParametricEqEditor';

interface EffectsRackProps {
  activeStems: StemId[];
  selectedTarget: 'master' | StemId;
  onSelectTarget: (target: 'master' | StemId) => void;
  stemControls: Record<StemId, StemControlState>;
  masterFx: MasterEffectsState;
  engine: StemAudioEngine;
  isPlaying: boolean;
  onUpdateBand: (target: 'master' | StemId, bandId: number, patch: Partial<EQBand>) => void;
  onToggleGlobalEq: (target: 'master' | StemId, enabled: boolean) => void;
  onApplyEqPreset: (target: 'master' | StemId, bands: EQBand[]) => void;
  onResetCurrentEq: () => void;
  onUpdateStemPan: (id: StemId, pan: number) => void;
  onUpdateStemReverbSend: (id: StemId, send: number) => void;
  onUpdateReverb: (patch: Partial<MasterEffectsState['reverb']>) => void;
  onUpdatePitch: (patch: {
    pitchSemitones?: number;
    pitchCents?: number;
    pitchPreserveTempo?: boolean;
  }) => void;
}

const REVERB_LIST: ReverbPresetId[] = ['studio', 'hall', 'plate', 'ambient'];

export const EffectsRack: React.FC<EffectsRackProps> = ({
  activeStems,
  selectedTarget,
  onSelectTarget,
  stemControls,
  masterFx,
  engine,
  isPlaying,
  onUpdateBand,
  onToggleGlobalEq,
  onApplyEqPreset,
  onResetCurrentEq,
  onUpdateStemPan,
  onUpdateStemReverbSend,
  onUpdateReverb,
  onUpdatePitch,
}) => {
  const safeTarget: 'master' | StemId =
    selectedTarget === 'master' || activeStems.includes(selectedTarget)
      ? selectedTarget
      : 'master';

  const activeEq: ParametricEQ =
    safeTarget === 'master' ? masterFx.eq : stemControls[safeTarget].eq;

  const activeColor =
    safeTarget === 'master' ? '#E85D2A' : stemControls[safeTarget].color;

  const targetLabel =
    safeTarget === 'master' ? 'Master' : stemControls[safeTarget].label;

  const selectedStem = safeTarget !== 'master' ? stemControls[safeTarget] : null;

  const targetTabs: Array<{ id: 'master' | StemId; label: string; color: string }> = [
    { id: 'master', label: 'Master', color: '#E85D2A' },
    ...activeStems.map((id) => ({
      id,
      label: stemControls[id].label,
      color: stemControls[id].color,
    })),
  ];

  return (
    <section
      id="effetti"
      className="rounded-xl border border-white/[0.08] bg-[#14171C] p-5 sm:p-6"
    >
      {/* Header & Target Channel Switcher */}
      <div className="flex flex-col gap-4 border-b border-white/[0.07] pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-[#F3F5F7]">
            Processore Effetti · EQ Parametrico, Pitch &amp; Riverbero
          </h2>
          <p className="mt-0.5 text-xs text-[#8A94A3]">
            EQ 6 bande personalizzabile per canale, spostamento tonalità in tempo reale e riverbero Convolver stereo
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Seleziona canale per EQ ed effetti"
          className="flex flex-wrap items-center gap-1 rounded-lg bg-[#0D0F12] p-1"
        >
          {targetTabs.map((tab) => {
            const active = safeTarget === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => onSelectTarget(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
                  active
                    ? 'bg-[#22262E] text-white'
                    : 'text-[#8A94A3] hover:text-[#E2E8F0]'
                }`}
              >
                <span
                  className="h-2.5 w-1 rounded-full shrink-0"
                  style={{ backgroundColor: tab.color }}
                  aria-hidden="true"
                />
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Rack: Wide Pro Parametric EQ + Studio Reverb & Pan */}
      <div className="mt-5 grid grid-cols-1 gap-6 xl:grid-cols-[1.45fr_1fr] xl:gap-8">
        {/* Left: Full 6-Band Parametric EQ */}
        <ParametricEqEditor
          target={safeTarget}
          targetLabel={targetLabel}
          accentColor={activeColor}
          eq={activeEq}
          engine={engine}
          isPlaying={isPlaying}
          onUpdateBand={(bandId, patch) => onUpdateBand(safeTarget, bandId, patch)}
          onToggleGlobalEq={(enabled) => onToggleGlobalEq(safeTarget, enabled)}
          onApplyEqPreset={(bands) => onApplyEqPreset(safeTarget, bands)}
          onResetEq={onResetCurrentEq}
        />

        {/* Right: Reverb Convolver + Per-Stem Pan & Reverb Sends */}
        <div className="flex flex-col gap-5 border-t border-white/[0.07] pt-5 xl:border-t-0 xl:border-l xl:pt-0 xl:pl-8">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-sm font-medium text-[#E2E8F0]">
                Riverbero Convolver Stereo
              </span>
              <p className="text-xs text-[#8A94A3]">
                Risposta all’impulso stereo calcolata nel browser
              </p>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={masterFx.reverb.enabled}
              onClick={() => onUpdateReverb({ enabled: !masterFx.reverb.enabled })}
              className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
                masterFx.reverb.enabled
                  ? 'border-[#E85D2A]/70 bg-[#E85D2A]/15 text-[#F6A586]'
                  : 'border-white/[0.1] bg-[#181C22] text-[#8A94A3] hover:text-white'
              }`}
            >
              {masterFx.reverb.enabled ? 'Attivo' : 'Disattivo'}
            </button>
          </div>

          {/* Acoustic Space Selector */}
          <div className="grid grid-cols-2 gap-2">
            {REVERB_LIST.map((presetId) => {
              const cfg = REVERB_PRESETS[presetId];
              const isSelected = masterFx.reverb.preset === presetId;
              return (
                <button
                  key={presetId}
                  type="button"
                  onClick={() =>
                    onUpdateReverb({
                      preset: presetId,
                      decay: cfg.defaultDecay,
                      damping: cfg.defaultDamping,
                      enabled: true,
                    })
                  }
                  className={`rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
                    isSelected
                      ? 'border-[#E85D2A]/70 bg-[#1B1F27] text-white'
                      : 'border-white/[0.07] bg-[#101318] text-[#94A3B8] hover:border-white/[0.16] hover:text-white'
                  }`}
                >
                  <div className="text-xs font-semibold">{cfg.label}</div>
                  <div className="mt-0.5 line-clamp-1 text-[11px] text-[#7E8898]">
                    {cfg.description}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Reverb Parameters */}
          <div
            className={`grid grid-cols-1 gap-4 transition-opacity sm:grid-cols-3 ${
              masterFx.reverb.enabled ? 'opacity-100' : 'opacity-45'
            }`}
          >
            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between text-xs">
                <span className="font-medium text-[#CBD5E1]">Mix Wet</span>
                <span className="font-mono text-[11px] tabular-nums text-[#8A94A3]">
                  {Math.round(masterFx.reverb.wet * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={masterFx.reverb.wet}
                aria-label="Intensità riverbero Wet"
                onChange={(e) => onUpdateReverb({ wet: parseFloat(e.target.value) })}
                className="studio-slider w-full"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between text-xs">
                <span className="font-medium text-[#CBD5E1]">Decadimento</span>
                <span className="font-mono text-[11px] tabular-nums text-[#8A94A3]">
                  {masterFx.reverb.decay.toFixed(1)} s
                </span>
              </div>
              <input
                type="range"
                min={0.4}
                max={5.5}
                step={0.1}
                value={masterFx.reverb.decay}
                aria-label="Durata decadimento riverbero"
                onChange={(e) => onUpdateReverb({ decay: parseFloat(e.target.value) })}
                className="studio-slider w-full"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between text-xs">
                <span className="font-medium text-[#CBD5E1]">Damping Alti</span>
                <span className="font-mono text-[11px] tabular-nums text-[#8A94A3]">
                  {(masterFx.reverb.damping / 1000).toFixed(1)} kHz
                </span>
              </div>
              <input
                type="range"
                min={1400}
                max={14000}
                step={100}
                value={masterFx.reverb.damping}
                aria-label="Filtro smorzamento alte frequenze riverbero"
                onChange={(e) => onUpdateReverb({ damping: parseFloat(e.target.value) })}
                className="studio-slider w-full"
              />
            </div>
          </div>

          {/* Key Transposition & Pitch Shifter Module */}
          <div className="flex flex-col gap-3.5 border-t border-white/[0.07] pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="text-sm font-medium text-[#E2E8F0]">
                  Tonalità &amp; Pitch Shifter
                </span>
                <p className="text-xs text-[#8A94A3]">
                  Trasposizione ±12 semitoni e accordatura fine (±50 cent)
                </p>
              </div>

              <div className="flex items-center gap-1 rounded-md bg-[#0D0F12] p-0.5">
                <button
                  type="button"
                  onClick={() => onUpdatePitch({ pitchPreserveTempo: true })}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    masterFx.pitchPreserveTempo
                      ? 'bg-[#22262E] text-white'
                      : 'text-[#8A94A3] hover:text-white'
                  }`}
                >
                  Preserva Tempo
                </button>
                <button
                  type="button"
                  onClick={() => onUpdatePitch({ pitchPreserveTempo: false })}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    !masterFx.pitchPreserveTempo
                      ? 'bg-[#22262E] text-white'
                      : 'text-[#8A94A3] hover:text-white'
                  }`}
                >
                  Vinile
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {/* Semitones Slider */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-medium text-[#CBD5E1]">Tonalità (Semitoni)</span>
                  <span className="font-mono text-[11px] tabular-nums text-[#F1F5F9]">
                    {masterFx.pitchSemitones === 0
                      ? '0 st (Originale)'
                      : `${masterFx.pitchSemitones > 0 ? '+' : ''}${masterFx.pitchSemitones} st`}
                  </span>
                </div>
                <input
                  type="range"
                  min={-12}
                  max={12}
                  step={1}
                  value={masterFx.pitchSemitones}
                  aria-label="Spostamento tonalità in semitoni"
                  onChange={(e) =>
                    onUpdatePitch({ pitchSemitones: parseInt(e.target.value, 10) })
                  }
                  onDoubleClick={() => onUpdatePitch({ pitchSemitones: 0 })}
                  className="studio-slider w-full"
                />
              </div>

              {/* Fine Tune Cents Slider */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-medium text-[#CBD5E1]">Accordatura Fine</span>
                  <span className="font-mono text-[11px] tabular-nums text-[#F1F5F9]">
                    {masterFx.pitchCents > 0
                      ? `+${masterFx.pitchCents}`
                      : masterFx.pitchCents}{' '}
                    ct ({Math.round(440 * Math.pow(2, masterFx.pitchCents / 1200))} Hz)
                  </span>
                </div>
                <input
                  type="range"
                  min={-50}
                  max={50}
                  step={1}
                  value={masterFx.pitchCents}
                  aria-label="Accordatura fine in centesimi di semitono"
                  onChange={(e) =>
                    onUpdatePitch({ pitchCents: parseInt(e.target.value, 10) })
                  }
                  onDoubleClick={() => onUpdatePitch({ pitchCents: 0 })}
                  className="studio-slider w-full"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {[-2, -1, 0, 1, 2].map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => onUpdatePitch({ pitchSemitones: st })}
                  className={`rounded border px-2 py-0.5 font-mono text-[11px] tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                    masterFx.pitchSemitones === st
                      ? 'border-[#E85D2A]/70 bg-[#E85D2A]/15 text-[#F6A586]'
                      : 'border-white/[0.08] bg-[#101318] text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {st > 0 ? `+${st}` : st} st
                </button>
              ))}

              <button
                type="button"
                onClick={() =>
                  onUpdatePitch({
                    pitchCents: masterFx.pitchCents === -32 ? 0 : -32,
                  })
                }
                className={`ml-auto rounded border px-2.5 py-0.5 font-mono text-[11px] transition-colors whitespace-nowrap shrink-0 ${
                  masterFx.pitchCents === -32
                    ? 'border-[#E85D2A]/70 bg-[#E85D2A]/15 text-[#F6A586]'
                    : 'border-white/[0.08] bg-[#101318] text-[#94A3B8] hover:text-white'
                }`}
              >
                432 Hz (-32 ct)
              </button>

              {(masterFx.pitchSemitones !== 0 || masterFx.pitchCents !== 0) && (
                <button
                  type="button"
                  onClick={() => onUpdatePitch({ pitchSemitones: 0, pitchCents: 0 })}
                  className="rounded border border-white/[0.08] bg-[#101318] px-2.5 py-0.5 text-[11px] text-[#94A3B8] hover:text-white whitespace-nowrap shrink-0"
                >
                  Reset Pitch
                </button>
              )}
            </div>
          </div>

          {/* Stem-specific Pan & Reverb Send OR Master Sends Grid */}
          {selectedStem ? (
            <div className="grid grid-cols-1 gap-4 border-t border-white/[0.07] pt-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-medium text-[#CBD5E1]">
                    Panoramica · {selectedStem.label}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-[#8A94A3]">
                    {Math.abs(selectedStem.pan) < 0.03
                      ? 'Centro'
                      : selectedStem.pan < 0
                        ? `L ${Math.round(Math.abs(selectedStem.pan) * 100)}%`
                        : `R ${Math.round(selectedStem.pan * 100)}%`}
                  </span>
                </div>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.02}
                  value={selectedStem.pan}
                  aria-label={`Panoramica stereo ${selectedStem.label}`}
                  onChange={(e) => onUpdateStemPan(selectedStem.id, parseFloat(e.target.value))}
                  onDoubleClick={() => onUpdateStemPan(selectedStem.id, 0)}
                  className="studio-slider w-full"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-medium text-[#CBD5E1]">
                    Mandata Riverbero · {selectedStem.label}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-[#8A94A3]">
                    {Math.round(selectedStem.reverbSend * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={selectedStem.reverbSend}
                  aria-label={`Mandata riverbero ${selectedStem.label}`}
                  onChange={(e) =>
                    onUpdateStemReverbSend(selectedStem.id, parseFloat(e.target.value))
                  }
                  className="studio-slider w-full"
                />
              </div>
            </div>
          ) : (
            <div className="border-t border-white/[0.07] pt-4">
              <div className="mb-2.5 text-xs font-medium text-[#CBD5E1]">
                Mandate riverbero per traccia
              </div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                {activeStems.map((id) => {
                  const s = stemControls[id];
                  return (
                    <div key={id} className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-[#CBD5E1]">{s.label}</span>
                        <span className="font-mono tabular-nums text-[#8A94A3]">
                          {Math.round(s.reverbSend * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={s.reverbSend}
                        aria-label={`Mandata riverbero ${s.label}`}
                        onChange={(e) =>
                          onUpdateStemReverbSend(id, parseFloat(e.target.value))
                        }
                        className="studio-slider w-full"
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
