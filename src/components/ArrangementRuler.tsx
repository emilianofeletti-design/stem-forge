import React, { useMemo, useRef } from 'react';
import { formatTimecode } from './TransportBar';

interface ArrangementRulerProps {
  duration: number;
  currentTime: number;
  gridIntervalSec: number;
  loopEnabled: boolean;
  loopRange: [number, number];
  stemCount: number;
  onSeek: (seconds: number) => void;
  onChangeLoopRange: (range: [number, number]) => void;
}

export function pickTimeGridInterval(duration: number): number {
  if (duration <= 20) return 2;
  if (duration <= 45) return 5;
  if (duration <= 120) return 10;
  if (duration <= 240) return 15;
  if (duration <= 480) return 30;
  return 60;
}

export const ArrangementRuler: React.FC<ArrangementRulerProps> = ({
  duration,
  currentTime,
  gridIntervalSec,
  loopEnabled,
  loopRange,
  stemCount,
  onSeek,
  onChangeLoopRange,
}) => {
  const rulerRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const ticks = useMemo(() => {
    if (duration <= 0 || gridIntervalSec <= 0) {
      // Armed empty DAW ruler (measures 1..12)
      return Array.from({ length: 12 }, (_, i) => ({
        time: i,
        pct: (i / 12) * 100,
        label: `${i * 8 + 1}.1.00`,
      }));
    }
    const list: Array<{ time: number; pct: number; label: string }> = [];
    for (let t = 0; t <= duration; t += gridIntervalSec) {
      const pct = (t / duration) * 100;
      if (pct > 97 && t > 0) break;
      const mins = Math.floor(t / 60);
      const secs = Math.floor(t % 60);
      list.push({
        time: t,
        pct,
        label: `${mins}:${secs.toString().padStart(2, '0')}`,
      });
    }
    return list;
  }, [duration, gridIntervalSec]);

  const computeTime = (clientX: number): number => {
    const el = rulerRef.current;
    if (!el || duration <= 0) return 0;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * duration;
  };

  const playPct = duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;
  const loopLeftPct = duration > 0 ? (loopRange[0] / duration) * 100 : 0;
  const loopWidthPct = duration > 0 ? Math.max(0.5, ((loopRange[1] - loopRange[0]) / duration) * 100) : 0;

  return (
    <div className="sticky top-0 z-20 border-b border-[#1A1D22] bg-[#2D323A]">
      <div className="grid grid-cols-1 lg:grid-cols-[264px_1fr]">
        {/* Left TCP Header Cell */}
        <div className="flex items-center justify-between gap-2 border-b border-[#1A1D22] bg-[#363B45] px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#D0D6DF] lg:border-b-0 lg:border-r lg:border-[#1A1D22]">
          <span>Tracce ({stemCount})</span>
          <span className="font-mono normal-case tabular-nums text-[#F1F5F9]">
            {formatTimecode(currentTime)} / {formatTimecode(duration)}
          </span>
        </div>

        {/* Right Interactive Time Ruler */}
        <div
          ref={rulerRef}
          role="slider"
          tabIndex={0}
          aria-label="Righello temporale DAW"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(currentTime)}
          onPointerDown={(e) => {
            if (duration <= 0) return;
            draggingRef.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            onSeek(computeTime(e.clientX));
          }}
          onPointerMove={(e) => {
            if (draggingRef.current && duration > 0) {
              onSeek(computeTime(e.clientX));
            }
          }}
          onPointerUp={(e) => {
            if (draggingRef.current) {
              draggingRef.current = false;
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          }}
          onKeyDown={(e) => {
            if (duration <= 0) return;
            if (e.key === 'ArrowRight') {
              e.preventDefault();
              onSeek(Math.min(duration, currentTime + 2));
            } else if (e.key === 'ArrowLeft') {
              e.preventDefault();
              onSeek(Math.max(0, currentTime - 2));
            }
          }}
          className={`relative h-7 w-full select-none overflow-hidden bg-[#3B404A] ${
            duration > 0 ? 'cursor-ew-resize' : 'cursor-default'
          }`}
        >
          {/* Loop Selection Bracket Bar */}
          {loopEnabled && duration > 0 && (
            <div
              className="pointer-events-none absolute top-0 bottom-0 border-x border-[#E85D2A] bg-white/20"
              style={{
                left: `${loopLeftPct}%`,
                width: `${loopWidthPct}%`,
              }}
            >
              <div className="h-[3px] w-full bg-[#F8FAFC]" />
            </div>
          )}

          {/* Time Ticks */}
          {ticks.map((tick) => (
            <div
              key={tick.time}
              className="pointer-events-none absolute top-0 bottom-0 flex flex-col justify-between border-l border-white/20 pl-1"
              style={{ left: `${tick.pct}%` }}
            >
              <span className="pt-1 font-mono text-[10px] leading-none text-[#E2E7EF]">
                {tick.label}
              </span>
              <span className="h-1.5 w-px bg-white/25" />
            </div>
          ))}

          {/* Playhead Triangle + Line */}
          {duration > 0 && (
            <div
              className="pointer-events-none absolute top-0 bottom-0 z-10 w-[1.5px] bg-[#DC2626]"
              style={{ left: `${playPct}%` }}
            >
              <div className="absolute -left-[4px] top-0 h-0 w-0 border-x-[4.5px] border-t-[6px] border-x-transparent border-t-[#EF4444]" />
            </div>
          )}
        </div>
      </div>

      {/* Optional Loop A-B Precision Sliders */}
      {loopEnabled && duration > 0 && (
        <div className="grid grid-cols-1 gap-3 border-t border-[#1A1D22] bg-[#2D323A] px-3.5 py-2 sm:grid-cols-2">
          <div className="flex items-center gap-2.5 text-xs">
            <span className="w-14 font-medium text-[#E2E7EF]">Loop A</span>
            <input
              type="range"
              min={0}
              max={Math.max(0.5, loopRange[1] - 0.5)}
              step={0.1}
              value={loopRange[0]}
              onChange={(e) =>
                onChangeLoopRange([parseFloat(e.target.value), loopRange[1]])
              }
              className="studio-slider flex-1"
            />
            <span className="w-12 text-right font-mono text-[11px] tabular-nums text-[#CBD5E1]">
              {formatTimecode(loopRange[0])}
            </span>
          </div>

          <div className="flex items-center gap-2.5 text-xs">
            <span className="w-14 font-medium text-[#E2E7EF]">Loop B</span>
            <input
              type="range"
              min={Math.min(duration - 0.2, loopRange[0] + 0.5)}
              max={duration}
              step={0.1}
              value={loopRange[1]}
              onChange={(e) =>
                onChangeLoopRange([loopRange[0], parseFloat(e.target.value)])
              }
              className="studio-slider flex-1"
            />
            <span className="w-12 text-right font-mono text-[11px] tabular-nums text-[#CBD5E1]">
              {formatTimecode(loopRange[1])}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
