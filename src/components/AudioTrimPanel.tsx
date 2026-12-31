import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  Headphones,
  Play,
  RotateCcw,
  Scissors,
  Square,
  X,
} from 'lucide-react';
import { extractPeaks } from '../audio/stemSeparator';
import {
  MIN_TRIM_DURATION_SEC,
  formatPreciseDuration,
  formatShortDuration,
  isFullAudioRange,
  parseTimecode,
} from '../audio/audioSlice';

interface AudioTrimPanelProps {
  buffer: AudioBuffer;
  title: string;
  artist: string;
  initialRange?: [number, number];
  isBusy: boolean;
  ensureAudioContext: () => BaseAudioContext;
  onSeparateRange: (startSec: number, endSec: number) => void;
  onSeparateFull: () => void;
  onCancel: () => void;
}

type DragTarget = 'start' | 'end' | 'window' | 'playhead' | null;

function computeRulerStep(duration: number): number {
  if (duration <= 30) return 5;
  if (duration <= 90) return 10;
  if (duration <= 210) return 30;
  if (duration <= 480) return 60;
  return 120;
}

export const AudioTrimPanel: React.FC<AudioTrimPanelProps> = ({
  buffer,
  title,
  artist,
  initialRange,
  isBusy,
  ensureAudioContext,
  onSeparateRange,
  onSeparateFull,
  onCancel,
}) => {
  const duration = Math.max(1, buffer.duration);
  const minGap = Math.min(MIN_TRIM_DURATION_SEC, duration * 0.5);

  const [startSec, setStartSec] = useState<number>(() => {
    if (!initialRange) return 0;
    return Math.max(0, Math.min(duration - minGap, initialRange[0]));
  });
  const [endSec, setEndSec] = useState<number>(() => {
    if (!initialRange) return duration;
    return Math.max(minGap, Math.min(duration, initialRange[1]));
  });
  const [startInput, setStartInput] = useState<string>(() =>
    formatShortDuration(initialRange ? initialRange[0] : 0)
  );
  const [endInput, setEndInput] = useState<string>(() =>
    formatShortDuration(initialRange ? initialRange[1] : duration)
  );
  const [editingField, setEditingField] = useState<'start' | 'end' | null>(null);

  const [playheadSec, setPlayheadSec] = useState<number>(startSec);
  const [playMode, setPlayMode] = useState<'idle' | 'free' | 'range'>('idle');
  const [hoverSec, setHoverSec] = useState<number | null>(null);
  const [activeDrag, setActiveDrag] = useState<DragTarget>(null);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [canvasWidth, setCanvasWidth] = useState(720);

  const dragTargetRef = useRef<DragTarget>(null);
  const dragOriginRef = useRef<{ pointerSec: number; start: number; end: number }>({
    pointerSec: 0,
    start: 0,
    end: duration,
  });

  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const previewCtxStartRef = useRef<number>(0);
  const previewOffsetRef = useRef<number>(0);
  const previewEndRef = useRef<number>(duration);
  const rafRef = useRef<number>(0);

  const startSecRef = useRef(startSec);
  const endSecRef = useRef(endSec);
  const playheadRef = useRef(playheadSec);
  const playModeRef = useRef(playMode);
  startSecRef.current = startSec;
  endSecRef.current = endSec;
  playheadRef.current = playheadSec;
  playModeRef.current = playMode;

  const peaks = useMemo(() => extractPeaks(buffer, 520), [buffer]);

  const stopPlayback = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.onended = null;
        sourceNodeRef.current.stop();
        sourceNodeRef.current.disconnect();
      } catch {
        // Ignore already-stopped source node
      }
      sourceNodeRef.current = null;
    }
    setPlayMode('idle');
  }, []);

  // Sync text inputs whenever markers move outside direct typing
  useEffect(() => {
    if (editingField !== 'start') {
      setStartInput(formatShortDuration(startSec));
    }
  }, [startSec, editingField]);

  useEffect(() => {
    if (editingField !== 'end') {
      setEndInput(formatShortDuration(endSec));
    }
  }, [endSec, editingField]);

  // Reset range if a new AudioBuffer is loaded
  useEffect(() => {
    stopPlayback();
    const nextStart = initialRange
      ? Math.max(0, Math.min(duration - minGap, initialRange[0]))
      : 0;
    const nextEnd = initialRange
      ? Math.max(nextStart + minGap, Math.min(duration, initialRange[1]))
      : duration;
    setStartSec(nextStart);
    setEndSec(nextEnd);
    setPlayheadSec(nextStart);
  }, [buffer, duration, minGap, initialRange, stopPlayback]);

  useEffect(() => {
    return () => stopPlayback();
  }, [stopPlayback]);

  // Observe waveform container width for crisp HiDPI rendering
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const update = () => {
      setCanvasWidth(Math.max(240, Math.floor(el.clientWidth)));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const startPlayback = useCallback(
    (offsetSec: number, limitEndSec: number, mode: 'free' | 'range') => {
      stopPlayback();
      const ctx = ensureAudioContext();
      if (ctx instanceof AudioContext && ctx.state === 'suspended') {
        void ctx.resume();
      }
      const clampedOffset = Math.max(0, Math.min(limitEndSec - 0.05, offsetSec));
      const playDuration = Math.max(0.05, limitEndSec - clampedOffset);

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      src.onended = () => {
        if (sourceNodeRef.current === src) {
          sourceNodeRef.current = null;
          setPlayMode('idle');
          if (mode === 'range') {
            setPlayheadSec(startSecRef.current);
          }
        }
      };

      previewCtxStartRef.current = ctx.currentTime;
      previewOffsetRef.current = clampedOffset;
      previewEndRef.current = limitEndSec;
      sourceNodeRef.current = src;

      src.start(0, clampedOffset, playDuration);
      setPlayheadSec(clampedOffset);
      setPlayMode(mode);

      let lastUiTs = 0;
      const tick = (now: number) => {
        if (!sourceNodeRef.current) return;
        const elapsed = ctx.currentTime - previewCtxStartRef.current;
        const pos = Math.min(previewEndRef.current, previewOffsetRef.current + elapsed);
        if (now - lastUiTs >= 25) {
          lastUiTs = now;
          setPlayheadSec(pos);
        }
        if (pos < previewEndRef.current - 0.02) {
          rafRef.current = requestAnimationFrame(tick);
        }
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [buffer, ensureAudioContext, stopPlayback]
  );

  const updateStart = useCallback(
    (next: number, keepPlaying = true) => {
      const clamped = Math.max(0, Math.min(endSecRef.current - minGap, next));
      setStartSec(clamped);
      if (keepPlaying && playModeRef.current === 'range') {
        startPlayback(clamped, endSecRef.current, 'range');
      }
    },
    [minGap, startPlayback]
  );

  const updateEnd = useCallback(
    (next: number, keepPlaying = true) => {
      const clamped = Math.max(startSecRef.current + minGap, Math.min(duration, next));
      setEndSec(clamped);
      if (keepPlaying && playModeRef.current === 'range') {
        const previewFrom = Math.max(startSecRef.current, clamped - 3);
        startPlayback(previewFrom, clamped, 'range');
      }
    },
    [duration, minGap, startPlayback]
  );

  const handleSetStartAtPlayhead = useCallback(() => {
    const pos = playheadRef.current;
    if (pos >= endSecRef.current - minGap) {
      const nextEnd = Math.min(duration, pos + Math.max(minGap, 15));
      setEndSec(nextEnd);
      setStartSec(Math.max(0, Math.min(nextEnd - minGap, pos)));
    } else {
      setStartSec(Math.max(0, pos));
    }
  }, [duration, minGap]);

  const handleSetEndAtPlayhead = useCallback(() => {
    const pos = playheadRef.current;
    if (pos <= startSecRef.current + minGap) {
      const nextStart = Math.max(0, pos - Math.max(minGap, 15));
      setStartSec(nextStart);
      setEndSec(Math.min(duration, Math.max(nextStart + minGap, pos)));
    } else {
      setEndSec(Math.min(duration, pos));
    }
  }, [duration, minGap]);

  // Draw waveform with highlighted kept region + dimmed cut regions + hover & playhead cursors
  const WAVE_HEIGHT = 86;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = canvasWidth * dpr;
    canvas.height = WAVE_HEIGHT * dpr;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, canvasWidth, WAVE_HEIGHT);

    const startX = (startSec / duration) * canvasWidth;
    const endX = (endSec / duration) * canvasWidth;
    const playX = (playheadSec / duration) * canvasWidth;
    const midY = WAVE_HEIGHT / 2;

    // Subtle highlighted backdrop for the kept region
    ctx.fillStyle = 'rgba(232, 93, 42, 0.13)';
    ctx.fillRect(startX, 0, Math.max(2, endX - startX), WAVE_HEIGHT);

    // Center hairline
    ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.fillRect(0, midY - 0.5, canvasWidth, 1);

    // Waveform bars: bright inside [Inizio, Fine], dimmed outside
    const barWidth = 2;
    const barGap = 1.5;
    const stepPx = barWidth + barGap;
    const numBars = Math.max(1, Math.floor(canvasWidth / stepPx));
    const maxAmp = WAVE_HEIGHT / 2 - 8;

    for (let i = 0; i < numBars; i++) {
      const ratio = i / numBars;
      const peakIdx = Math.min(peaks.length - 1, Math.floor(ratio * peaks.length));
      const amp = Math.max(2, (peaks[peakIdx] || 0) * maxAmp);
      const x = i * stepPx;
      const inSelection = x >= startX - 1 && x <= endX + 1;
      const isPlayed = x <= playX;

      if (inSelection) {
        ctx.fillStyle = isPlayed ? '#F97316' : '#E2E8F0';
      } else {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.22)';
      }

      ctx.fillRect(x, midY - amp, barWidth, amp * 2);
    }

    // Dark translucent cut-out veil on excluded left & right zones
    ctx.fillStyle = 'rgba(7, 9, 12, 0.56)';
    if (startX > 0) ctx.fillRect(0, 0, startX, WAVE_HEIGHT);
    if (endX < canvasWidth) ctx.fillRect(endX, 0, canvasWidth - endX, WAVE_HEIGHT);

    // Top & bottom selection border lines
    ctx.fillStyle = 'rgba(232, 93, 42, 0.85)';
    ctx.fillRect(startX, 0, Math.max(2, endX - startX), 2);
    ctx.fillRect(startX, WAVE_HEIGHT - 2, Math.max(2, endX - startX), 2);

    // Hover hairline
    if (hoverSec !== null && !activeDrag) {
      const hx = (hoverSec / duration) * canvasWidth;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.fillRect(hx, 0, 1, WAVE_HEIGHT);
    }

    // Playhead cursor line
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(Math.max(0, Math.min(canvasWidth - 2, playX - 1)), 0, 2, WAVE_HEIGHT);
  }, [peaks, duration, startSec, endSec, playheadSec, canvasWidth, hoverSec, activeDrag]);

  const secFromClientX = useCallback(
    (clientX: number): number => {
      const el = trackRef.current;
      if (!el || duration <= 0) return 0;
      const rect = el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return ratio * duration;
    },
    [duration]
  );

  const beginDrag = (
    target: Exclude<DragTarget, null>,
    e: React.PointerEvent<HTMLElement>
  ) => {
    e.stopPropagation();
    const pointerSec = secFromClientX(e.clientX);
    dragTargetRef.current = target;
    setActiveDrag(target);
    dragOriginRef.current = {
      pointerSec,
      start: startSecRef.current,
      end: endSecRef.current,
    };
    trackRef.current?.setPointerCapture(e.pointerId);

    if (target === 'playhead') {
      setPlayheadSec(pointerSec);
      if (playModeRef.current === 'free') {
        startPlayback(pointerSec, duration, 'free');
      } else if (playModeRef.current === 'range') {
        if (pointerSec >= startSecRef.current && pointerSec < endSecRef.current - 0.1) {
          startPlayback(pointerSec, endSecRef.current, 'range');
        } else {
          startPlayback(pointerSec, duration, 'free');
        }
      }
    }
  };

  const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const sec = secFromClientX(e.clientX);
    setHoverSec(sec);

    const target = dragTargetRef.current;
    if (!target) return;

    if (target === 'start') {
      const next = Math.max(0, Math.min(endSecRef.current - minGap, sec));
      setStartSec(next);
      setPlayheadSec(next);
    } else if (target === 'end') {
      const next = Math.max(startSecRef.current + minGap, Math.min(duration, sec));
      setEndSec(next);
      setPlayheadSec(next);
    } else if (target === 'window') {
      const orig = dragOriginRef.current;
      const span = orig.end - orig.start;
      const delta = sec - orig.pointerSec;
      const nextStart = Math.max(0, Math.min(duration - span, orig.start + delta));
      setStartSec(nextStart);
      setEndSec(nextStart + span);
      setPlayheadSec(nextStart);
    } else if (target === 'playhead') {
      setPlayheadSec(sec);
    }
  };

  const handleTrackPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = dragTargetRef.current;
    if (!target) return;
    dragTargetRef.current = null;
    setActiveDrag(null);
    if (trackRef.current?.hasPointerCapture(e.pointerId)) {
      trackRef.current.releasePointerCapture(e.pointerId);
    }

    // If user was listening in range mode and adjusted markers, update audition seamlessly
    if (playModeRef.current === 'range' && (target === 'start' || target === 'window')) {
      startPlayback(startSecRef.current, endSecRef.current, 'range');
    } else if (playModeRef.current === 'range' && target === 'end') {
      const previewFrom = Math.max(startSecRef.current, endSecRef.current - 3);
      startPlayback(previewFrom, endSecRef.current, 'range');
    } else if (playModeRef.current === 'free' && target === 'playhead') {
      startPlayback(playheadRef.current, duration, 'free');
    }
  };

  const commitStartInput = () => {
    setEditingField(null);
    const parsed = parseTimecode(startInput);
    if (parsed !== null) {
      updateStart(parsed);
    } else {
      setStartInput(formatShortDuration(startSec));
    }
  };

  const commitEndInput = () => {
    setEditingField(null);
    const parsed = parseTimecode(endInput);
    if (parsed !== null) {
      updateEnd(parsed);
    } else {
      setEndInput(formatShortDuration(endSec));
    }
  };

  const selectedDuration = Math.max(0, endSec - startSec);
  const fullSelected = isFullAudioRange(startSec, endSec, duration);
  const speedup = selectedDuration > 0 ? duration / selectedDuration : 1;
  const startPct = (startSec / duration) * 100;
  const endPct = (endSec / duration) * 100;
  const hoverPct = hoverSec !== null ? (hoverSec / duration) * 100 : null;

  const rulerTicks = useMemo(() => {
    const step = computeRulerStep(duration);
    const ticks: number[] = [];
    for (let t = 0; t <= duration - step * 0.35; t += step) {
      ticks.push(t);
    }
    ticks.push(duration);
    return ticks;
  }, [duration]);

  return (
    <section
      aria-label="Seleziona punto di inizio e fine prima della separazione"
      className="rounded-xl border border-[#E85D2A]/40 bg-[#14171C] p-4 sm:p-5"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#E85D2A]/15 text-[#E85D2A]">
            <Scissors className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-[#F8FAFC]">
              Taglia tratto da separare · {title}
            </h2>
            <p className="mt-0.5 text-xs text-[#94A3B8]">
              {artist} · Brano intero{' '}
              <span className="font-mono tabular-nums text-[#E2E8F0]">
                {formatShortDuration(duration)}
              </span>
              {!fullSelected && speedup >= 1.2 && (
                <span className="ml-2 font-medium text-[#34D399]">
                  Selezione {formatShortDuration(selectedDuration)} (~{speedup.toFixed(1)}× più veloce)
                </span>
              )}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            stopPlayback();
            onCancel();
          }}
          aria-label="Chiudi ritaglio audio"
          className="rounded-md p-1 text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Pro Interactive Waveform Trimmer */}
      <div className="mt-4 rounded-lg border border-white/[0.08] bg-[#0B0D10] p-3">
        {/* Top Timecode Summary + Live Playhead Readout */}
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="text-[#8A94A3]">
            Trascina le maniglie <strong className="text-[#34D399]">Inizio</strong> e{' '}
            <strong className="text-[#FB923C]">Fine</strong> sulla forma d’onda, oppure ascolta e fissa i punti dal cursore.
          </span>
          <div className="flex items-center gap-2 font-mono tabular-nums">
            <span className="text-[#94A3B8]">
              Cursore:{' '}
              <strong className="text-white">{formatPreciseDuration(playheadSec)}</strong>
            </span>
            <span className="text-white/20">|</span>
            <span className="text-[#34D399]">{formatShortDuration(startSec)}</span>
            <span className="text-[#64748B]">→</span>
            <span className="text-[#FB923C]">{formatShortDuration(endSec)}</span>
            <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[#F8FAFC]">
              {formatShortDuration(selectedDuration)}
            </span>
          </div>
        </div>

        {/* Time Ruler */}
        <div className="relative mb-1 h-4 select-none text-[10px] font-mono tabular-nums text-[#64748B]">
          {rulerTicks.map((t, idx) => {
            const pct = (t / duration) * 100;
            const isFirst = idx === 0;
            const isLast = idx === rulerTicks.length - 1;
            return (
              <span
                key={`${t}-${idx}`}
                className="absolute top-0"
                style={{
                  left: `${pct}%`,
                  transform: isFirst
                    ? 'translateX(0)'
                    : isLast
                      ? 'translateX(-100%)'
                      : 'translateX(-50%)',
                }}
              >
                {formatShortDuration(t)}
              </span>
            );
          })}
        </div>

        {/* Interactive Waveform Surface with Draggable Start / End Handles & Window Mover */}
        <div
          ref={trackRef}
          onPointerDown={(e) => beginDrag('playhead', e)}
          onPointerMove={handleTrackPointerMove}
          onPointerUp={handleTrackPointerUp}
          onPointerCancel={handleTrackPointerUp}
          onPointerLeave={() => {
            if (!dragTargetRef.current) setHoverSec(null);
          }}
          className="relative w-full cursor-pointer select-none rounded-md bg-[#0E1115] touch-none"
          style={{ height: WAVE_HEIGHT }}
        >
          <canvas
            ref={canvasRef}
            className="block h-full w-full overflow-hidden rounded-md"
          />

          {/* Top Draggable Window Bar (slide entire kept slice keeping exact duration) */}
          {!fullSelected && endPct - startPct >= 4 && (
            <div
              role="presentation"
              title="Trascina per spostare l'intero tratto mantenendo la stessa durata"
              onPointerDown={(e) => beginDrag('window', e)}
              className="absolute top-0 z-10 h-3.5 cursor-grab active:cursor-grabbing"
              style={{
                left: `${startPct}%`,
                width: `${Math.max(2, endPct - startPct)}%`,
              }}
            >
              <div className="mx-auto mt-0.5 h-1 w-10 max-w-[60%] rounded-full bg-[#FB923C]/80" />
            </div>
          )}

          {/* Hover Timecode Pill */}
          {hoverSec !== null && hoverPct !== null && !activeDrag && (
            <div
              className="pointer-events-none absolute -top-6 z-20 -translate-x-1/2 rounded bg-[#1E242D] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#E2E8F0] shadow"
              style={{ left: `${Math.max(4, Math.min(96, hoverPct))}%` }}
            >
              {formatShortDuration(hoverSec)}
            </div>
          )}

          {/* START (Inizio) Draggable Handle */}
          <div
            role="slider"
            tabIndex={0}
            aria-label="Punto di inizio del taglio"
            aria-valuemin={0}
            aria-valuemax={Math.round(endSec - minGap)}
            aria-valuenow={Math.round(startSec)}
            onPointerDown={(e) => beginDrag('start', e)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') {
                e.preventDefault();
                updateStart(startSec + (e.shiftKey ? 5 : 1));
              } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                updateStart(startSec - (e.shiftKey ? 5 : 1));
              }
            }}
            title={`Inizio: ${formatShortDuration(startSec)} — trascina per spostare`}
            className="group absolute top-0 bottom-0 z-20 -ml-2.5 flex w-5 cursor-ew-resize items-center justify-center focus:outline-none"
            style={{ left: `${startPct}%` }}
          >
            <div className="h-full w-0.5 bg-[#10B981] shadow-[0_0_8px_rgba(16,185,129,0.7)]" />
            <div
              className={`absolute top-1/2 flex h-9 w-4 -translate-y-1/2 flex-col items-center justify-center gap-0.5 rounded-sm border transition-transform ${
                activeDrag === 'start'
                  ? 'scale-110 border-white bg-[#10B981] text-[#052E16]'
                  : 'border-[#34D399] bg-[#10B981] text-[#052E16] group-hover:scale-105'
              }`}
            >
              <span className="h-3 w-0.5 rounded-full bg-[#052E16]/70" />
            </div>
            <span className="pointer-events-none absolute -bottom-5 left-1/2 -translate-x-1/2 rounded bg-[#064E3B] px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-[#A7F3D0] whitespace-nowrap">
              {formatShortDuration(startSec)}
            </span>
          </div>

          {/* END (Fine) Draggable Handle */}
          <div
            role="slider"
            tabIndex={0}
            aria-label="Punto di fine del taglio"
            aria-valuemin={Math.round(startSec + minGap)}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(endSec)}
            onPointerDown={(e) => beginDrag('end', e)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') {
                e.preventDefault();
                updateEnd(endSec + (e.shiftKey ? 5 : 1));
              } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                updateEnd(endSec - (e.shiftKey ? 5 : 1));
              }
            }}
            title={`Fine: ${formatShortDuration(endSec)} — trascina per spostare`}
            className="group absolute top-0 bottom-0 z-20 -ml-2.5 flex w-5 cursor-ew-resize items-center justify-center focus:outline-none"
            style={{ left: `${endPct}%` }}
          >
            <div className="h-full w-0.5 bg-[#E85D2A] shadow-[0_0_8px_rgba(232,93,42,0.7)]" />
            <div
              className={`absolute top-1/2 flex h-9 w-4 -translate-y-1/2 flex-col items-center justify-center gap-0.5 rounded-sm border transition-transform ${
                activeDrag === 'end'
                  ? 'scale-110 border-white bg-[#E85D2A] text-white'
                  : 'border-[#FB923C] bg-[#E85D2A] text-white group-hover:scale-105'
              }`}
            >
              <span className="h-3 w-0.5 rounded-full bg-white/80" />
            </div>
            <span className="pointer-events-none absolute -bottom-5 left-1/2 -translate-x-1/2 rounded bg-[#7C2D12] px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-[#FDBA74] whitespace-nowrap">
              {formatShortDuration(endSec)}
            </span>
          </div>
        </div>

        {/* Dedicated Start & End Marker Cards (Set-At-Playhead + Direct Timecode Input + Fine Steppers) */}
        <div className="mt-7 grid grid-cols-1 gap-3 md:grid-cols-2">
          {/* START (Inizio) Precision Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#10B981]/25 bg-[#10141A] px-3 py-2">
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full bg-[#10B981]" />
              <span className="text-xs font-semibold text-[#A7F3D0]">Inizio</span>
              <input
                type="text"
                inputMode="numeric"
                value={startInput}
                aria-label="Tempo di inizio (mm:ss)"
                onFocus={() => setEditingField('start')}
                onChange={(e) => setStartInput(e.target.value)}
                onBlur={commitStartInput}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
                className="h-7 w-16 rounded border border-white/[0.12] bg-[#0B0D10] px-2 text-center font-mono text-xs tabular-nums text-[#F8FAFC] focus:border-[#10B981] focus:outline-none"
              />
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => updateStart(startSec - 5)}
                  className="rounded border border-white/[0.08] bg-[#181C22] px-1.5 py-1 font-mono text-[10px] text-[#CBD5E1] hover:border-white/25 hover:text-white"
                >
                  -5s
                </button>
                <button
                  type="button"
                  onClick={() => updateStart(startSec - 1)}
                  className="rounded border border-white/[0.08] bg-[#181C22] px-1.5 py-1 font-mono text-[10px] text-[#CBD5E1] hover:border-white/25 hover:text-white"
                >
                  -1s
                </button>
                <button
                  type="button"
                  onClick={() => updateStart(startSec + 1)}
                  className="rounded border border-white/[0.08] bg-[#181C22] px-1.5 py-1 font-mono text-[10px] text-[#CBD5E1] hover:border-white/25 hover:text-white"
                >
                  +1s
                </button>
                <button
                  type="button"
                  onClick={() => updateStart(startSec + 5)}
                  className="rounded border border-white/[0.08] bg-[#181C22] px-1.5 py-1 font-mono text-[10px] text-[#CBD5E1] hover:border-white/25 hover:text-white"
                >
                  +5s
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={handleSetStartAtPlayhead}
              title="Imposta il punto di Inizio nella posizione attuale del cursore bianco"
              className="inline-flex h-7 items-center gap-1 rounded border border-[#10B981]/40 bg-[#10B981]/15 px-2.5 text-[11px] font-medium text-[#A7F3D0] transition-colors hover:bg-[#10B981]/25 whitespace-nowrap shrink-0"
            >
              <ArrowLeftToLine className="h-3 w-3" />
              Imposta qui
            </button>
          </div>

          {/* END (Fine) Precision Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#E85D2A]/25 bg-[#10141A] px-3 py-2">
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full bg-[#E85D2A]" />
              <span className="text-xs font-semibold text-[#FDBA74]">Fine</span>
              <input
                type="text"
                inputMode="numeric"
                value={endInput}
                aria-label="Tempo di fine (mm:ss)"
                onFocus={() => setEditingField('end')}
                onChange={(e) => setEndInput(e.target.value)}
                onBlur={commitEndInput}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
                className="h-7 w-16 rounded border border-white/[0.12] bg-[#0B0D10] px-2 text-center font-mono text-xs tabular-nums text-[#F8FAFC] focus:border-[#E85D2A] focus:outline-none"
              />
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => updateEnd(endSec - 5)}
                  className="rounded border border-white/[0.08] bg-[#181C22] px-1.5 py-1 font-mono text-[10px] text-[#CBD5E1] hover:border-white/25 hover:text-white"
                >
                  -5s
                </button>
                <button
                  type="button"
                  onClick={() => updateEnd(endSec - 1)}
                  className="rounded border border-white/[0.08] bg-[#181C22] px-1.5 py-1 font-mono text-[10px] text-[#CBD5E1] hover:border-white/25 hover:text-white"
                >
                  -1s
                </button>
                <button
                  type="button"
                  onClick={() => updateEnd(endSec + 1)}
                  className="rounded border border-white/[0.08] bg-[#181C22] px-1.5 py-1 font-mono text-[10px] text-[#CBD5E1] hover:border-white/25 hover:text-white"
                >
                  +1s
                </button>
                <button
                  type="button"
                  onClick={() => updateEnd(endSec + 5)}
                  className="rounded border border-white/[0.08] bg-[#181C22] px-1.5 py-1 font-mono text-[10px] text-[#CBD5E1] hover:border-white/25 hover:text-white"
                >
                  +5s
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={handleSetEndAtPlayhead}
              title="Imposta il punto di Fine nella posizione attuale del cursore bianco"
              className="inline-flex h-7 items-center gap-1 rounded border border-[#E85D2A]/40 bg-[#E85D2A]/15 px-2.5 text-[11px] font-medium text-[#FDBA74] transition-colors hover:bg-[#E85D2A]/25 whitespace-nowrap shrink-0"
            >
              <ArrowRightToLine className="h-3 w-3" />
              Imposta qui
            </button>
          </div>
        </div>
      </div>

      {/* Bottom Transport + Separate CTAs */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              if (playMode === 'free') {
                stopPlayback();
              } else {
                const from = playheadSec >= duration - 0.15 ? 0 : playheadSec;
                startPlayback(from, duration, 'free');
              }
            }}
            title="Ascolta liberamente il brano dal cursore per trovare i punti di Inizio e Fine"
            className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              playMode === 'free'
                ? 'border-[#DC2626]/50 bg-[#DC2626]/15 text-[#FCA5A5] hover:bg-[#DC2626]/25'
                : 'border-white/[0.12] bg-[#181C22] text-[#E2E8F0] hover:border-white/25 hover:text-white'
            }`}
          >
            {playMode === 'free' ? (
              <>
                <Square className="h-3.5 w-3.5 fill-current" />
                Ferma
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                Ascolta dal cursore
              </>
            )}
          </button>

          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              if (playMode === 'range') {
                stopPlayback();
                setPlayheadSec(startSec);
              } else {
                startPlayback(startSec, endSec, 'range');
              }
            }}
            title="Ascolta solo il tratto compreso tra Inizio e Fine"
            className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              playMode === 'range'
                ? 'border-[#DC2626]/50 bg-[#DC2626]/15 text-[#FCA5A5] hover:bg-[#DC2626]/25'
                : 'border-[#E85D2A]/40 bg-[#E85D2A]/10 text-[#FBD3C2] hover:bg-[#E85D2A]/20'
            }`}
          >
            {playMode === 'range' ? (
              <>
                <Square className="h-3.5 w-3.5 fill-current" />
                Ferma tratto
              </>
            ) : (
              <>
                <Headphones className="h-3.5 w-3.5" />
                Ascolta tratto
              </>
            )}
          </button>

          {!fullSelected && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                stopPlayback();
                setStartSec(0);
                setEndSec(duration);
                setPlayheadSec(0);
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-[#94A3B8] transition-colors hover:text-white whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Ripristina tutto
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!fullSelected && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                stopPlayback();
                onSeparateFull();
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#181C22] px-3.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-white/25 hover:text-white disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              Separa brano intero
            </button>
          )}

          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              stopPlayback();
              if (fullSelected) {
                onSeparateFull();
              } else {
                onSeparateRange(startSec, endSec);
              }
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#E85D2A] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#D45121] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Scissors className="h-3.5 w-3.5" />
            {fullSelected
              ? `Separa brano intero (${formatShortDuration(duration)})`
              : `Separa tratto (${formatShortDuration(startSec)}–${formatShortDuration(endSec)})`}
          </button>
        </div>
      </div>
    </section>
  );
};
