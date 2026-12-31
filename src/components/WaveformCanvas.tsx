import React, { useEffect, useRef, useState } from 'react';

interface WaveformCanvasProps {
  peaks: Float32Array;
  duration: number;
  currentTime: number;
  color: string;
  dimmed?: boolean;
  gainScale?: number;
  height?: number;
  loopRange?: [number, number] | null;
  clipStyle?: boolean;
  altLane?: boolean;
  gridIntervalSec?: number;
  onSeek: (seconds: number) => void;
  ariaLabel: string;
}

export const WaveformCanvas: React.FC<WaveformCanvasProps> = ({
  peaks,
  duration,
  currentTime,
  color,
  dimmed = false,
  gainScale = 1,
  height = 56,
  loopRange = null,
  clipStyle = false,
  altLane = false,
  gridIntervalSec = 0,
  onSeek,
  ariaLabel,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [width, setWidth] = useState(600);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const isDraggingRef = useRef(false);

  // Observe container width for responsive HiDPI redraw
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const next = Math.max(180, Math.floor(el.clientWidth));
      setWidth(next);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Draw waveform + REAPER light-slate arrangement canvas + colored media clips + vertical time grid
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = width * dpr;
    canvas.height = height * dpr;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const midY = height / 2;
    const progress = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
    const playX = progress * width;
    const hasAudio = peaks.length > 0 && duration > 0;

    // Arrangement vertical time grid lines
    if (gridIntervalSec > 0 && duration > 0) {
      ctx.fillStyle = clipStyle ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.05)';
      for (let t = gridIntervalSec; t < duration; t += gridIntervalSec) {
        const gx = Math.round((t / duration) * width) + 0.5;
        ctx.fillRect(gx, 0, 1, height);
      }
    } else if (clipStyle) {
      // Even in armed empty state, draw crisp vertical DAW bar grid
      ctx.fillStyle = 'rgba(15, 23, 42, 0.12)';
      const step = Math.max(56, Math.floor(width / 12));
      for (let gx = step; gx < width; gx += step) {
        ctx.fillRect(gx + 0.5, 0, 1, height);
      }
    }

    // Colored REAPER DAW media clip fill & crisp border when audio is present
    if (clipStyle && hasAudio) {
      ctx.fillStyle = dimmed ? 'rgba(100, 116, 139, 0.28)' : `${color}B8`;
      ctx.fillRect(2, 3, Math.max(0, width - 4), height - 6);
      ctx.fillStyle = dimmed ? 'rgba(51, 65, 85, 0.45)' : 'rgba(15, 23, 42, 0.24)';
      ctx.fillRect(2, 3, Math.max(0, width - 4), 2);
      ctx.strokeStyle = dimmed ? 'rgba(30, 41, 59, 0.35)' : 'rgba(15, 23, 42, 0.42)';
      ctx.lineWidth = 1;
      ctx.strokeRect(2.5, 3.5, Math.max(0, width - 5), height - 7);
    }

    // Center baseline
    ctx.fillStyle = clipStyle ? 'rgba(15, 23, 42, 0.16)' : 'rgba(255, 255, 255, 0.07)';
    ctx.fillRect(0, midY - 0.5, width, 1);

    // Waveform bars
    if (hasAudio) {
      const barGap = clipStyle ? 1 : 1.5;
      const barWidth = clipStyle ? 1.5 : 2;
      const stepPx = barWidth + barGap;
      const numBars = Math.max(1, Math.floor((width - (clipStyle ? 6 : 0)) / stepPx));
      const effectiveScale = dimmed ? 0.24 : Math.max(0.16, Math.min(1.15, gainScale));
      const maxAmp = (height / 2 - (clipStyle ? 6 : 4)) * effectiveScale;
      const startX = clipStyle ? 3 : 0;

      for (let i = 0; i < numBars; i++) {
        const ratio = i / numBars;
        const peakIdx = Math.min(peaks.length - 1, Math.floor(ratio * peaks.length));
        const amp = Math.max(1.2, (peaks[peakIdx] || 0) * maxAmp);
        const x = startX + i * stepPx;
        const isPlayed = x <= playX;

        if (clipStyle) {
          if (dimmed) {
            ctx.fillStyle = isPlayed ? 'rgba(30, 41, 59, 0.52)' : 'rgba(30, 41, 59, 0.30)';
          } else {
            ctx.fillStyle = isPlayed ? '#131720' : 'rgba(23, 28, 38, 0.78)';
          }
        } else if (dimmed) {
          ctx.fillStyle = isPlayed ? 'rgba(148, 163, 184, 0.35)' : 'rgba(148, 163, 184, 0.16)';
        } else {
          ctx.fillStyle = isPlayed ? color : `${color}4D`;
        }

        const barH = Math.max(2, amp * 2);
        ctx.fillRect(x, midY - amp, barWidth, barH);
      }
    }

    // Loop region highlight spanning vertically (REAPER translucent light band)
    if (loopRange && duration > 0) {
      const lx1 = (loopRange[0] / duration) * width;
      const lx2 = (loopRange[1] / duration) * width;
      ctx.fillStyle = clipStyle ? 'rgba(255, 255, 255, 0.28)' : 'rgba(248, 250, 252, 0.12)';
      ctx.fillRect(lx1, 0, Math.max(2, lx2 - lx1), height);
      ctx.fillStyle = '#E85D2A';
      ctx.fillRect(lx1, 0, 1.5, height);
      ctx.fillRect(lx2 - 1.5, 0, 1.5, height);
    }

    // Hover preview guide
    if (hoverRatio !== null) {
      const hx = hoverRatio * width;
      ctx.fillStyle = clipStyle ? 'rgba(15, 23, 42, 0.32)' : 'rgba(255, 255, 255, 0.25)';
      ctx.fillRect(hx, 0, 1, height);
    }

    // Continuous Playhead cursor
    if (hasAudio) {
      ctx.fillStyle = clipStyle ? '#B91C1C' : '#F8FAFC';
      ctx.fillRect(Math.max(0, Math.min(width - 2, playX - 0.75)), 0, 1.5, height);
    }
  }, [
    peaks,
    duration,
    currentTime,
    color,
    dimmed,
    gainScale,
    width,
    height,
    loopRange,
    clipStyle,
    altLane,
    gridIntervalSec,
    hoverRatio,
  ]);

  const computeTimeFromPointer = (clientX: number): number => {
    const el = containerRef.current;
    if (!el || duration <= 0) return 0;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * duration;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (duration <= 0) return;
    isDraggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    onSeek(computeTimeFromPointer(e.clientX));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = containerRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      setHoverRatio(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)));
    }
    if (isDraggingRef.current && duration > 0) {
      onSeek(computeTimeFromPointer(e.clientX));
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isDraggingRef.current) {
      isDraggingRef.current = false;
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  return (
    <div
      ref={containerRef}
      role="slider"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(currentTime)}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={() => setHoverRatio(null)}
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
      className={`relative w-full select-none overflow-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E85D2A] ${
        duration > 0 ? 'cursor-ew-resize' : 'cursor-default'
      } ${
        clipStyle
          ? altLane
            ? 'bg-[#B9C0CA]'
            : 'bg-[#C4CAD3]'
          : 'rounded-md bg-[#171A20]'
      }`}
      style={{ height }}
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
};
