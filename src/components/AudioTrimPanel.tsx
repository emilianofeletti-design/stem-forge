import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Play, RotateCcw, Scissors, Square, X } from 'lucide-react';
import { extractPeaks } from '../audio/stemSeparator';
import {
  MIN_TRIM_DURATION_SEC,
  formatShortDuration,
  isFullAudioRange,
} from '../audio/audioSlice';
import { WaveformCanvas } from './WaveformCanvas';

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
  const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);
  const [previewTime, setPreviewTime] = useState<number>(startSec);

  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const previewCtxStartRef = useRef<number>(0);
  const previewOffsetRef = useRef<number>(0);
  const previewEndRef = useRef<number>(duration);
  const rafRef = useRef<number>(0);

  const peaks = useMemo(() => extractPeaks(buffer, 360), [buffer]);

  const stopPreview = useCallback(() => {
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
        // Ignore already-stopped AudioBufferSourceNode
      }
      sourceNodeRef.current = null;
    }
    setIsPreviewPlaying(false);
  }, []);

  // Reset range if a different AudioBuffer is loaded
  useEffect(() => {
    stopPreview();
    const nextStart = initialRange
      ? Math.max(0, Math.min(duration - minGap, initialRange[0]))
      : 0;
    const nextEnd = initialRange
      ? Math.max(nextStart + minGap, Math.min(duration, initialRange[1]))
      : duration;
    setStartSec(nextStart);
    setEndSec(nextEnd);
    setPreviewTime(nextStart);
  }, [buffer, duration, minGap, initialRange, stopPreview]);

  useEffect(() => {
    return () => stopPreview();
  }, [stopPreview]);

  const startPreviewAt = useCallback(
    (offsetSec: number, limitEndSec: number) => {
      stopPreview();
      const ctx = ensureAudioContext();
      if (ctx instanceof AudioContext && ctx.state === 'suspended') {
        void ctx.resume();
      }
      const clampedOffset = Math.max(0, Math.min(limitEndSec - 0.1, offsetSec));
      const playDuration = Math.max(0.1, limitEndSec - clampedOffset);

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      src.onended = () => {
        if (sourceNodeRef.current === src) {
          sourceNodeRef.current = null;
          setIsPreviewPlaying(false);
          setPreviewTime(startSec);
        }
      };

      previewCtxStartRef.current = ctx.currentTime;
      previewOffsetRef.current = clampedOffset;
      previewEndRef.current = limitEndSec;
      sourceNodeRef.current = src;

      src.start(0, clampedOffset, playDuration);
      setPreviewTime(clampedOffset);
      setIsPreviewPlaying(true);

      const tick = () => {
        if (!sourceNodeRef.current) return;
        const elapsed = ctx.currentTime - previewCtxStartRef.current;
        const nowPos = Math.min(
          previewEndRef.current,
          previewOffsetRef.current + elapsed
        );
        setPreviewTime(nowPos);
        if (nowPos < previewEndRef.current - 0.02) {
          rafRef.current = requestAnimationFrame(tick);
        }
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [buffer, ensureAudioContext, startSec, stopPreview]
  );

  const handleTogglePreview = () => {
    if (isPreviewPlaying) {
      stopPreview();
      setPreviewTime(startSec);
    } else {
      startPreviewAt(startSec, endSec);
    }
  };

  const handleChangeStart = (next: number) => {
    const clamped = Math.max(0, Math.min(endSec - minGap, next));
    setStartSec(clamped);
    setPreviewTime(clamped);
    if (isPreviewPlaying) {
      startPreviewAt(clamped, endSec);
    }
  };

  const handleChangeEnd = (next: number) => {
    const clamped = Math.max(startSec + minGap, Math.min(duration, next));
    setEndSec(clamped);
    if (isPreviewPlaying) {
      startPreviewAt(startSec, clamped);
    }
  };

  const handleWaveformSeek = (sec: number) => {
    const clamped = Math.max(0, Math.min(duration, sec));
    if (clamped >= startSec && clamped <= endSec) {
      setPreviewTime(clamped);
      if (isPreviewPlaying) {
        startPreviewAt(clamped, endSec);
      }
      return;
    }
    // Clicking outside current selection expands or snaps the nearest boundary
    const distStart = Math.abs(clamped - startSec);
    const distEnd = Math.abs(clamped - endSec);
    if (distStart <= distEnd) {
      handleChangeStart(clamped);
    } else {
      handleChangeEnd(clamped);
    }
  };

  const selectedDuration = Math.max(0, endSec - startSec);
  const fullSelected = isFullAudioRange(startSec, endSec, duration);
  const speedup = selectedDuration > 0 ? duration / selectedDuration : 1;

  return (
    <section
      aria-label="Seleziona tratto audio prima della separazione"
      className="rounded-xl border border-[#E85D2A]/40 bg-[#14171C] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#E85D2A]/15 text-[#E85D2A]">
            <Scissors className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-[#F8FAFC]">
              Scegli il tratto da separare · {title}
            </h2>
            <p className="mt-0.5 text-xs text-[#94A3B8]">
              {artist} · Durata totale{' '}
              <span className="font-mono tabular-nums text-[#E2E8F0]">
                {formatShortDuration(duration)}
              </span>
              {!fullSelected && speedup >= 1.25 && (
                <span className="ml-2 font-medium text-[#34D399]">
                  Tratto {formatShortDuration(selectedDuration)} (~{speedup.toFixed(1)}× più veloce)
                </span>
              )}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            stopPreview();
            onCancel();
          }}
          aria-label="Chiudi ritaglio audio"
          className="rounded-md p-1 text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Interactive Waveform with Highlighted Start->End Selection */}
      <div className="mt-4 rounded-lg border border-white/[0.08] bg-[#0D0F12] p-3">
        <div className="mb-1.5 flex items-center justify-between text-[11px] text-[#8A94A3]">
          <span>
            Tratto evidenziato in arancione · Clicca sulla forma d’onda per spostare l’ascolto o i bordi
          </span>
          <span className="font-mono tabular-nums text-[#F8FAFC]">
            {formatShortDuration(startSec)} → {formatShortDuration(endSec)} (
            {formatShortDuration(selectedDuration)})
          </span>
        </div>

        <WaveformCanvas
          peaks={peaks}
          duration={duration}
          currentTime={previewTime}
          color="#CBD5E1"
          height={54}
          loopRange={[startSec, endSec]}
          onSeek={handleWaveformSeek}
          ariaLabel="Forma d'onda per selezione tratto da separare"
        />

        {/* Start & End Precision Sliders */}
        <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex items-center gap-2.5 text-xs">
            <span className="w-12 shrink-0 font-medium text-[#CBD5E1]">Inizio</span>
            <button
              type="button"
              onClick={() => handleChangeStart(startSec - 5)}
              className="rounded border border-white/[0.1] bg-[#181C22] px-1.5 py-0.5 font-mono text-[10px] text-[#CBD5E1] hover:border-white/25 hover:text-white"
            >
              -5s
            </button>
            <input
              type="range"
              min={0}
              max={Math.max(0.5, endSec - minGap)}
              step={0.5}
              value={startSec}
              aria-label="Punto di inizio del tratto"
              onChange={(e) => handleChangeStart(parseFloat(e.target.value))}
              className="studio-slider flex-1"
            />
            <button
              type="button"
              onClick={() => handleChangeStart(startSec + 5)}
              className="rounded border border-white/[0.1] bg-[#181C22] px-1.5 py-0.5 font-mono text-[10px] text-[#CBD5E1] hover:border-white/25 hover:text-white"
            >
              +5s
            </button>
            <span className="w-12 shrink-0 text-right font-mono tabular-nums text-[#F8FAFC]">
              {formatShortDuration(startSec)}
            </span>
          </div>

          <div className="flex items-center gap-2.5 text-xs">
            <span className="w-12 shrink-0 font-medium text-[#CBD5E1]">Fine</span>
            <button
              type="button"
              onClick={() => handleChangeEnd(endSec - 5)}
              className="rounded border border-white/[0.1] bg-[#181C22] px-1.5 py-0.5 font-mono text-[10px] text-[#CBD5E1] hover:border-white/25 hover:text-white"
            >
              -5s
            </button>
            <input
              type="range"
              min={Math.min(duration - 0.5, startSec + minGap)}
              max={duration}
              step={0.5}
              value={endSec}
              aria-label="Punto di fine del tratto"
              onChange={(e) => handleChangeEnd(parseFloat(e.target.value))}
              className="studio-slider flex-1"
            />
            <button
              type="button"
              onClick={() => handleChangeEnd(endSec + 5)}
              className="rounded border border-white/[0.1] bg-[#181C22] px-1.5 py-0.5 font-mono text-[10px] text-[#CBD5E1] hover:border-white/25 hover:text-white"
            >
              +5s
            </button>
            <span className="w-12 shrink-0 text-right font-mono tabular-nums text-[#F8FAFC]">
              {formatShortDuration(endSec)}
            </span>
          </div>
        </div>
      </div>

      {/* Preview + Separate Actions */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={handleTogglePreview}
            className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              isPreviewPlaying
                ? 'border-[#DC2626]/50 bg-[#DC2626]/15 text-[#FCA5A5] hover:bg-[#DC2626]/25'
                : 'border-white/[0.12] bg-[#181C22] text-[#E2E8F0] hover:border-white/25 hover:text-white'
            }`}
          >
            {isPreviewPlaying ? (
              <>
                <Square className="h-3.5 w-3.5 fill-current" />
                Ferma ascolto
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                Ascolta tratto
              </>
            )}
          </button>

          {!fullSelected && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                stopPreview();
                setStartSec(0);
                setEndSec(duration);
                setPreviewTime(0);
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
                stopPreview();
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
              stopPreview();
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
              : `Separa solo tratto (${formatShortDuration(selectedDuration)})`}
          </button>
        </div>
      </div>
    </section>
  );
};
