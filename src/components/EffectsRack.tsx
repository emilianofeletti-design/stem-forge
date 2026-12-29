import React, { useEffect, useMemo, useRef } from 'react';
import { RotateCcw } from 'lucide-react';
import {
  STEM_ORDER,
  type MasterEffectsState,
  type ReverbPresetId,
  type StemControlState,
  type StemEQ,
  type StemId,
} from '../types/audio';
import { REVERB_PRESETS } from '../audio/reverbIR';
import type { StemAudioEngine } from '../audio/audioEngine';

interface EffectsRackProps {
  selectedTarget: 'master' | StemId;
  onSelectTarget: (target: 'master' | StemId) => void;
  stemControls: Record<StemId, StemControlState>;
  masterFx: MasterEffectsState;
  engine: StemAudioEngine;
  isPlaying: boolean;
  onUpdateStemEq: (id: StemId, eq: Partial<StemEQ>) => void;
  onUpdateStemPan: (id: StemId, pan: number) => void;
  onUpdateStemReverbSend: (id: StemId, send: number) => void;
  onUpdateMasterEq: (eq: Partial<StemEQ>) => void;
  onUpdateReverb: (patch: Partial<MasterEffectsState['reverb']>) => void;
  onResetCurrentEq: () => void;
}

const LOG_FREQS = (() => {
  const count = 96;
  const arr = new Float32Array(new ArrayBuffer(count * 4));
  const minLog = Math.log10(25);
  const maxLog = Math.log10(18000);
  for (let i = 0; i < count; i++) {
    arr[i] = Math.pow(10, minLog + (i / (count - 1)) * (maxLog - minLog));
  }
  return arr;
})();

const TARGET_TABS: Array<{ id: 'master' | StemId; label: string }> = [
  { id: 'master', label: 'Master' },
  { id: 'vocals', label: 'Voce' },
  { id: 'drums', label: 'Batteria' },
  { id: 'bass', label: 'Basso' },
  { id: 'other', label: 'Strumenti' },
];

const REVERB_LIST: ReverbPresetId[] = ['studio', 'hall', 'plate', 'ambient'];

export const EffectsRack: React.FC<EffectsRackProps> = ({
  selectedTarget,
  onSelectTarget,
  stemControls,
  masterFx,
  engine,
  isPlaying,
  onUpdateStemEq,
  onUpdateStemPan,
  onUpdateStemReverbSend,
  onUpdateMasterEq,
  onUpdateReverb,
  onResetCurrentEq,
}) => {
  const spectrumRef = useRef<HTMLCanvasElement | null>(null);

  const activeEq: StemEQ =
    selectedTarget === 'master' ? masterFx.eq : stemControls[selectedTarget].eq;

  const activeColor =
    selectedTarget === 'master' ? '#E85D2A' : stemControls[selectedTarget].color;

  // Compute real or analytical EQ frequency response curve
  const eqPath = useMemo(() => {
    const w = 420;
    const h = 112;
    const midY = h / 2;

    // Fallback smooth analytical curve when AudioContext is not yet resumed
    const curveDb = engine.computeEqResponseDb(selectedTarget, LOG_FREQS);
    const hasEngineData = curveDb.some((v) => Math.abs(v) > 0.001);

    const points: string[] = [];
    for (let i = 0; i < LOG_FREQS.length; i++) {
      const x = (i / (LOG_FREQS.length - 1)) * w;
      let db = curveDb[i];
      if (!hasEngineData) {
        const f = LOG_FREQS[i];
        const lowW = 1 / (1 + Math.pow(f / 145, 2));
        const midW = Math.exp(-Math.pow(Math.log2(f / 1200) / 1.15, 2));
        const highW = 1 / (1 + Math.pow(6200 / f, 2));
        db = activeEq.low * lowW + activeEq.mid * midW + activeEq.high * highW;
      }
      const clampedDb = Math.max(-14, Math.min(14, db));
      const y = midY - (clampedDb / 15) * (h / 2 - 10);
      points.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
    }

    const line = points.join(' ');
    const area = `${line} L${w},${midY} L0,${midY} Z`;
    return { line, area };
  }, [activeEq.low, activeEq.mid, activeEq.high, selectedTarget, engine]);

  // Live Master Spectrum Visualizer
  useEffect(() => {
    let rafId = 0;
    const canvas = spectrumRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const draw = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = canvas.clientWidth || 360;
      const ch = canvas.clientHeight || 88;
      if (canvas.width !== cw * dpr || canvas.height !== ch * dpr) {
        canvas.width = cw * dpr;
        canvas.height = ch * dpr;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, cw, ch);

      const data = engine.getMasterSpectrum();
      const bars = 44;
      const gap = 3;
      const barW = Math.max(2, (cw - gap * (bars - 1)) / bars);

      for (let i = 0; i < bars; i++) {
        // Logarithmic frequency bin mapping for musical perception
        const binIdx = Math.min(
          data.length - 1,
          Math.floor(Math.pow(i / bars, 1.65) * (data.length * 0.72))
        );
        const val = data[binIdx] / 255;
        const barH = Math.max(2, val * (ch - 8));
        const x = i * (barW + gap);
        ctx.fillStyle = isPlaying
          ? `rgba(232, 93, 42, ${0.28 + val * 0.72})`
          : 'rgba(148, 163, 184, 0.14)';
        ctx.fillRect(x, ch - barH, barW, barH);
      }
      ctx.restore();

      if (isPlaying) {
        rafId = requestAnimationFrame(draw);
      }
    };

    draw();
    return () => cancelAnimationFrame(rafId);
  }, [engine, isPlaying]);

  const handleEqChange = (band: keyof StemEQ, val: number) => {
    if (selectedTarget === 'master') {
      onUpdateMasterEq({ [band]: val });
    } else {
      onUpdateStemEq(selectedTarget, { [band]: val });
    }
  };

  const selectedStem = selectedTarget !== 'master' ? stemControls[selectedTarget] : null;

  return (
    <section
      id="effetti"
      className="rounded-xl border border-white/[0.08] bg-[#14171C] p-5 sm:p-6"
    >
      {/* Header & Target Channel Switcher */}
      <div className="flex flex-col gap-4 border-b border-white/[0.07] pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-[#F3F5F7]">
            Processore Effetti · EQ &amp; Riverbero
          </h2>
          <p className="mt-0.5 text-xs text-[#8A94A3]">
            Regola filtri parametrici per singola traccia o sul bus Master in tempo reale
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Seleziona canale per EQ ed effetti"
          className="flex flex-wrap items-center gap-1 rounded-lg bg-[#0D0F12] p-1"
        >
          {TARGET_TABS.map((tab) => {
            const active = selectedTarget === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => onSelectTarget(tab.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
                  active
                    ? 'bg-[#22262E] text-white'
                    : 'text-[#8A94A3] hover:text-[#E2E8F0]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main 2-Column Rack: Left = 3-Band EQ + Pan/Send | Right = Studio Reverb + Live Spectrum */}
      <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-2 lg:gap-8">
        {/* EQ Section */}
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-[#E2E8F0]">
              Equalizzatore 3 bande ({selectedTarget === 'master' ? 'Master' : stemControls[selectedTarget].label})
            </span>
            <button
              type="button"
              onClick={onResetCurrentEq}
              className="inline-flex items-center gap-1.5 text-xs text-[#8A94A3] transition-colors hover:text-white whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Azzera EQ
            </button>
          </div>

          {/* Interactive SVG Frequency Curve */}
          <div className="relative overflow-hidden rounded-lg border border-white/[0.07] bg-[#0D0F12] px-3 py-2">
            <svg
              viewBox="0 0 420 112"
              className="h-28 w-full"
              role="img"
              aria-label="Curva di risposta in frequenza dell'equalizzatore"
            >
              {/* Grid lines */}
              <line x1="0" y1="56" x2="420" y2="56" stroke="rgba(255,255,255,0.12)" strokeDasharray="3 3" />
              <line x1="0" y1="28" x2="420" y2="28" stroke="rgba(255,255,255,0.05)" />
              <line x1="0" y1="84" x2="420" y2="84" stroke="rgba(255,255,255,0.05)" />
              <line x1="105" y1="0" x2="105" y2="112" stroke="rgba(255,255,255,0.05)" />
              <line x1="230" y1="0" x2="230" y2="112" stroke="rgba(255,255,255,0.05)" />
              <line x1="340" y1="0" x2="340" y2="112" stroke="rgba(255,255,255,0.05)" />

              <path d={eqPath.area} fill={activeColor} fillOpacity="0.14" />
              <path
                d={eqPath.line}
                fill="none"
                stroke={activeColor}
                strokeWidth="2.2"
                strokeLinecap="round"
              />
            </svg>
            <div className="mt-1 flex justify-between font-mono text-[10px] text-[#64748B] tabular-nums">
              <span>30 Hz</span>
              <span>120 Hz</span>
              <span>1.2 kHz</span>
              <span>7.5 kHz</span>
              <span>18 kHz</span>
            </div>
          </div>

          {/* 3-Band EQ Sliders */}
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
            {(
              [
                { key: 'low', label: 'Bassi', freq: '120 Hz' },
                { key: 'mid', label: 'Medi', freq: '1.2 kHz' },
                { key: 'high', label: 'Alti', freq: '7.5 kHz' },
              ] as const
            ).map((band) => {
              const val = activeEq[band.key];
              return (
                <div key={band.key} className="flex flex-col gap-1.5">
                  <div className="flex items-baseline justify-between text-xs">
                    <span className="font-medium text-[#CBD5E1]">{band.label}</span>
                    <span className="font-mono text-[11px] tabular-nums text-[#8A94A3]">
                      {val > 0 ? `+${val.toFixed(1)}` : val.toFixed(1)} dB
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={0.5}
                    value={val}
                    aria-label={`${band.label} ${band.freq}`}
                    onChange={(e) => handleEqChange(band.key, parseFloat(e.target.value))}
                    onDoubleClick={() => handleEqChange(band.key, 0)}
                    className="studio-slider w-full"
                  />
                  <span className="font-mono text-[10px] text-[#64748B]">{band.freq}</span>
                </div>
              );
            })}
          </div>

          {/* Stem-specific Pan & Reverb Send Controls */}
          {selectedStem ? (
            <div className="mt-1 grid grid-cols-1 gap-4 border-t border-white/[0.07] pt-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-medium text-[#CBD5E1]">Panoramica Stereo</span>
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
                  <span className="font-medium text-[#CBD5E1]">Mandata Riverbero</span>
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
            <div className="mt-1 border-t border-white/[0.07] pt-4">
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="font-medium text-[#CBD5E1]">Spettro Master in tempo reale</span>
                <span className="font-mono text-[11px] text-[#64748B]">FFT 512 · 20 Hz–20 kHz</span>
              </div>
              <canvas
                ref={spectrumRef}
                className="block h-[68px] w-full rounded-lg border border-white/[0.06] bg-[#0D0F12] p-1.5"
              />
            </div>
          )}
        </div>

        {/* Reverb Section */}
        <div className="flex flex-col gap-4 border-t border-white/[0.07] pt-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-8">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-sm font-medium text-[#E2E8F0]">
                Riverbero Convolver Stereo
              </span>
              <p className="text-xs text-[#8A94A3]">
                Risposta all’impulso generata nel browser con Web Audio API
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

          {/* Quick per-stem reverb send summary when Master is selected */}
          {selectedTarget === 'master' && (
            <div className="border-t border-white/[0.07] pt-3">
              <div className="mb-2 text-xs text-[#8A94A3]">
                Mandate riverbero per traccia
              </div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
                {STEM_ORDER.map((id) => {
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
