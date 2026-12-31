export const MIN_TRIM_DURATION_SEC = 2;

export function isFullAudioRange(
  startSec: number,
  endSec: number,
  duration: number
): boolean {
  if (!Number.isFinite(duration) || duration <= 0) return true;
  return startSec <= 0.15 && endSec >= duration - 0.15;
}

/**
 * Extracts a sample-accurate slice [startSec, endSec] from a decoded AudioBuffer.
 * Runs in <5 ms using TypedArray.subarray() copies.
 */
export function sliceAudioBuffer(
  source: AudioBuffer,
  startSec: number,
  endSec: number,
  audioCtx: BaseAudioContext
): AudioBuffer {
  const sr = source.sampleRate;
  const totalFrames = source.length;
  const clampedStart = Math.max(0, Math.min(source.duration, startSec));
  const clampedEnd = Math.max(
    clampedStart + Math.min(MIN_TRIM_DURATION_SEC, source.duration),
    Math.min(source.duration, endSec)
  );

  const startFrame = Math.max(0, Math.min(totalFrames - 1, Math.floor(clampedStart * sr)));
  const endFrame = Math.max(
    startFrame + 1,
    Math.min(totalFrames, Math.ceil(clampedEnd * sr))
  );
  const frameCount = Math.max(1, endFrame - startFrame);

  const out = audioCtx.createBuffer(source.numberOfChannels, frameCount, sr);
  for (let ch = 0; ch < source.numberOfChannels; ch++) {
    const srcData = source.getChannelData(ch);
    const dstData = out.getChannelData(ch);
    dstData.set(srcData.subarray(startFrame, endFrame));
  }
  return out;
}

export function formatShortDuration(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatPreciseDuration(totalSec: number): string {
  const safe = Math.max(0, totalSec);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe - Math.floor(safe)) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

/**
 * Parses "mm:ss", "mm:ss.d", or plain seconds ("95", "95.5") into seconds.
 */
export function parseTimecode(raw: string): number | null {
  const clean = raw.trim().replace(',', '.');
  if (!clean) return null;
  if (clean.includes(':')) {
    const parts = clean.split(':');
    if (parts.length !== 2) return null;
    const mins = Number(parts[0]);
    const secs = Number(parts[1]);
    if (!Number.isFinite(mins) || !Number.isFinite(secs) || mins < 0 || secs < 0) {
      return null;
    }
    return mins * 60 + secs;
  }
  const num = Number(clean);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}
