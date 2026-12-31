import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Headphones, Power, RotateCcw } from 'lucide-react';
import {
  BAND_COLORS,
  EQ_FILTER_TYPES,
  EQ_PRESETS,
  type EQBand,
  type EQFilterType,
  type ParametricEQ,
  type StemId,
} from '../types/audio';
import type { StemAudioEngine } from '../audio/audioEngine';

interface ParametricEqEditorProps {
  target: 'master' | StemId;
  targetLabel: string;
  accentColor: string;
  eq: ParametricEQ;
  engine: StemAudioEngine;
  isPlaying: boolean;
  onUpdateBand: (bandId: number, patch: Partial<EQBand>) => void;
  onToggleGlobalEq: (enabled: boolean) => void;
  onApplyEqPreset: (bands: EQBand[]) => void;
  onResetEq: () => void;
  compact?: boolean;
}

const MIN_FREQ = 20;
const MAX_FREQ = 20000;
const LOG_MIN = Math.log10(MIN_FREQ);
const LOG_MAX = Math.log10(MAX_FREQ);
const DB_RANGE = 18; // -18 to +18 dB
const GRAPH_SAMPLES = 180;

const GRAPH_FREQS = (() => {
  const arr = new Float32Array(new ArrayBuffer(GRAPH_SAMPLES * 4));
  for (let i = 0; i < GRAPH_SAMPLES; i++) {
    arr[i] = Math.pow(10, LOG_MIN + (i / (GRAPH_SAMPLES - 1)) * (LOG_MAX - LOG_MIN));
  }
  return arr;
})();

const GRID_FREQS = [30, 60, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const GRID_DBS = [12, 6, 0, -6, -12];

function freqToNorm(freq: number): number {
  const clamped = Math.max(MIN_FREQ, Math.min(MAX_FREQ, freq));
  return (Math.log10(clamped) - LOG_MIN) / (LOG_MAX - LOG_MIN);
}

function normToFreq(norm: number): number {
  const clamped = Math.max(0, Math.min(1, norm));
  const f = Math.pow(10, LOG_MIN + clamped * (LOG_MAX - LOG_MIN));
  return f >= 1000 ? Math.round(f / 10) * 10 : Math.round(f);
}

function dbToY(db: number, height: number): number {
  const clamped = Math.max(-DB_RANGE, Math.min(DB_RANGE, db));
  const pad = 14;
  const usable = height - pad * 2;
  return pad + ((DB_RANGE - clamped) / (DB_RANGE * 2)) * usable;
}

function yToDb(y: number, height: number): number {
  const pad = 14;
  const usable = height - pad * 2;
  const norm = Math.max(0, Math.min(1, (y - pad) / usable));
  const raw = DB_RANGE - norm * DB_RANGE * 2;
  return Math.round(raw * 2) / 2;
}

function formatFreq(hz: number): string {
  if (hz >= 1000) {
    const khz = hz / 1000;
    return `${khz >= 10 ? khz.toFixed(1) : khz.toFixed(2)} kHz`;
  }
  return `${Math.round(hz)} Hz`;
}

function bandUsesGain(type: EQFilterType): boolean {
  return type === 'peaking' || type === 'lowshelf' || type === 'highshelf';
}

export const ParametricEqEditor: React.FC<ParametricEqEditorProps> = ({
  target,
  targetLabel,
  accentColor,
  eq,
  engine,
  isPlaying,
  onUpdateBand,
  onToggleGlobalEq,
  onApplyEqPreset,
  onResetEq,
  compact = false,
}) => {
  const [selectedBandId, setSelectedBandId] = useState<number>(4);
  const [draggingBandId, setDraggingBandId] = useState<number | null>(null);
  const [soloBandId, setSoloBandId] = useState<number | null>(null);
  const altSoloRef = useRef<boolean>(false);
  const graphWrapRef = useRef<HTMLDivElement | null>(null);
  const spectrumCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const graphHeight = compact ? 196 : 224;
  const [graphSize, setGraphSize] = useState({ width: 460, height: graphHeight });

  const selectedBand =
    eq.bands.find((b) => b.id === selectedBandId) ?? eq.bands[0];
  const selectedIndex = Math.max(
    0,
    eq.bands.findIndex((b) => b.id === selectedBand.id)
  );
  const selectedColor = BAND_COLORS[selectedIndex % BAND_COLORS.length];

  const soloBand =
    soloBandId !== null
      ? eq.bands.find((b) => b.id === soloBandId) ?? null
      : null;

  // Reset band solo when switching target channel so audio never stays stuck in audition mode
  useEffect(() => {
    setSoloBandId(null);
    altSoloRef.current = false;
  }, [target]);

  // Live-sync EQ Frequency Band Solo to Web Audio engine
  useEffect(() => {
    if (soloBand) {
      engine.setEqBandSolo({ target, band: soloBand });
    } else {
      engine.setEqBandSolo(null);
    }
  }, [engine, target, soloBand]);

  // Ensure solo audition is cleanly turned off on unmount
  useEffect(() => {
    return () => {
      engine.setEqBandSolo(null);
    };
  }, [engine]);

  // Observe graph dimensions for crisp responsive rendering
  useEffect(() => {
    const el = graphWrapRef.current;
    if (!el) return;
    const update = () => {
      setGraphSize({
        width: Math.max(280, Math.floor(el.clientWidth)),
        height: graphHeight,
      });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [graphHeight]);

  // Compute mathematically exact combined + per-band frequency responses from Web Audio BiquadFilterNode
  const curves = useMemo(() => {
    return engine.computeParametricCurves(eq, GRAPH_FREQS);
  }, [engine, eq]);

  // Compute exact 24 dB/oct audition passband curve when Frequency Solo is active
  const soloCurveDb = useMemo(() => {
    if (!soloBand) return null;
    return engine.computeSoloCurve(soloBand, GRAPH_FREQS);
  }, [engine, soloBand]);

  // Build SVG paths for total response, active band response, and optional solo audition passband
  const svgPaths = useMemo(() => {
    const { width, height } = graphSize;
    const midY = dbToY(0, height);

    const buildPath = (dbArr: Float32Array, baseY = midY) => {
      const pts: string[] = [];
      for (let i = 0; i < GRAPH_SAMPLES; i++) {
        const x = (i / (GRAPH_SAMPLES - 1)) * width;
        const y = dbToY(dbArr[i], height);
        pts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
      }
      const line = pts.join(' ');
      const area = `${line} L${width},${baseY.toFixed(1)} L0,${baseY.toFixed(1)} Z`;
      return { line, area };
    };

    const total = buildPath(curves.totalDb);
    const activeBandCurve = curves.bandCurvesDb[selectedIndex]
      ? buildPath(curves.bandCurvesDb[selectedIndex])
      : null;
    const soloCurve = soloCurveDb ? buildPath(soloCurveDb, height) : null;

    return { total, activeBandCurve, soloCurve };
  }, [curves, soloCurveDb, graphSize, selectedIndex]);

  // Live FFT spectrum analyzer behind the EQ curve (logarithmic 20 Hz - 20 kHz)
  useEffect(() => {
    let rafId = 0;
    const canvas = spectrumCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const draw = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const { width: w, height: h } = graphSize;
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      if (isPlaying) {
        const freqData = engine.getChannelSpectrum(target);
        const nyquist = engine.getSampleRate() / 2;
        const binCount = freqData.length;

        ctx.beginPath();
        ctx.moveTo(0, h);
        const steps = 96;
        for (let i = 0; i <= steps; i++) {
          const normX = i / steps;
          const hz = Math.pow(10, LOG_MIN + normX * (LOG_MAX - LOG_MIN));
          const exactBin = (hz / nyquist) * binCount;
          const b0 = Math.max(0, Math.min(binCount - 1, Math.floor(exactBin)));
          const b1 = Math.min(binCount - 1, b0 + 1);
          const frac = exactBin - b0;
          const val = (freqData[b0] * (1 - frac) + freqData[b1] * frac) / 255;
          const x = normX * w;
          const y = h - Math.max(1, Math.pow(val, 1.15) * (h - 14));
          ctx.lineTo(x, y);
        }
        ctx.lineTo(w, h);
        ctx.closePath();

        const grad = ctx.createLinearGradient(0, 0, 0, h);
        grad.addColorStop(0, `${accentColor}40`);
        grad.addColorStop(1, `${accentColor}06`);
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.strokeStyle = `${accentColor}66`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.restore();

      if (isPlaying) {
        rafId = requestAnimationFrame(draw);
      }
    };

    draw();
    return () => cancelAnimationFrame(rafId);
  }, [engine, isPlaying, target, accentColor, graphSize]);

  // Pointer drag handler for directly sculpting EQ nodes on the graph
  const updateBandFromPointer = (band: EQBand, clientX: number, clientY: number) => {
    const el = graphWrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const normX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const localY = Math.max(0, Math.min(rect.height, clientY - rect.top));
    const nextFreq = normToFreq(normX);

    if (bandUsesGain(band.type)) {
      const nextGain = yToDb(localY, rect.height);
      onUpdateBand(band.id, {
        enabled: true,
        frequency: nextFreq,
        gain: nextGain,
      });
    } else {
      // For HPF / LPF / BPF / Notch, vertical drag maps cleanly to Q / Resonance (0.3 .. 8)
      const normY = 1 - Math.max(0, Math.min(1, localY / rect.height));
      const nextQ = Math.round((0.3 * Math.pow(26, normY)) * 100) / 100;
      onUpdateBand(band.id, {
        enabled: true,
        frequency: nextFreq,
        q: Math.max(0.25, Math.min(10, nextQ)),
      });
    }
  };

  const handleNodePointerDown = (
    e: React.PointerEvent<SVGGElement>,
    band: EQBand
  ) => {
    e.stopPropagation();
    setSelectedBandId(band.id);
    setDraggingBandId(band.id);
    if (e.altKey) {
      altSoloRef.current = true;
      setSoloBandId(band.id);
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    updateBandFromPointer(band, e.clientX, e.clientY);
  };

  const handleNodePointerMove = (
    e: React.PointerEvent<SVGGElement>,
    band: EQBand
  ) => {
    if (draggingBandId !== band.id) return;
    updateBandFromPointer(band, e.clientX, e.clientY);
  };

  const handleNodePointerUp = (
    e: React.PointerEvent<SVGGElement>,
    band: EQBand
  ) => {
    if (draggingBandId === band.id) {
      setDraggingBandId(null);
      if (altSoloRef.current) {
        altSoloRef.current = false;
        setSoloBandId(null);
      }
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleWheelOnGraph = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!selectedBand) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    const nextQ = Math.max(0.2, Math.min(12, Math.round(selectedBand.q * factor * 100) / 100));
    onUpdateBand(selectedBand.id, { q: nextQ });
  };

  const usesGain = bandUsesGain(selectedBand.type);
  const draggingBand =
    draggingBandId !== null
      ? eq.bands.find((b) => b.id === draggingBandId) ?? null
      : null;

  return (
    <div className="flex flex-col gap-4">
      {/* Top Controls Row: Title + Presets + Global Bypass + Reset */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            role="switch"
            aria-checked={eq.enabled}
            onClick={() => onToggleGlobalEq(!eq.enabled)}
            title={eq.enabled ? 'Disattiva EQ' : 'Attiva EQ'}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              eq.enabled
                ? 'border-[#E85D2A]/70 bg-[#E85D2A]/15 text-[#F6A586]'
                : 'border-white/[0.1] bg-[#181C22] text-[#8A94A3] hover:text-white'
            }`}
          >
            <Power className="h-3.5 w-3.5" />
            {eq.enabled ? 'EQ Attivo' : 'Bypass'}
          </button>

          <button
            type="button"
            onClick={() =>
              setSoloBandId((prev) =>
                prev === selectedBand.id ? null : selectedBand.id
              )
            }
            aria-pressed={soloBandId !== null}
            title={`Ascolta solo le frequenze della Banda ${selectedBand.id} (24 dB/ottava)`}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              soloBandId !== null
                ? 'border-[#FBBF24] bg-[#FBBF24]/25 text-[#FEF08A]'
                : 'border-[#FBBF24]/35 bg-[#1B1914] text-[#FDE68A] hover:border-[#FBBF24]/70 hover:bg-[#FBBF24]/15'
            }`}
          >
            <Headphones className="h-3.5 w-3.5 text-[#FBBF24]" />
            {soloBandId !== null ? `Solo B${soloBandId} Attivo` : `Solo Freq B${selectedBand.id}`}
          </button>

          <span className="text-sm font-medium text-[#E2E8F0]">
            Parametrico 6 bande · {targetLabel}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Preset curve EQ"
            defaultValue=""
            onChange={(e) => {
              const preset = EQ_PRESETS.find((p) => p.id === e.target.value);
              if (preset) {
                onApplyEqPreset(preset.bands.map((b) => ({ ...b })));
              }
              e.target.value = '';
            }}
            className="h-8 rounded-md border border-white/[0.1] bg-[#0D0F12] px-2.5 text-xs text-[#E2E8F0] focus:border-[#E85D2A] focus:outline-none"
          >
            <option value="" disabled>
              Preset curva EQ...
            </option>
            {EQ_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onResetEq}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/[0.09] bg-[#181C22] px-2.5 text-xs text-[#94A3B8] transition-colors hover:border-white/20 hover:text-white whitespace-nowrap shrink-0"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Azzera
          </button>
        </div>
      </div>

      {/* Interactive Parametric EQ Graph + Live Spectrum Backdrop */}
      <div
        ref={graphWrapRef}
        onWheel={handleWheelOnGraph}
        className={`relative overflow-hidden rounded-lg border border-white/[0.09] bg-[#0B0D10] select-none transition-opacity ${
          eq.enabled ? 'opacity-100' : 'opacity-50'
        }`}
        style={{ height: graphSize.height }}
      >
        {/* Live FFT Spectrum Canvas */}
        <canvas
          ref={spectrumCanvasRef}
          className="pointer-events-none absolute inset-0 h-full w-full"
        />

        {/* Interactive SVG Curves & Draggable Nodes */}
        <svg
          viewBox={`0 0 ${graphSize.width} ${graphSize.height}`}
          className="relative z-10 block h-full w-full"
          role="img"
          aria-label="Grafico interattivo dell'equalizzatore parametrico a 6 bande"
        >
          {/* Vertical Frequency Grid */}
          {GRID_FREQS.map((hz) => {
            const x = freqToNorm(hz) * graphSize.width;
            return (
              <g key={hz}>
                <line
                  x1={x}
                  y1={0}
                  x2={x}
                  y2={graphSize.height}
                  stroke="rgba(255,255,255,0.055)"
                  strokeWidth="1"
                />
                <text
                  x={x + 3}
                  y={graphSize.height - 5}
                  fill="rgba(148,163,184,0.55)"
                  fontSize="9.5"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {hz >= 1000 ? `${hz / 1000}k` : hz}
                </text>
              </g>
            );
          })}

          {/* Horizontal dB Grid */}
          {GRID_DBS.map((db) => {
            const y = dbToY(db, graphSize.height);
            const isZero = db === 0;
            return (
              <g key={db}>
                <line
                  x1={0}
                  y1={y}
                  x2={graphSize.width}
                  y2={y}
                  stroke={isZero ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.05)'}
                  strokeDasharray={isZero ? '4 4' : undefined}
                  strokeWidth="1"
                />
                <text
                  x={6}
                  y={y - 3}
                  fill="rgba(148,163,184,0.48)"
                  fontSize="9.5"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {db > 0 ? `+${db}` : db} dB
                </text>
              </g>
            );
          })}

          {/* Active Frequency Solo Audition Passband Spotlight */}
          {svgPaths.soloCurve && (
            <>
              <path
                d={svgPaths.soloCurve.area}
                fill="#FBBF24"
                fillOpacity="0.16"
              />
              <path
                d={svgPaths.soloCurve.line}
                fill="none"
                stroke="#FBBF24"
                strokeWidth="1.9"
                strokeDasharray="5 3"
              />
            </>
          )}

          {/* Selected Band Individual Shaded Response */}
          {svgPaths.activeBandCurve && selectedBand.enabled && eq.enabled && (
            <>
              <path
                d={svgPaths.activeBandCurve.area}
                fill={selectedColor}
                fillOpacity="0.16"
              />
              <path
                d={svgPaths.activeBandCurve.line}
                fill="none"
                stroke={selectedColor}
                strokeOpacity="0.55"
                strokeWidth="1.3"
                strokeDasharray="3 2"
              />
            </>
          )}

          {/* Combined Total Response Area & Line */}
          <path d={svgPaths.total.area} fill={accentColor} fillOpacity="0.12" />
          <path
            d={svgPaths.total.line}
            fill="none"
            stroke={soloBand ? '#64748B' : eq.enabled ? '#F8FAFC' : '#64748B'}
            strokeWidth={soloBand ? '1.5' : '2.2'}
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* Draggable Band Control Nodes (1..6) */}
          {eq.bands.map((band, idx) => {
            const color = BAND_COLORS[idx % BAND_COLORS.length];
            const cx = freqToNorm(band.frequency) * graphSize.width;
            // Position node vertically at gain (for gain filters) or resonant peak/0dB for cut filters
            const nodeDb = bandUsesGain(band.type)
              ? band.gain
              : band.enabled
                ? Math.min(12, Math.max(-10, Math.log2(Math.max(0.25, band.q)) * 3.5))
                : 0;
            const cy = dbToY(nodeDb, graphSize.height);
            const isSelected = band.id === selectedBand.id;
            const isDragging = band.id === draggingBandId;

            return (
              <g
                key={band.id}
                transform={`translate(${cx}, ${cy})`}
                onPointerDown={(e) => handleNodePointerDown(e, band)}
                onPointerMove={(e) => handleNodePointerMove(e, band)}
                onPointerUp={(e) => handleNodePointerUp(e, band)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (bandUsesGain(band.type)) {
                    onUpdateBand(band.id, { gain: 0 });
                  } else {
                    onUpdateBand(band.id, { enabled: !band.enabled });
                  }
                }}
                className="cursor-grab active:cursor-grabbing"
              >
                {/* Invisible generous hit target */}
                <circle r={17} fill="transparent" />

                {/* Outer selection halo */}
                {(isSelected || isDragging) && (
                  <circle
                    r={isDragging ? 15 : 13}
                    fill={color}
                    fillOpacity="0.22"
                    stroke={color}
                    strokeWidth="1.2"
                  />
                )}

                {/* Node body */}
                <circle
                  r={9.5}
                  fill={band.enabled ? color : '#1E242D'}
                  stroke={isSelected ? '#FFFFFF' : band.enabled ? '#0B0D10' : color}
                  strokeWidth={isSelected ? 2 : 1.4}
                />

                {/* Band index number */}
                <text
                  textAnchor="middle"
                  dy="3.5"
                  fontSize="10"
                  fontWeight="700"
                  fontFamily="JetBrains Mono, monospace"
                  fill={band.enabled ? '#0B0D10' : '#94A3B8'}
                  className="pointer-events-none"
                >
                  {band.id}
                </text>
              </g>
            );
          })}
        </svg>

        {/* Active Frequency Solo Banner (click to disable immediately) */}
        {soloBand && (
          <button
            type="button"
            onClick={() => setSoloBandId(null)}
            title="Clicca per disattivare il Solo Frequenza"
            className="absolute top-2 left-2.5 z-20 inline-flex items-center gap-1.5 rounded border border-[#FBBF24]/60 bg-[#0B0D10]/90 px-2.5 py-1 font-mono text-[11px] font-semibold text-[#FDE68A] transition-colors hover:bg-[#1C1917]"
          >
            <Headphones className="h-3.5 w-3.5 text-[#FBBF24]" />
            <span>
              SOLO B{soloBand.id} · {formatFreq(soloBand.frequency)} · Esci
            </span>
          </button>
        )}

        {/* Live Dragging Readout / Hint */}
        <div className="pointer-events-none absolute top-2 right-2.5 z-20 rounded bg-[#0B0D10]/85 px-2 py-1 font-mono text-[11px] tabular-nums text-[#CBD5E1]">
          {draggingBand ? (
            <span>
              B{draggingBand.id} · {formatFreq(draggingBand.frequency)}
              {bandUsesGain(draggingBand.type)
                ? ` · ${draggingBand.gain >= 0 ? '+' : ''}${draggingBand.gain.toFixed(1)} dB`
                : ''}{' '}
              · Q {draggingBand.q.toFixed(2)}
            </span>
          ) : (
            <span className="text-[#7E8898]">
              Trascina nodi · Alt+trascina: Solo freq · Rotella: Q
            </span>
          )}
        </div>
      </div>

      {/* 6-Band Strip Selector */}
      <div
        className={`grid grid-cols-2 gap-2 sm:grid-cols-3 ${
          compact ? '' : 'lg:grid-cols-6'
        }`}
      >
        {eq.bands.map((band, idx) => {
          const color = BAND_COLORS[idx % BAND_COLORS.length];
          const isSelected = band.id === selectedBand.id;
          const isSoloed = band.id === soloBandId;
          const filterMeta = EQ_FILTER_TYPES.find((f) => f.type === band.type);

          return (
            <div
              key={band.id}
              onClick={() => setSelectedBandId(band.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSelectedBandId(band.id);
                }
              }}
              className={`flex cursor-pointer flex-col gap-1 rounded-lg border px-2.5 py-2 transition-colors focus-visible:outline-2 focus-visible:outline-[#E85D2A] ${
                isSoloed
                  ? 'border-[#FBBF24]/70 bg-[#1F1C14]'
                  : isSelected
                    ? 'border-white/30 bg-[#1B2028]'
                    : 'border-white/[0.07] bg-[#101318] hover:border-white/[0.16]'
              } ${!band.enabled && !isSoloed ? 'opacity-55' : ''}`}
            >
              <div className="flex items-center justify-between gap-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="h-2.5 w-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: band.enabled ? color : '#475569' }}
                    aria-hidden="true"
                  />
                  <span className="font-mono text-[11px] font-semibold text-[#F1F5F9]">
                    B{band.id}
                  </span>
                  <span className="truncate text-[10px] text-[#8A94A3]">
                    {filterMeta?.shortLabel}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateBand(band.id, { enabled: !band.enabled });
                  }}
                  aria-label={`${band.enabled ? 'Disattiva' : 'Attiva'} Banda ${band.id}`}
                  title={`${band.enabled ? 'Disattiva' : 'Attiva'} Banda ${band.id}`}
                  className={`rounded p-0.5 transition-colors shrink-0 ${
                    band.enabled
                      ? 'text-[#E2E8F0] hover:text-white'
                      : 'text-[#64748B] hover:text-[#CBD5E1]'
                  }`}
                >
                  <Power className="h-3 w-3" />
                </button>
              </div>

              <div className="flex items-baseline justify-between font-mono text-[11px] tabular-nums">
                <span className="text-[#CBD5E1]">{formatFreq(band.frequency)}</span>
                <span className="text-[#8A94A3]">
                  {bandUsesGain(band.type)
                    ? `${band.gain >= 0 ? '+' : ''}${band.gain.toFixed(1)} dB`
                    : `Q ${band.q.toFixed(1)}`}
                </span>
              </div>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedBandId(band.id);
                  setSoloBandId((prev) => (prev === band.id ? null : band.id));
                }}
                aria-pressed={isSoloed}
                title={`Ascolta solo le frequenze di Banda ${band.id}`}
                aria-label={`Solo frequenza Banda ${band.id}`}
                className={`mt-0.5 inline-flex w-full items-center justify-center gap-1 rounded border py-1 text-[10px] font-medium transition-colors ${
                  isSoloed
                    ? 'border-[#FBBF24] bg-[#FBBF24]/25 text-[#FEF08A]'
                    : 'border-white/[0.1] bg-[#171B22] text-[#CBD5E1] hover:border-[#FBBF24]/50 hover:text-[#FDE68A]'
                }`}
              >
                <Headphones className="h-3 w-3 text-[#FBBF24]" />
                <span>{isSoloed ? 'In Solo' : 'Solo'}</span>
              </button>
            </div>
          );
        })}
      </div>

      {/* Selected Band Precision Controls */}
      <div className="rounded-lg border border-white/[0.07] bg-[#101318] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-white/[0.06]">
          <div className="flex items-center gap-2">
            <span
              className="h-3 w-1.5 rounded-full"
              style={{ backgroundColor: selectedColor }}
              aria-hidden="true"
            />
            <span className="text-xs font-semibold text-[#F8FAFC]">
              Banda {selectedBand.id}
            </span>
            <button
              type="button"
              onClick={() =>
                onUpdateBand(selectedBand.id, { enabled: !selectedBand.enabled })
              }
              className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                selectedBand.enabled
                  ? 'border-white/20 bg-white/[0.06] text-white'
                  : 'border-white/[0.08] text-[#8A94A3] hover:text-white'
              }`}
            >
              {selectedBand.enabled ? 'Attiva' : 'Spenta'}
            </button>
            <button
              type="button"
              onClick={() =>
                setSoloBandId((prev) =>
                  prev === selectedBand.id ? null : selectedBand.id
                )
              }
              aria-pressed={soloBandId === selectedBand.id}
              title="Ascolta solo questa fascia di frequenze (24 dB/ottava)"
              className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                soloBandId === selectedBand.id
                  ? 'border-[#FBBF24] bg-[#FBBF24]/25 text-[#FEF08A]'
                  : 'border-[#FBBF24]/35 bg-[#1B1914] text-[#FDE68A] hover:border-[#FBBF24]/70 hover:bg-[#FBBF24]/15'
              }`}
            >
              <Headphones className="h-3.5 w-3.5 text-[#FBBF24]" />
              Solo Freq
            </button>
          </div>

          {/* Filter Type Selector (all 7 Web Audio BiquadFilter types) */}
          <div className="flex flex-wrap items-center gap-1">
            {EQ_FILTER_TYPES.map((ft) => {
              const active = selectedBand.type === ft.type;
              return (
                <button
                  key={ft.type}
                  type="button"
                  onClick={() =>
                    onUpdateBand(selectedBand.id, { type: ft.type, enabled: true })
                  }
                  title={ft.label}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#E85D2A] text-white'
                      : 'bg-[#171B22] text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {ft.shortLabel}
                </button>
              );
            })}
          </div>
        </div>

        {/* Precision Sliders: Frequency (Log) · Gain (dB) · Q Factor (Log) */}
        <div className="mt-3.5 grid grid-cols-1 gap-4 sm:grid-cols-3">
          {/* Frequency */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between text-xs">
              <span className="font-medium text-[#CBD5E1]">Frequenza</span>
              <span className="font-mono text-[11px] tabular-nums text-[#F1F5F9]">
                {formatFreq(selectedBand.frequency)}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.002}
              value={freqToNorm(selectedBand.frequency)}
              aria-label={`Frequenza Banda ${selectedBand.id}`}
              onChange={(e) =>
                onUpdateBand(selectedBand.id, {
                  frequency: normToFreq(parseFloat(e.target.value)),
                  enabled: true,
                })
              }
              className="studio-slider w-full"
            />
          </div>

          {/* Gain */}
          <div
            className={`flex flex-col gap-1.5 transition-opacity ${
              usesGain ? 'opacity-100' : 'opacity-40'
            }`}
          >
            <div className="flex items-baseline justify-between text-xs">
              <span className="font-medium text-[#CBD5E1]">Guadagno (Gain)</span>
              <span className="font-mono text-[11px] tabular-nums text-[#F1F5F9]">
                {usesGain
                  ? `${selectedBand.gain >= 0 ? '+' : ''}${selectedBand.gain.toFixed(1)} dB`
                  : 'N/D'}
              </span>
            </div>
            <input
              type="range"
              min={-18}
              max={18}
              step={0.5}
              disabled={!usesGain}
              value={selectedBand.gain}
              aria-label={`Guadagno Banda ${selectedBand.id}`}
              onChange={(e) =>
                onUpdateBand(selectedBand.id, {
                  gain: parseFloat(e.target.value),
                  enabled: true,
                })
              }
              onDoubleClick={() => onUpdateBand(selectedBand.id, { gain: 0 })}
              className="studio-slider w-full"
            />
          </div>

          {/* Q / Resonance */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between text-xs">
              <span className="font-medium text-[#CBD5E1]">Fattore Q / Risonanza</span>
              <span className="font-mono text-[11px] tabular-nums text-[#F1F5F9]">
                {selectedBand.q.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min={Math.log10(0.2)}
              max={Math.log10(12)}
              step={0.01}
              value={Math.log10(Math.max(0.2, Math.min(12, selectedBand.q)))}
              aria-label={`Fattore Q Banda ${selectedBand.id}`}
              onChange={(e) => {
                const nextQ = Math.round(Math.pow(10, parseFloat(e.target.value)) * 100) / 100;
                onUpdateBand(selectedBand.id, { q: nextQ, enabled: true });
              }}
              onDoubleClick={() => onUpdateBand(selectedBand.id, { q: 1.0 })}
              className="studio-slider w-full"
            />
          </div>
        </div>
      </div>
    </div>
  );
};
