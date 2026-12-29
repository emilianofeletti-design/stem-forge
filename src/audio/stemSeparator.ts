import type { SeparatedTrack, SeparationProgress, StemId } from '../types/audio';

const FFT_SIZE = 2048;
const HOP_SIZE = 1024;
const HALF_BINS = FFT_SIZE / 2 + 1;

// Precomputed bit-reversal & twiddle factors for fast Radix-2 Cooley-Tukey FFT
const bitRev = new Uint32Array(FFT_SIZE);
const cosTable = new Float32Array(FFT_SIZE / 2);
const sinTable = new Float32Array(FFT_SIZE / 2);
const sineWindow = new Float32Array(FFT_SIZE);

(function initFFT() {
  const bits = Math.log2(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    let rev = 0;
    let x = i;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }

  for (let i = 0; i < FFT_SIZE / 2; i++) {
    const angle = (-2 * Math.PI * i) / FFT_SIZE;
    cosTable[i] = Math.cos(angle);
    sinTable[i] = Math.sin(angle);
  }

  // Square-root Hann (sine) window: satisfies exact COLA (w^2[n] + w^2[n + N/2] = 1)
  for (let i = 0; i < FFT_SIZE; i++) {
    sineWindow[i] = Math.sin((Math.PI * (i + 0.5)) / FFT_SIZE);
  }
})();

function fftInPlace(re: Float32Array, im: Float32Array, inverse: boolean): void {
  const n = FFT_SIZE;
  for (let i = 0; i < n; i++) {
    const j = bitRev[i];
    if (j > i) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let i = 0; i < n; i += size) {
      let k = 0;
      for (let j = i; j < i + half; j++) {
        const wr = cosTable[k];
        const wi = inverse ? -sinTable[k] : sinTable[k];
        const jh = j + half;
        const tre = re[jh] * wr - im[jh] * wi;
        const tim = re[jh] * wi + im[jh] * wr;
        re[jh] = re[j] - tre;
        im[jh] = im[j] - tim;
        re[j] += tre;
        im[j] += tim;
        k += step;
      }
    }
  }

  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

function quickMedian(arr: Float32Array, len: number): number {
  // Small insertion sort on scratch slice (len <= 15 is very fast)
  for (let i = 1; i < len; i++) {
    const val = arr[i];
    let j = i - 1;
    while (j >= 0 && arr[j] > val) {
      arr[j + 1] = arr[j];
      j--;
    }
    arr[j + 1] = val;
  }
  return arr[len >> 1];
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

export function extractPeaks(buffer: AudioBuffer, numBins = 960): Float32Array {
  const peaks = new Float32Array(numBins);
  const length = buffer.length;
  if (length === 0) return peaks;

  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const blockSize = Math.max(1, Math.floor(length / numBins));

  let maxVal = 0.0001;
  for (let i = 0; i < numBins; i++) {
    const start = i * blockSize;
    const end = Math.min(length, start + blockSize);
    const step = Math.max(1, Math.floor((end - start) / 48));
    let peak = 0;
    for (let j = start; j < end; j += step) {
      const v = Math.max(Math.abs(ch0[j]), Math.abs(ch1[j]));
      if (v > peak) peak = v;
    }
    peaks[i] = peak;
    if (peak > maxVal) maxVal = peak;
  }

  // Gentle dynamic compression so quiet details remain legible on canvas
  const invMax = 1 / Math.max(maxVal, 0.05);
  for (let i = 0; i < numBins; i++) {
    peaks[i] = Math.min(1, Math.pow(peaks[i] * invMax, 0.85));
  }
  return peaks;
}

export interface SeparateOptions {
  title: string;
  artist: string;
  sourceType: SeparatedTrack['sourceType'];
  sourceUrl?: string;
  thumbnailUrl?: string;
  onProgress?: (progress: SeparationProgress) => void;
  signal?: AbortSignal;
}

/**
 * Real browser-side STFT Spectral Stem Separator:
 * Combines Harmonic-Percussive Source Separation (HPSS), Mid/Side Stereo Centerness,
 * and Psychoacoustic Frequency Priors with Soft Wiener Masking so all 4 stems sum
 * cleanly back to the original mix with zero phase distortion.
 */
export async function separateAudioBuffer(
  sourceBuffer: AudioBuffer,
  audioCtx: BaseAudioContext,
  options: SeparateOptions
): Promise<SeparatedTrack> {
  const { onProgress, signal } = options;
  const sampleRate = sourceBuffer.sampleRate;
  const length = sourceBuffer.length;
  const numChannels = Math.min(2, sourceBuffer.numberOfChannels);

  const inL = sourceBuffer.getChannelData(0);
  const inR = numChannels > 1 ? sourceBuffer.getChannelData(1) : inL;

  onProgress?.({
    stage: 'analyzing',
    label: 'Analisi spettrale e campo stereo (STFT 2048)...',
    percent: 12,
  });

  // Pad length to cover all overlap-add frames cleanly
  const numFrames = Math.ceil((length + FFT_SIZE) / HOP_SIZE);
  const outLength = length;

  // Allocate output stereo buffers for each stem
  const stemIds: StemId[] = ['vocals', 'drums', 'bass', 'other'];
  const outBuffers: Record<StemId, AudioBuffer> = {
    vocals: audioCtx.createBuffer(2, outLength, sampleRate),
    drums: audioCtx.createBuffer(2, outLength, sampleRate),
    bass: audioCtx.createBuffer(2, outLength, sampleRate),
    other: audioCtx.createBuffer(2, outLength, sampleRate),
  };

  const outData: Record<StemId, [Float32Array, Float32Array]> = {
    vocals: [outBuffers.vocals.getChannelData(0), outBuffers.vocals.getChannelData(1)],
    drums: [outBuffers.drums.getChannelData(0), outBuffers.drums.getChannelData(1)],
    bass: [outBuffers.bass.getChannelData(0), outBuffers.bass.getChannelData(1)],
    other: [outBuffers.other.getChannelData(0), outBuffers.other.getChannelData(1)],
  };

  // Precompute frequency priors per FFT bin
  const binHz = sampleRate / FFT_SIZE;
  const bassPrior = new Float32Array(HALF_BINS);
  const vocalPrior = new Float32Array(HALF_BINS);
  const drumHiPrior = new Float32Array(HALF_BINS);
  const drumKickPrior = new Float32Array(HALF_BINS);

  for (let k = 0; k < HALF_BINS; k++) {
    const f = k * binHz;
    // Bass: strong below 190 Hz, smooth rolloff up to 300 Hz
    bassPrior[k] = sigmoid((210 - f) / 28) * sigmoid((f - 24) / 8);
    // Vocal formants: 185 Hz - 4.6 kHz with natural presence around 300 Hz - 3.4 kHz
    const vocalLow = sigmoid((f - 185) / 35);
    const vocalHigh = sigmoid((4600 - f) / 620);
    const vocalBoost = 1 + 0.35 * Math.exp(-Math.pow((f - 1500) / 1100, 2));
    vocalPrior[k] = vocalLow * vocalHigh * vocalBoost;
    // Kick punch transient region (45-160 Hz)
    drumKickPrior[k] = sigmoid((f - 40) / 12) * sigmoid((180 - f) / 30);
    // Hi-hat / cymbal transient brilliance (>4.2 kHz)
    drumHiPrior[k] = sigmoid((f - 4200) / 700);
  }

  // Rolling ring buffer of recent frames for causal-lookahead HPSS median filter
  const H_WIN = 9; // time median window (~200 ms)
  const H_HALF = H_WIN >> 1;
  const P_WIN = 11; // frequency median window (~240 Hz)
  const P_HALF = P_WIN >> 1;

  const ringMag = Array.from({ length: H_WIN }, () => new Float32Array(HALF_BINS));
  const ringLRe = Array.from({ length: H_WIN }, () => new Float32Array(HALF_BINS));
  const ringLIm = Array.from({ length: H_WIN }, () => new Float32Array(HALF_BINS));
  const ringRRe = Array.from({ length: H_WIN }, () => new Float32Array(HALF_BINS));
  const ringRIm = Array.from({ length: H_WIN }, () => new Float32Array(HALF_BINS));
  const ringCenter = Array.from({ length: H_WIN }, () => new Float32Array(HALF_BINS));

  // Scratch arrays for FFT & median sorting
  const reL = new Float32Array(FFT_SIZE);
  const imL = new Float32Array(FFT_SIZE);
  const reR = new Float32Array(FFT_SIZE);
  const imR = new Float32Array(FFT_SIZE);
  const synRe = new Float32Array(FFT_SIZE);
  const synIm = new Float32Array(FFT_SIZE);
  const medScratch = new Float32Array(16);

  const maskV = new Float32Array(HALF_BINS);
  const maskD = new Float32Array(HALF_BINS);
  const maskB = new Float32Array(HALF_BINS);
  const maskO = new Float32Array(HALF_BINS);

  const totalSteps = numFrames + H_HALF;
  const CHUNK_FRAMES = 75;

  const yieldToUI = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  for (let frameIdx = 0; frameIdx < totalSteps; frameIdx++) {
    if (signal?.aborted) {
      throw new DOMException('Separazione annullata', 'AbortError');
    }

    // 1. Analyze incoming frame into ring buffer slot
    const writeSlot = frameIdx % H_WIN;
    const sampleStart = frameIdx * HOP_SIZE - HOP_SIZE;

    if (frameIdx < numFrames) {
      for (let i = 0; i < FFT_SIZE; i++) {
        const idx = sampleStart + i;
        const w = sineWindow[i];
        if (idx >= 0 && idx < length) {
          reL[i] = inL[idx] * w;
          reR[i] = inR[idx] * w;
        } else {
          reL[i] = 0;
          reR[i] = 0;
        }
        imL[i] = 0;
        imR[i] = 0;
      }

      fftInPlace(reL, imL, false);
      fftInPlace(reR, imR, false);

      const magArr = ringMag[writeSlot];
      const lReArr = ringLRe[writeSlot];
      const lImArr = ringLIm[writeSlot];
      const rReArr = ringRRe[writeSlot];
      const rImArr = ringRIm[writeSlot];
      const cArr = ringCenter[writeSlot];

      for (let k = 0; k < HALF_BINS; k++) {
        const lr = reL[k];
        const li = imL[k];
        const rr = reR[k];
        const ri = imR[k];

        lReArr[k] = lr;
        lImArr[k] = li;
        rReArr[k] = rr;
        rImArr[k] = ri;

        const mRe = 0.5 * (lr + rr);
        const mIm = 0.5 * (li + ri);
        const sRe = 0.5 * (lr - rr);
        const sIm = 0.5 * (li - ri);

        const midPow = mRe * mRe + mIm * mIm;
        const sidePow = sRe * sRe + sIm * sIm;
        const totalPow = midPow + sidePow;

        magArr[k] = Math.sqrt(totalPow);
        // Stereo centerness [0..1] (if mono input, sidePow=0 -> centerness defaults moderately)
        cArr[k] =
          numChannels > 1
            ? midPow / (totalPow + 1e-10)
            : 0.65;
      }
    } else {
      ringMag[writeSlot].fill(0);
      ringLRe[writeSlot].fill(0);
      ringLIm[writeSlot].fill(0);
      ringRRe[writeSlot].fill(0);
      ringRIm[writeSlot].fill(0);
      ringCenter[writeSlot].fill(0.5);
    }

    // 2. Once ring buffer is primed, synthesize center frame (frameIdx - H_HALF)
    const outFrame = frameIdx - H_HALF;
    if (outFrame >= 0 && outFrame < numFrames) {
      const centerSlot = outFrame % H_WIN;
      const curMag = ringMag[centerSlot];
      const curCenter = ringCenter[centerSlot];
      const curLRe = ringLRe[centerSlot];
      const curLIm = ringLIm[centerSlot];
      const curRRe = ringRRe[centerSlot];
      const curRIm = ringRIm[centerSlot];

      // Compute soft Wiener masks for each frequency bin
      for (let k = 0; k < HALF_BINS; k++) {
        // Harmonic median across time
        for (let t = 0; t < H_WIN; t++) {
          medScratch[t] = ringMag[t][k];
        }
        const harm = quickMedian(medScratch, H_WIN);

        // Percussive median across frequency
        const kMin = Math.max(0, k - P_HALF);
        const kMax = Math.min(HALF_BINS - 1, k + P_HALF);
        const pLen = kMax - kMin + 1;
        for (let b = 0; b < pLen; b++) {
          medScratch[b] = curMag[kMin + b];
        }
        const perc = quickMedian(medScratch, pLen);

        const h2 = harm * harm;
        const p2 = perc * perc;
        const hpSum = h2 + p2 + 1e-12;
        const hMask = h2 / hpSum;
        const pMask = p2 / hpSum;

        const center = curCenter[k];
        const centerFocus = Math.pow(Math.max(0, (center - 0.35) / 0.65), 1.45);
        const sideFocus = Math.max(0, 1 - centerFocus);

        // Bass score: low frequency harmonic + sub center weight
        const sBass = bassPrior[k] * (0.78 * hMask + 0.22) * (0.45 + 0.55 * center);

        // Drums score: broadband percussive transients + kick transient + hi-hat transient
        const sDrums =
          pMask * (0.88 + 0.55 * drumKickPrior[k] + 0.45 * drumHiPrior[k]) +
          0.18 * drumKickPrior[k] * pMask;

        // Vocals score: mid-formant harmonic + strong stereo center focus
        const sVocals =
          vocalPrior[k] *
          hMask *
          (numChannels > 1 ? 0.14 + 1.05 * centerFocus : 0.72);

        // Other / Instruments score: stereo sides, upper harmonics, polyphonic pads/chords
        const sOther =
          hMask * (0.35 + 0.95 * sideFocus) * (1 - 0.65 * bassPrior[k]) +
          0.12 * (1 - pMask);

        // Power-sharpened Wiener normalization so sum(masks) === 1.0
        const wB = sBass * sBass;
        const wD = sDrums * sDrums;
        const wV = sVocals * sVocals;
        const wO = sOther * sOther;
        const norm = wB + wD + wV + wO + 1e-12;

        maskB[k] = wB / norm;
        maskD[k] = wD / norm;
        maskV[k] = wV / norm;
        maskO[k] = wO / norm;
      }

      const outSampleStart = outFrame * HOP_SIZE - HOP_SIZE;
      const masks: Record<StemId, Float32Array> = {
        vocals: maskV,
        drums: maskD,
        bass: maskB,
        other: maskO,
      };

      // Reconstruct both L and R channels for each stem via IFFT + overlap-add
      for (const id of stemIds) {
        const m = masks[id];
        const [destL, destR] = outData[id];

        // Left channel IFFT
        for (let k = 0; k < HALF_BINS; k++) {
          const mk = m[k];
          synRe[k] = curLRe[k] * mk;
          synIm[k] = curLIm[k] * mk;
        }
        for (let k = 1; k < HALF_BINS - 1; k++) {
          synRe[FFT_SIZE - k] = synRe[k];
          synIm[FFT_SIZE - k] = -synIm[k];
        }
        fftInPlace(synRe, synIm, true);
        for (let i = 0; i < FFT_SIZE; i++) {
          const idx = outSampleStart + i;
          if (idx >= 0 && idx < outLength) {
            destL[idx] += synRe[i] * sineWindow[i];
          }
        }

        // Right channel IFFT
        for (let k = 0; k < HALF_BINS; k++) {
          const mk = m[k];
          synRe[k] = curRRe[k] * mk;
          synIm[k] = curRIm[k] * mk;
        }
        for (let k = 1; k < HALF_BINS - 1; k++) {
          synRe[FFT_SIZE - k] = synRe[k];
          synIm[FFT_SIZE - k] = -synIm[k];
        }
        fftInPlace(synRe, synIm, true);
        for (let i = 0; i < FFT_SIZE; i++) {
          const idx = outSampleStart + i;
          if (idx >= 0 && idx < outLength) {
            destR[idx] += synRe[i] * sineWindow[i];
          }
        }
      }
    }

    if (frameIdx % CHUNK_FRAMES === 0) {
      const pct = Math.min(92, Math.round(15 + (frameIdx / totalSteps) * 77));
      onProgress?.({
        stage: 'separating',
        label:
          pct < 45
            ? 'Separazione armonica e percussiva (HPSS)...'
            : pct < 75
              ? 'Estrazione maschere spettrali voce, basso e strumenti...'
              : 'Ricostruzione tracce stereo ad alta precisione...',
        percent: pct,
      });
      await yieldToUI();
    }
  }

  onProgress?.({
    stage: 'finalizing',
    label: 'Generazione forme d’onda interattive...',
    percent: 96,
  });
  await yieldToUI();

  const peaks: Record<StemId, Float32Array> = {
    vocals: extractPeaks(outBuffers.vocals),
    drums: extractPeaks(outBuffers.drums),
    bass: extractPeaks(outBuffers.bass),
    other: extractPeaks(outBuffers.other),
  };
  const masterPeaks = extractPeaks(sourceBuffer);

  onProgress?.({
    stage: 'finalizing',
    label: 'Pronto nel mixer',
    percent: 100,
  });

  return {
    id: `track_${Date.now()}`,
    title: options.title,
    artist: options.artist,
    sourceType: options.sourceType,
    sourceUrl: options.sourceUrl,
    thumbnailUrl: options.thumbnailUrl,
    duration: sourceBuffer.duration,
    sampleRate,
    stems: outBuffers,
    peaks,
    masterPeaks,
  };
}
