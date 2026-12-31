import React, { useEffect, useRef } from 'react';
import { RotateCcw } from 'lucide-react';
import {
  COMPRESSOR_PRESETS,
  type CompressorSettings,
  type EQBand,
  type MasterEffectsState,
  type ParametricEQ,
  type ReverbPresetId,
  type StemControlState,
  type StemId,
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
  docked?: boolean;
  activeTab?: 'eq' | 'comp' | 'fx';
  onUpdateBand: (target: 'master' | StemId, bandId: number, patch: Partial<EQBand>) => void;
  onToggleGlobalEq: (target: 'master' | StemId, enabled: boolean) => void;
  onApplyEqPreset: (target: 'master' | StemId, bands: EQBand[]) => void;
  onResetCurrentEq: () => void;
  onUpdateCompressor: (
    target: 'master' | StemId,
    patch: Partial<CompressorSettings>
  ) => void;
  onResetCurrentCompressor: () => void;
  onUpdateStemPan: (id: StemId, pan: number) => void;
  onUpdateStemReverbSend: (id: StemId, send: number) => void;
  onToggleStemFx: (id: StemId) => void;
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
  docked = false,
  activeTab,
  onUpdateBand,
  onToggleGlobalEq,
  onApplyEqPreset,
  onResetCurrentEq,
  onUpdateCompressor,
  onResetCurrentCompressor,
  onUpdateStemPan,
  onUpdateStemReverbSend,
  onToggleStemFx,
  onUpdateReverb,
  onUpdatePitch,
}) => {
  const safeTarget: 'master' | StemId =
    selectedTarget === 'master' || activeStems.includes(selectedTarget)
      ? selectedTarget
      : 'master';

  const activeEq: ParametricEQ =
    safeTarget === 'master' ? masterFx.eq : stemControls[safeTarget].eq;

  const activeComp: CompressorSettings =
    safeTarget === 'master'
      ? masterFx.compressor
      : stemControls[safeTarget].compressor;

  const activeColor =
    safeTarget === 'master' ? '#E85D2A' : stemControls[safeTarget].color;

  const targetLabel =
    safeTarget === 'master' ? 'Master' : stemControls[safeTarget].label;

  const selectedStem = safeTarget !== 'master' ? stemControls[safeTarget] : null;

  // Live Gain Reduction (GR) meter driven via DOM refs so 60fps metering triggers zero React re-renders
  const grBarRef = useRef<HTMLDivElement | null>(null);
  const grTextRef = useRef<HTMLSpanElement | null>(null);

  const showEqSection = !docked || !activeTab || activeTab === 'eq';
  const showCompSection = !docked || !activeTab || activeTab === 'comp';
  const showFxSection = !docked || !activeTab || activeTab === 'fx';

  useEffect(() => {
    if (!isPlaying || !activeComp.enabled || !showCompSection) {
      if (grBarRef.current) grBarRef.current.style.transform = 'scaleX(0)';
      if (grTextRef.current) grTextRef.current.textContent = '0.0 dB';
      return;
    }

    let rafId = 0;
    const tick = () => {
      const redDb = engine.getCompressorReduction(safeTarget);
      const norm = Math.min(1, Math.abs(redDb) / 20);
      if (grBarRef.current) {
        grBarRef.current.style.transform = `scaleX(${norm})`;
      }
      if (grTextRef.current) {
        grTextRef.current.textContent = `${redDb < -0.05 ? redDb.toFixed(1) : '0.0'} dB`;
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [engine, isPlaying, activeComp.enabled, safeTarget, showCompSection]);

  const targetTabs: Array<{ id: 'master' | StemId; label: string; color: string }> = [
    { id: 'master', label: 'Master', color: '#E85D2A' },
    ...activeStems.map((id) => ({
      id,
      label: stemControls[id].label,
      color: stemControls[id].color,
    })),
  ];

  const channelSwitcher = (
    <div
      role="tablist"
      aria-label="Seleziona canale per EQ, compressore ed effetti"
      className="flex flex-wrap items-center gap-0.5 rounded bg-[#1B1F26] p-0.5 border border-black/30"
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
            className={`inline-flex items-center gap-1.5 rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
              active
                ? 'bg-[#464E5C] text-white'
                : 'text-[#AEB6C2] hover:text-white'
            }`}
          >
            <span
              className="h-2.5 w-1.5 rounded-xs shrink-0"
              style={{ backgroundColor: tab.color }}
              aria-hidden="true"
            />
            {tab.label}
          </button>
        );
      })}
    </div>
  );

  const compressorSection = (
    <div
      className={`flex flex-col gap-4 ${
        !docked ? 'border-t border-white/[0.07] pt-5' : ''
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <div className="flex items-center gap-2">
            <span
              className="h-3 w-1 rounded-full shrink-0"
              style={{ backgroundColor: activeColor }}
              aria-hidden="true"
            />
            <span className="text-sm font-medium text-[#E2E8F0]">
              Compressore · {targetLabel}
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-[#8A94A3]">
            Dinamica, punch e makeup gain live e in export WAV
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          {/* Live Gain Reduction Meter */}
          <div className="flex items-center gap-1.5 rounded border border-[#14171D] bg-[#1B1F26] px-2 py-1">
            <span className="font-mono text-[10px] text-[#9BA3B0]">GR</span>
            <div className="h-1.5 w-14 overflow-hidden rounded-full bg-black/40">
              <div
                ref={grBarRef}
                className="h-full origin-right rounded-full bg-[#38BDF8] transition-transform duration-75"
                style={{ transform: 'scaleX(0)' }}
              />
            </div>
            <span
              ref={grTextRef}
              className="w-11 text-right font-mono text-[11px] tabular-nums text-[#BAE6FD]"
            >
              0.0 dB
            </span>
          </div>

          <button
            type="button"
            onClick={onResetCurrentCompressor}
            title="Ripristina parametri compressore predefiniti"
            className="inline-flex h-7 items-center gap-1 rounded border border-white/[0.12] bg-[#343A46] px-2 text-[11px] text-[#D8DFE9] transition-colors hover:bg-[#464E5C] hover:text-white whitespace-nowrap shrink-0"
          >
            <RotateCcw className="h-3 w-3" />
            Reset
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={activeComp.enabled}
            onClick={() =>
              onUpdateCompressor(safeTarget, { enabled: !activeComp.enabled })
            }
            className={`h-7 rounded border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
              activeComp.enabled
                ? 'border-[#38BDF8]/70 bg-[#0284C7]/30 text-[#BAE6FD]'
                : 'border-white/[0.12] bg-[#343A46] text-[#AEB6C2] hover:text-white'
            }`}
          >
            {activeComp.enabled ? 'Attivo' : 'Disattivo'}
          </button>
        </div>
      </div>

      {/* Compressor Quick Presets */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-0.5 text-[11px] text-[#9BA3B0]">Preset</span>
        {COMPRESSOR_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() =>
              onUpdateCompressor(safeTarget, {
                ...preset.settings,
                enabled: true,
              })
            }
            className="rounded border border-white/[0.1] bg-[#323844] px-2.5 py-1 text-[11px] font-medium text-[#D8DFE9] transition-colors hover:border-[#38BDF8]/60 hover:bg-[#3F4655] hover:text-white whitespace-nowrap shrink-0"
          >
            {preset.name}
          </button>
        ))}
      </div>

      {/* 6 Studio Compressor Parameters */}
      <div
        className={`grid grid-cols-1 gap-x-5 gap-y-3 transition-opacity sm:grid-cols-3 ${
          activeComp.enabled ? 'opacity-100' : 'opacity-45'
        }`}
      >
              {/* Threshold */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-medium text-[#CBD5E1]">Soglia</span>
                  <span className="font-mono text-[11px] tabular-nums text-[#F1F5F9]">
                    {activeComp.threshold.toFixed(1)} dB
                  </span>
                </div>
                <input
                  type="range"
                  min={-50}
                  max={0}
                  step={0.5}
                  value={activeComp.threshold}
                  aria-label="Soglia compressore in dB"
                  onChange={(e) =>
                    onUpdateCompressor(safeTarget, {
                      threshold: parseFloat(e.target.value),
                      enabled: true,
                    })
                  }
                  onDoubleClick={() =>
                    onUpdateCompressor(safeTarget, { threshold: -18 })
                  }
                  className="studio-slider w-full"
                />
              </div>

              {/* Ratio */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-medium text-[#CBD5E1]">Rapporto</span>
                  <span className="font-mono text-[11px] tabular-nums text-[#F1F5F9]">
                    {activeComp.ratio.toFixed(1)}:1
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={20}
                  step={0.1}
                  value={activeComp.ratio}
                  aria-label="Rapporto di compressione"
                  onChange={(e) =>
                    onUpdateCompressor(safeTarget, {
                      ratio: parseFloat(e.target.value),
                      enabled: true,
                    })
                  }
                  onDoubleClick={() => onUpdateCompressor(safeTarget, { ratio: 3.5 })}
                  className="studio-slider w-full"
                />
              </div>

              {/* Makeup Gain */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-medium text-[#CBD5E1]">Makeup Gain</span>
                  <span className="font-mono text-[11px] tabular-nums text-[#F1F5F9]">
                    {activeComp.makeupGainDb > 0 ? '+' : ''}
                    {activeComp.makeupGainDb.toFixed(1)} dB
                  </span>
                </div>
                <input
                  type="range"
                  min={-6}
                  max={18}
                  step={0.5}
                  value={activeComp.makeupGainDb}
                  aria-label="Makeup gain compressore in dB"
                  onChange={(e) =>
                    onUpdateCompressor(safeTarget, {
                      makeupGainDb: parseFloat(e.target.value),
                      enabled: true,
                    })
                  }
                  onDoubleClick={() =>
                    onUpdateCompressor(safeTarget, { makeupGainDb: 0 })
                  }
                  className="studio-slider w-full"
                />
              </div>

              {/* Attack */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-medium text-[#CBD5E1]">Attacco</span>
                  <span className="font-mono text-[11px] tabular-nums text-[#8A94A3]">
                    {Math.round(activeComp.attack * 1000)} ms
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={120}
                  step={1}
                  value={Math.round(activeComp.attack * 1000)}
                  aria-label="Tempo di attacco compressore in millisecondi"
                  onChange={(e) =>
                    onUpdateCompressor(safeTarget, {
                      attack: parseInt(e.target.value, 10) / 1000,
                      enabled: true,
                    })
                  }
                  onDoubleClick={() => onUpdateCompressor(safeTarget, { attack: 0.01 })}
                  className="studio-slider w-full"
                />
              </div>

              {/* Release */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-medium text-[#CBD5E1]">Rilascio</span>
                  <span className="font-mono text-[11px] tabular-nums text-[#8A94A3]">
                    {Math.round(activeComp.release * 1000)} ms
                  </span>
                </div>
                <input
                  type="range"
                  min={20}
                  max={1000}
                  step={5}
                  value={Math.round(activeComp.release * 1000)}
                  aria-label="Tempo di rilascio compressore in millisecondi"
                  onChange={(e) =>
                    onUpdateCompressor(safeTarget, {
                      release: parseInt(e.target.value, 10) / 1000,
                      enabled: true,
                    })
                  }
                  onDoubleClick={() =>
                    onUpdateCompressor(safeTarget, { release: 0.15 })
                  }
                  className="studio-slider w-full"
                />
              </div>

              {/* Knee */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-medium text-[#CBD5E1]">Curva (Knee)</span>
                  <span className="font-mono text-[11px] tabular-nums text-[#8A94A3]">
                    {Math.round(activeComp.knee)} dB
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={40}
                  step={1}
                  value={Math.round(activeComp.knee)}
                  aria-label="Curva knee del compressore in dB"
                  onChange={(e) =>
                    onUpdateCompressor(safeTarget, {
                      knee: parseInt(e.target.value, 10),
                      enabled: true,
                    })
                  }
                  onDoubleClick={() => onUpdateCompressor(safeTarget, { knee: 10 })}
                  className="studio-slider w-full"
                />
              </div>
            </div>
          </div>
  );

  const fxSection = (
    <div
      className={`flex flex-col gap-5 ${
        !docked ? 'border-t border-white/[0.07] pt-5 xl:border-t-0 xl:border-l xl:pt-0 xl:pl-8' : ''
      }`}
    >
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
              className={`rounded border px-3 py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
                masterFx.reverb.enabled
                  ? 'border-[#E85D2A]/80 bg-[#E85D2A]/25 text-[#FFD8C7]'
                  : 'border-white/[0.12] bg-[#343A46] text-[#AEB6C2] hover:text-white'
              }`}
            >
              {masterFx.reverb.enabled ? 'Attivo' : 'Disattivo'}
            </button>
          </div>

          {/* Acoustic Space Selector */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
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
                  className={`rounded border px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
                    isSelected
                      ? 'border-[#E85D2A] bg-[#3D4452] text-white'
                      : 'border-white/[0.1] bg-[#2D323B] text-[#C8D0DC] hover:bg-[#373E4B] hover:text-white'
                  }`}
                >
                  <div className="text-xs font-semibold">{cfg.label}</div>
                  <div className="mt-0.5 line-clamp-1 text-[11px] text-[#9BA3B0]">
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

              <div className="flex items-center gap-0.5 rounded bg-[#1B1F26] p-0.5 border border-black/30">
                <button
                  type="button"
                  onClick={() => onUpdatePitch({ pitchPreserveTempo: true })}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    masterFx.pitchPreserveTempo
                      ? 'bg-[#464E5C] text-white'
                      : 'text-[#AEB6C2] hover:text-white'
                  }`}
                >
                  Preserva Tempo
                </button>
                <button
                  type="button"
                  onClick={() => onUpdatePitch({ pitchPreserveTempo: false })}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    !masterFx.pitchPreserveTempo
                      ? 'bg-[#464E5C] text-white'
                      : 'text-[#AEB6C2] hover:text-white'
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
                      ? 'border-[#E85D2A] bg-[#E85D2A]/25 text-[#FFD8C7]'
                      : 'border-white/[0.1] bg-[#323844] text-[#D8DFE9] hover:text-white'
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
                    ? 'border-[#E85D2A] bg-[#E85D2A]/25 text-[#FFD8C7]'
                    : 'border-white/[0.1] bg-[#323844] text-[#D8DFE9] hover:text-white'
                }`}
              >
                432 Hz (-32 ct)
              </button>

              {(masterFx.pitchSemitones !== 0 || masterFx.pitchCents !== 0) && (
                <button
                  type="button"
                  onClick={() => onUpdatePitch({ pitchSemitones: 0, pitchCents: 0 })}
                  className="rounded border border-white/[0.1] bg-[#323844] px-2.5 py-0.5 text-[11px] text-[#D8DFE9] hover:text-white whitespace-nowrap shrink-0"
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
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="font-medium text-[#CBD5E1]">
                    Mandata Riverbero · {selectedStem.label}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {!selectedStem.fxEnabled && (
                      <button
                        type="button"
                        onClick={() => onToggleStemFx(selectedStem.id)}
                        className="rounded border border-[#A78BFA]/40 bg-[#A78BFA]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#DDD6FE] hover:bg-[#A78BFA]/20"
                      >
                        FX OFF
                      </button>
                    )}
                    <span className="font-mono text-[11px] tabular-nums text-[#8A94A3]">
                      {Math.round(selectedStem.reverbSend * 100)}%
                    </span>
                  </div>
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
                  className={`studio-slider w-full ${
                    selectedStem.fxEnabled ? '' : 'opacity-45'
                  }`}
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
                        <span
                          className={
                            s.fxEnabled ? 'text-[#CBD5E1]' : 'text-[#64748B] line-through'
                          }
                        >
                          {s.label}
                        </span>
                        <span className="font-mono tabular-nums text-[#8A94A3]">
                          {s.fxEnabled ? `${Math.round(s.reverbSend * 100)}%` : 'OFF'}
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
                        className={`studio-slider w-full ${
                          s.fxEnabled ? '' : 'opacity-45'
                        }`}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}
    </div>
  );

  const eqSection = (
    <ParametricEqEditor
      target={safeTarget}
      targetLabel={targetLabel}
      accentColor={activeColor}
      eq={activeEq}
      engine={engine}
      isPlaying={isPlaying}
      compact={false}
      onUpdateBand={(bandId, patch) => onUpdateBand(safeTarget, bandId, patch)}
      onToggleGlobalEq={(enabled) => onToggleGlobalEq(safeTarget, enabled)}
      onApplyEqPreset={(bands) => onApplyEqPreset(safeTarget, bands)}
      onResetEq={onResetCurrentEq}
    />
  );

  if (docked) {
    return (
      <div id="effetti" className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-2.5">
          <div className="flex items-center gap-2 text-xs">
            <span
              className="h-3 w-1 rounded-full shrink-0"
              style={{ backgroundColor: activeColor }}
              aria-hidden="true"
            />
            <span className="font-semibold text-[#F1F5F9]">Canale: {targetLabel}</span>
          </div>
          {channelSwitcher}
        </div>

        {showEqSection && eqSection}
        {showCompSection && compressorSection}
        {showFxSection && fxSection}
      </div>
    );
  }

  return (
    <section
      id="effetti"
      className="rounded-lg border border-[#181B21] bg-[#2D323B] p-5 sm:p-6"
    >
      {/* Header & Target Channel Switcher */}
      <div className="flex flex-col gap-4 border-b border-white/[0.07] pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-[#F3F5F7]">
            Processore Effetti · EQ Parametrico, Compressore, Pitch &amp; Riverbero
          </h2>
          <p className="mt-0.5 text-xs text-[#8A94A3]">
            EQ 6 bande e compressore dinamico per canale, spostamento tonalità e riverbero Convolver stereo
          </p>
        </div>

        {channelSwitcher}
      </div>

      {/* Main Rack: Left = 6-Band Parametric EQ + Dynamics Compressor | Right = Reverb, Pitch & Pan */}
      <div className="mt-5 grid grid-cols-1 gap-6 xl:grid-cols-[1.45fr_1fr] xl:gap-8">
        <div className="flex flex-col gap-6">
          {eqSection}
          {compressorSection}
        </div>

        {fxSection}
      </div>
    </section>
  );
};
