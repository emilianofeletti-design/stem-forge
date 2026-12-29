import {
  SEPARATION_MODE_CONFIG,
  createInitialClickSettings,
  type SeparatedTrack,
  type SeparationMode,
  type SeparationProgress,
  type StemId,
} from '../types/audio';
import { detectBpmAndOffset, generateClickBuffer } from './clickTrack';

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
  mode: SeparationMode;
  sourceUrl?: string;
  thumbnailUrl?: string;
  onProgress?: (progress: SeparationProgress) => void;
  signal?: AbortSignal;
}

/**
 * Multi-Mode Browser STFT Spectral Stem Separator (4, 6, or 8 Stems):
 * 1. Primary 4-way HPSS + Mid/Side + Psychoacoustic Wiener soft-masking (Vocals, Drums, Bass, Other)
 * 2. Optional 6/8-stem harmonic decomposition of Other into Guitar, Piano/Keys, and Synth/Other
 *    using spectral peak tonality, temporal attack flux, L/R panning asymmetry, and frequency priors
 * 3. Optional 8-stem drum kit decomposition into Kick (sub punch + beater click), Snare/Tom (body + crack),
 *    and Hi-Hat/Cymbals (high metallic transients)
 * Because every sub-mask strictly sums to its parent mask, ALL active stems always sum back to
 * the exact original mix with zero phase distortion.
 */
export async function separateAudioBuffer(
  sourceBuffer: AudioBuffer,
  audioCtx: BaseAudioContext,
  options: SeparateOptions
): Promise<SeparatedTrack> {
  const { onProgress, signal, mode } = options;
  const activeStems = SEPARATION_MODE_CONFIG[mode].stems;
  const splitInstruments =
    mode === '6-stems' || mode === '8-stems' || mode === '10-stems';
  const splitDrums = mode === '8-stems' || mode === '10-stems';
  const splitGuitars = mode === '10-stems';

  const sampleRate = sourceBuffer.sampleRate;
  const length = sourceBuffer.length;
  const numChannels = Math.min(2, sourceBuffer.numberOfChannels);

  const inL = sourceBuffer.getChannelData(0);
  const inR = numChannels > 1 ? sourceBuffer.getChannelData(1) : inL;

  onProgress?.({
    stage: 'analyzing',
    label: `Analisi spettrale ${activeStems.length} stem (STFT 2048)...`,
    percent: 10,
  });

  const numFrames = Math.ceil((length + FFT_SIZE) / HOP_SIZE);
  const outLength = length;

  // Allocate stereo output buffers only for active stems in the chosen mode
  const outBuffers: Partial<Record<StemId, AudioBuffer>> = {};
  const outData: Partial<Record<StemId, [Float32Array, Float32Array]>> = {};
  const maskMap: Partial<Record<StemId, Float32Array>> = {};

  for (const id of activeStems) {
    const buf = audioCtx.createBuffer(2, outLength, sampleRate);
    outBuffers[id] = buf;
    outData[id] = [buf.getChannelData(0), buf.getChannelData(1)];
    maskMap[id] = new Float32Array(HALF_BINS);
  }

  // Precompute psychoacoustic frequency priors per FFT bin
  const binHz = sampleRate / FFT_SIZE;
  const bassPrior = new Float32Array(HALF_BINS);
  const vocalPrior = new Float32Array(HALF_BINS);
  const drumHiPrior = new Float32Array(HALF_BINS);
  const drumKickPrior = new Float32Array(HALF_BINS);

  // Drum kit sub-priors (8-stem mode)
  const kickSubPrior = new Float32Array(HALF_BINS);
  const kickClickPrior = new Float32Array(HALF_BINS);
  const snareBodyPrior = new Float32Array(HALF_BINS);
  const snareCrackPrior = new Float32Array(HALF_BINS);
  const hihatPrior = new Float32Array(HALF_BINS);

  // Instrument sub-priors (6, 8, and 10-stem modes)
  const guitarPrior = new Float32Array(HALF_BINS);
  const guitarRhythmPrior = new Float32Array(HALF_BINS);
  const guitarLeadPrior = new Float32Array(HALF_BINS);
  const pianoPrior = new Float32Array(HALF_BINS);
  const synthOtherPrior = new Float32Array(HALF_BINS);

  // Bin bounds for fast frame-level kick sub-energy tracking (40-135 Hz)
  const kickBinMin = Math.max(1, Math.floor(40 / binHz));
  const kickBinMax = Math.min(HALF_BINS - 1, Math.ceil(135 / binHz));

  for (let k = 0; k < HALF_BINS; k++) {
    const f = k * binHz;

    // 4-stem primary priors
    bassPrior[k] = sigmoid((210 - f) / 28) * sigmoid((f - 24) / 8);
    const vocalLow = sigmoid((f - 185) / 35);
    const vocalHigh = sigmoid((4600 - f) / 620);
    const vocalBoost = 1 + 0.35 * Math.exp(-Math.pow((f - 1500) / 1100, 2));
    vocalPrior[k] = vocalLow * vocalHigh * vocalBoost;
    drumKickPrior[k] = sigmoid((f - 40) / 12) * sigmoid((180 - f) / 30);
    drumHiPrior[k] = sigmoid((f - 4200) / 700);

    // Drum sub-kit priors
    kickSubPrior[k] = sigmoid((f - 28) / 9) * sigmoid((165 - f) / 22);
    kickClickPrior[k] = Math.exp(-Math.pow((f - 3100) / 950, 2));

    snareBodyPrior[k] = sigmoid((f - 135) / 20) * sigmoid((480 - f) / 75);
    snareCrackPrior[k] = sigmoid((f - 650) / 150) * sigmoid((4800 - f) / 650);

    hihatPrior[k] = sigmoid((f - 3600) / 520);

    // Instrument sub-priors
    guitarPrior[k] =
      sigmoid((f - 165) / 35) *
      sigmoid((5400 - f) / 750) *
      (0.75 + 0.5 * Math.exp(-Math.pow((f - 1850) / 1250, 2)));

    // Rhythm guitar body (140 Hz - 4.0 kHz chords & crunch) vs Lead/Solo presence (550 Hz - 5.6 kHz)
    guitarRhythmPrior[k] =
      0.55 +
      0.55 * sigmoid((3800 - f) / 650) * sigmoid((f - 140) / 30);
    guitarLeadPrior[k] =
      0.35 +
      0.9 *
        sigmoid((f - 520) / 140) *
        sigmoid((5600 - f) / 700) *
        (0.75 + 0.45 * Math.exp(-Math.pow((f - 2100) / 1150, 2)));

    // Piano & Keys: wide harmonic core 105 Hz - 4.2 kHz with warm lower-mid body (220-1200 Hz)
    pianoPrior[k] =
      sigmoid((f - 95) / 25) *
      sigmoid((4400 - f) / 680) *
      (0.8 + 0.45 * Math.exp(-Math.pow((f - 580) / 620, 2)));

    // Synth / Strings / Pads / Air
    synthOtherPrior[k] =
      0.38 +
      0.75 * sigmoid((f - 4200) / 800) +
      0.32 * Math.exp(-Math.pow((f - 280) / 180, 2));
  }

  // Rolling ring buffer of recent frames for HPSS median filter & temporal flux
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
  // Signed L/R Inter-Channel Level Difference in [-1 (Right), +1 (Left)]
  const ringPanSigned = Array.from({ length: H_WIN }, () => new Float32Array(HALF_BINS));

  const reL = new Float32Array(FFT_SIZE);
  const imL = new Float32Array(FFT_SIZE);
  const reR = new Float32Array(FFT_SIZE);
  const imR = new Float32Array(FFT_SIZE);
  const synRe = new Float32Array(FFT_SIZE);
  const synIm = new Float32Array(FFT_SIZE);
  const medScratch = new Float32Array(16);

  const totalSteps = numFrames + H_HALF;
  const CHUNK_FRAMES = splitGuitars ? 30 : splitDrums ? 40 : splitInstruments ? 55 : 75;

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
      const pSignedArr = ringPanSigned[writeSlot];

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
        cArr[k] = numChannels > 1 ? midPow / (totalPow + 1e-10) : 0.65;

        if (numChannels > 1) {
          const powL = lr * lr + li * li;
          const powR = rr * rr + ri * ri;
          pSignedArr[k] = (powL - powR) / (powL + powR + 1e-10);
        } else {
          pSignedArr[k] = 0;
        }
      }
    } else {
      ringMag[writeSlot].fill(0);
      ringLRe[writeSlot].fill(0);
      ringLIm[writeSlot].fill(0);
      ringRRe[writeSlot].fill(0);
      ringRIm[writeSlot].fill(0);
      ringCenter[writeSlot].fill(0.5);
      ringPanSigned[writeSlot].fill(0);
    }

    // 2. Synthesize center frame (frameIdx - H_HALF)
    const outFrame = frameIdx - H_HALF;
    if (outFrame >= 0 && outFrame < numFrames) {
      const centerSlot = outFrame % H_WIN;
      const prevSlot = (outFrame - 1 + H_WIN) % H_WIN;
      const curMag = ringMag[centerSlot];
      const prevMag = ringMag[prevSlot];
      const curCenter = ringCenter[centerSlot];
      const curPanSigned = ringPanSigned[centerSlot];
      const curLRe = ringLRe[centerSlot];
      const curLIm = ringLIm[centerSlot];
      const curRRe = ringRRe[centerSlot];
      const curRIm = ringRIm[centerSlot];

      // Frame-level kick transient activity (used in 8/10-stem mode to assign beater click cleanly)
      let kickSubActivity = 0;
      if (splitDrums) {
        let curKickE = 0;
        let prevKickE = 0;
        for (let k = kickBinMin; k <= kickBinMax; k++) {
          curKickE += curMag[k];
          prevKickE += prevMag[k];
        }
        const fluxRatio = curKickE / (prevKickE + curKickE * 0.35 + 1e-6);
        kickSubActivity = Math.max(0, Math.min(1, (fluxRatio - 0.65) * 1.4));
      }

      const mVocals = maskMap.vocals!;
      const mBass = maskMap.bass!;
      const mDrums = maskMap.drums;
      const mKick = maskMap.kick;
      const mSnare = maskMap.snare;
      const mHihat = maskMap.hihat;
      const mGuitar = maskMap.guitar;
      const mGuitarL = maskMap.guitarL;
      const mGuitarR = maskMap.guitarR;
      const mGuitarLead = maskMap.guitarLead;
      const mPiano = maskMap.piano;
      const mOther = maskMap.other!;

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

        // Primary 4-way scores
        const sBass = bassPrior[k] * (0.78 * hMask + 0.22) * (0.45 + 0.55 * center);
        const sDrums =
          pMask * (0.88 + 0.55 * drumKickPrior[k] + 0.45 * drumHiPrior[k]) +
          0.18 * drumKickPrior[k] * pMask;
        const sVocals =
          vocalPrior[k] *
          hMask *
          (numChannels > 1 ? 0.14 + 1.05 * centerFocus : 0.72);
        const sOther =
          hMask * (0.35 + 0.95 * sideFocus) * (1 - 0.65 * bassPrior[k]) +
          0.12 * (1 - pMask);

        const wB = sBass * sBass;
        const wD = sDrums * sDrums;
        const wV = sVocals * sVocals;
        const wO = sOther * sOther;
        const norm = wB + wD + wV + wO + 1e-12;

        const baseV = wV / norm;
        const baseD = wD / norm;
        const baseB = wB / norm;
        const baseO = wO / norm;

        mVocals[k] = baseV;
        mBass[k] = baseB;

        // Drum kit routing: either unified Drums or 3-way Kick / Snare & Tom / Hi-Hat & Cymbals
        if (splitDrums && mKick && mSnare && mHihat) {
          const sKick =
            kickSubPrior[k] * (0.65 + 0.55 * center) +
            0.35 * kickClickPrior[k] * kickSubActivity * center;
          const sSnare =
            (0.95 * snareBodyPrior[k] + 0.9 * snareCrackPrior[k]) *
            (0.55 + 0.45 * center);
          const sHihat = hihatPrior[k] * (0.72 + 0.55 * sideFocus);

          const wk = sKick * sKick;
          const ws = sSnare * sSnare;
          const wh = sHihat * sHihat;
          const dNorm = wk + ws + wh + 1e-12;

          mKick[k] = baseD * (wk / dNorm);
          mSnare[k] = baseD * (ws / dNorm);
          mHihat[k] = baseD * (wh / dNorm);
        } else if (mDrums) {
          mDrums[k] = baseD;
        }

        // Harmonic instruments routing: unified Other, 3-way (Guitar/Piano/Other), or 5-way (Guitar L/R/Lead + Piano + Other)
        if (splitInstruments && mPiano) {
          const mCur = curMag[k];
          const mPrev = prevMag[k];
          const flux = Math.abs(mCur - mPrev) / (mCur + mPrev + 1e-6);
          const sustain = 1 - flux;

          const kL = k > 1 ? k - 2 : 0;
          const kR = k < HALF_BINS - 2 ? k + 2 : HALF_BINS - 1;
          const localAvg =
            0.25 *
            (curMag[kL] +
              curMag[Math.max(0, k - 1)] +
              curMag[Math.min(HALF_BINS - 1, k + 1)] +
              curMag[kR]);
          const tonality = Math.min(1, mCur / (localAvg * 1.45 + 1e-6));
          const signedPan = curPanSigned[k];
          const panAsym = Math.abs(signedPan);

          const sGuitar =
            guitarPrior[k] *
            (0.45 + 0.65 * flux + 0.55 * panAsym + 0.25 * sideFocus);
          const sPiano =
            pianoPrior[k] *
            (0.42 + 0.72 * tonality + 0.35 * (1 - panAsym) + 0.22 * sustain);
          const sOtherSub =
            synthOtherPrior[k] *
            (0.4 + 0.65 * sustain + 0.45 * (1 - tonality) + 0.35 * sideFocus);

          const wg = sGuitar * sGuitar;
          const wp = sPiano * sPiano;
          const wo = sOtherSub * sOtherSub;
          const iNorm = wg + wp + wo + 1e-12;

          const baseG = baseO * (wg / iNorm);
          mPiano[k] = baseO * (wp / iNorm);
          mOther[k] = baseO * (wo / iNorm);

          if (splitGuitars && mGuitarL && mGuitarR && mGuitarLead) {
            // 3-way stereo azimuth + lead tonality guitar decomposition
            const leftWeight = Math.max(0, signedPan);
            const rightWeight = Math.max(0, -signedPan);
            const centerPan = Math.max(0, 1 - panAsym * 1.35);

            const sGtrL =
              (0.06 + 1.35 * Math.pow(leftWeight, 0.85)) * guitarRhythmPrior[k];
            const sGtrR =
              (0.06 + 1.35 * Math.pow(rightWeight, 0.85)) * guitarRhythmPrior[k];
            const sGtrLead =
              (0.12 + 0.95 * centerPan) *
              (0.45 + 0.75 * tonality) *
              guitarLeadPrior[k];

            const wGL = sGtrL * sGtrL;
            const wGR = sGtrR * sGtrR;
            const wGLead = sGtrLead * sGtrLead;
            const gNorm = wGL + wGR + wGLead + 1e-12;

            mGuitarL[k] = baseG * (wGL / gNorm);
            mGuitarR[k] = baseG * (wGR / gNorm);
            mGuitarLead[k] = baseG * (wGLead / gNorm);
          } else if (mGuitar) {
            mGuitar[k] = baseG;
          }
        } else {
          mOther[k] = baseO;
        }
      }

      const outSampleStart = outFrame * HOP_SIZE - HOP_SIZE;

      // Reconstruct both L and R channels for each active stem via IFFT + overlap-add
      for (const id of activeStems) {
        const m = maskMap[id]!;
        const [destL, destR] = outData[id]!;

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
      const pct = Math.min(92, Math.round(12 + (frameIdx / totalSteps) * 80));
      onProgress?.({
        stage: 'separating',
        label:
          pct < 42
            ? 'Separazione armonica e percussiva (HPSS)...'
            : pct < 74
              ? splitGuitars
                ? 'Estrazione 10 stem: Batteria divisa + 3 Chitarre (Ritmica L/R, Solista)...'
                : splitDrums
                  ? 'Estrazione 8 stem: Voce, Cassa, Rullante, Piatti, Basso, Chitarra, Piano...'
                  : splitInstruments
                    ? 'Estrazione 6 stem: Voce, Batteria, Basso, Chitarra, Piano, Synth...'
                    : 'Estrazione maschere spettrali voce, batteria, basso e strumenti...'
              : `Ricostruzione ${activeStems.length} tracce stereo ad alta precisione...`,
        percent: pct,
      });
      await yieldToUI();
    }
  }

  onProgress?.({
    stage: 'finalizing',
    label: 'Rilevamento BPM, griglia Click e forme d’onda...',
    percent: 96,
  });
  await yieldToUI();

  // Detect BPM & Beat-1 phase using isolated percussion stem when available for sharpest onset peaks
  const rhythmRef = outBuffers.drums ?? outBuffers.kick ?? sourceBuffer;
  const { bpm, beatOffset } = detectBpmAndOffset(rhythmRef);
  const initialClick = createInitialClickSettings(bpm, beatOffset);
  const clickBuffer = generateClickBuffer(
    audioCtx,
    sourceBuffer.duration,
    sampleRate,
    initialClick
  );

  const peaks: Partial<Record<StemId, Float32Array>> = {};
  for (const id of activeStems) {
    peaks[id] = extractPeaks(outBuffers[id]!);
  }
  const clickPeaks = extractPeaks(clickBuffer);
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
    bpm,
    beatOffset,
    mode,
    activeStems,
    stems: outBuffers,
    peaks,
    clickBuffer,
    clickPeaks,
    masterPeaks,
  };
}
