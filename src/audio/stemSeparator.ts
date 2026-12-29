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

// Fast s^2.5 Wiener sharpening for low cross-stem bleed without hard-masking harshness
function wienerPow(s: number): number {
  if (s <= 0) return 0;
  return s * s * Math.sqrt(s);
}

// Light 3-bin frequency smoothing [0.16, 0.68, 0.16] that preserves exact sum-to-1 across all stems
function smoothMaskInPlace(mask: Float32Array, scratch: Float32Array): void {
  const n = mask.length;
  if (n < 3) return;
  scratch[0] = 0.84 * mask[0] + 0.16 * mask[1];
  for (let k = 1; k < n - 1; k++) {
    scratch[k] = 0.16 * mask[k - 1] + 0.68 * mask[k] + 0.16 * mask[k + 1];
  }
  scratch[n - 1] = 0.16 * mask[n - 2] + 0.84 * mask[n - 1];
  mask.set(scratch);
}

function detectEffectiveStereo(inL: Float32Array, inR: Float32Array): boolean {
  if (inL === inR) return false;
  const len = inL.length;
  const step = Math.max(1, Math.floor(len / 2400));
  let midE = 0;
  let sideE = 0;
  for (let i = 0; i < len; i += step) {
    const m = 0.5 * (inL[i] + inR[i]);
    const s = 0.5 * (inL[i] - inR[i]);
    midE += m * m;
    sideE += s * s;
  }
  return sideE / (midE + sideE + 1e-12) > 0.005;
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
 * Multi-Mode Browser STFT Spatial & Spectral Stem Separator (4, 6, 8, or 10 Stems):
 * 1. Exact Complex Stereo Decomposition per FFT bin:
 *    Splits (L, R) losslessly into phantom Center C (in-phase & balanced via temporally smoothed
 *    coherence capped by min(|L|,|R|)) + Left Residual ResL = L - C + Right Residual ResR = R - C.
 * 2. Vocals strictly isolated from C with strict center-balance & harmonic-peakiness gating,
 *    preventing hard-panned, partially-panned, double-tracked, and distorted guitars from bleeding into Vocals.
 * 3. Full-range Guitar separation (95 Hz - 6.6 kHz) combining L/R channel residuals, crunch spectral
 *    density, and picking flux so electric/acoustic guitars stay out of Altri Strumenti & Piano,
 *    while cleanly splitting into Rhythm L, Rhythm R, and Lead/Solo in 10-stem mode.
 * 4. Every sub-mask for C, ResL, and ResR strictly sums to 1.0 (even after 3-bin anti-artifact smoothing),
 *    guaranteeing exact lossless reconstruction of the original stereo mix with zero phase distortion.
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
  const isStereo = numChannels > 1 && detectEffectiveStereo(inL, inR);

  onProgress?.({
    stage: 'analyzing',
    label: `Analisi spettrale e spaziale ${activeStems.length} stem (STFT 2048)...`,
    percent: 10,
  });

  const numFrames = Math.ceil((length + FFT_SIZE) / HOP_SIZE);
  const outLength = length;

  // Allocate stereo output buffers and separate C / ResL / ResR masks only for active stems
  const outBuffers: Partial<Record<StemId, AudioBuffer>> = {};
  const outData: Partial<Record<StemId, [Float32Array, Float32Array]>> = {};
  const maskCMap: Partial<Record<StemId, Float32Array>> = {};
  const maskLMap: Partial<Record<StemId, Float32Array>> = {};
  const maskRMap: Partial<Record<StemId, Float32Array>> = {};

  for (const id of activeStems) {
    const buf = audioCtx.createBuffer(2, outLength, sampleRate);
    outBuffers[id] = buf;
    outData[id] = [buf.getChannelData(0), buf.getChannelData(1)];
    maskCMap[id] = new Float32Array(HALF_BINS);
    maskLMap[id] = new Float32Array(HALF_BINS);
    maskRMap[id] = new Float32Array(HALF_BINS);
  }

  // Precompute psychoacoustic frequency priors per FFT bin
  const binHz = sampleRate / FFT_SIZE;
  const bassPrior = new Float32Array(HALF_BINS);
  const vocalPrior = new Float32Array(HALF_BINS);
  const drumHiPrior = new Float32Array(HALF_BINS);
  const drumKickPrior = new Float32Array(HALF_BINS);

  // Drum kit sub-priors (8 & 10-stem modes)
  const kickSubPrior = new Float32Array(HALF_BINS);
  const kickClickPrior = new Float32Array(HALF_BINS);
  const snareBodyPrior = new Float32Array(HALF_BINS);
  const snareCrackPrior = new Float32Array(HALF_BINS);
  const hihatPrior = new Float32Array(HALF_BINS);

  // Instrument sub-priors (6, 8, and 10-stem modes)
  const guitarBandPrior = new Float32Array(HALF_BINS);
  const guitarRhythmPrior = new Float32Array(HALF_BINS);
  const guitarLeadPrior = new Float32Array(HALF_BINS);
  const pianoPrior = new Float32Array(HALF_BINS);
  const airPrior = new Float32Array(HALF_BINS);
  const subPadPrior = new Float32Array(HALF_BINS);

  // Bin bounds for fast frame-level kick sub-energy tracking (40-135 Hz)
  const kickBinMin = Math.max(1, Math.floor(40 / binHz));
  const kickBinMax = Math.min(HALF_BINS - 1, Math.ceil(135 / binHz));

  for (let k = 0; k < HALF_BINS; k++) {
    const f = k * binHz;

    // Primary priors
    bassPrior[k] = sigmoid((200 - f) / 24) * sigmoid((f - 24) / 8);

    // Focused vocal formant band (185 Hz - 4.3 kHz, peaking around F1/F2 formants 450-2600 Hz)
    const vocalLow = sigmoid((f - 185) / 28);
    const vocalHigh = sigmoid((4300 - f) / 520);
    const vocalFormant = 0.85 + 0.45 * Math.exp(-Math.pow((f - 1450) / 1050, 2));
    vocalPrior[k] = vocalLow * vocalHigh * vocalFormant;

    drumKickPrior[k] = sigmoid((f - 38) / 11) * sigmoid((175 - f) / 28);
    drumHiPrior[k] = sigmoid((f - 4400) / 680);

    // Drum sub-kit priors
    kickSubPrior[k] = sigmoid((f - 28) / 9) * sigmoid((160 - f) / 20);
    kickClickPrior[k] = Math.exp(-Math.pow((f - 3100) / 950, 2));

    snareBodyPrior[k] = sigmoid((f - 135) / 20) * sigmoid((460 - f) / 70);
    snareCrackPrior[k] = sigmoid((f - 650) / 150) * sigmoid((4800 - f) / 650);

    hihatPrior[k] = sigmoid((f - 3800) / 520);

    // Full-range Guitar prior: covers low E2 power chords (95 Hz) up to pick/overdrive bite (6.6 kHz)
    guitarBandPrior[k] =
      sigmoid((f - 95) / 22) *
      sigmoid((6600 - f) / 850) *
      (0.85 + 0.5 * Math.exp(-Math.pow((f - 1650) / 1450, 2)));

    // Rhythm guitar body (95 Hz - 5.2 kHz power chords & crunch) vs Lead/Solo presence (500 Hz - 5.8 kHz)
    guitarRhythmPrior[k] =
      0.55 + 0.65 * sigmoid((5200 - f) / 750) * sigmoid((f - 95) / 24);
    guitarLeadPrior[k] =
      0.28 +
      1.0 *
        sigmoid((f - 480) / 130) *
        sigmoid((5800 - f) / 720) *
        (0.75 + 0.45 * Math.exp(-Math.pow((f - 2050) / 1150, 2)));

    // Piano & Keys: wide tonal core 95 Hz - 4.0 kHz with warm lower-mid body (180-1100 Hz)
    pianoPrior[k] =
      sigmoid((f - 92) / 22) *
      sigmoid((4100 - f) / 620) *
      (0.8 + 0.45 * Math.exp(-Math.pow((f - 540) / 560, 2)));

    // Synth Air/Shimmer (> 5.8 kHz) & Warm Low Pad Body (90 - 240 Hz)
    airPrior[k] = sigmoid((f - 5800) / 720);
    subPadPrior[k] = sigmoid((f - 75) / 20) * sigmoid((260 - f) / 45);
  }

  // Rolling ring buffer of recent frames for HPSS median filter & smoothed stereo coherence
  const H_WIN = 9; // time median window (~200 ms)
  const H_HALF = H_WIN >> 1;
  const P_WIN = 11; // frequency median window (~240 Hz)
  const P_HALF = P_WIN >> 1;

  const ringMag = Array.from({ length: H_WIN }, () => new Float32Array(HALF_BINS));
  const ringLRe = Array.from({ length: H_WIN }, () => new Float32Array(HALF_BINS));
  const ringLIm = Array.from({ length: H_WIN }, () => new Float32Array(HALF_BINS));
  const ringRRe = Array.from({ length: H_WIN }, () => new Float32Array(HALF_BINS));
  const ringRIm = Array.from({ length: H_WIN }, () => new Float32Array(HALF_BINS));
  const ringCoherence = Array.from({ length: H_WIN }, () => new Float32Array(HALF_BINS));
  const ringPanSigned = Array.from({ length: H_WIN }, () => new Float32Array(HALF_BINS));

  // Per-frame complex spatial buffers (C, ResL, ResR)
  const binCRe = new Float32Array(HALF_BINS);
  const binCIm = new Float32Array(HALF_BINS);
  const binResLRe = new Float32Array(HALF_BINS);
  const binResLIm = new Float32Array(HALF_BINS);
  const binResRRe = new Float32Array(HALF_BINS);
  const binResRIm = new Float32Array(HALF_BINS);

  const reL = new Float32Array(FFT_SIZE);
  const imL = new Float32Array(FFT_SIZE);
  const reR = new Float32Array(FFT_SIZE);
  const imR = new Float32Array(FFT_SIZE);
  const synRe = new Float32Array(FFT_SIZE);
  const synIm = new Float32Array(FFT_SIZE);
  const medScratch = new Float32Array(16);
  const smoothScratch = new Float32Array(HALF_BINS);

  const totalSteps = numFrames + H_HALF;
  const CHUNK_FRAMES = splitGuitars ? 28 : splitDrums ? 38 : splitInstruments ? 52 : 70;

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
      const cohArr = ringCoherence[writeSlot];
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

        const powL = lr * lr + li * li;
        const powR = rr * rr + ri * ri;
        const totalPow = 0.5 * (powL + powR);

        magArr[k] = Math.sqrt(totalPow);

        if (isStereo) {
          // True phase + amplitude phantom-center coherence in [0, 1]
          // = 1 for dead-center in-phase vocal; = 0 for hard-panned or uncorrelated double-tracked guitars
          const dot = lr * rr + li * ri;
          cohArr[k] = Math.max(0, (2 * dot) / (powL + powR + 1e-10));
          pSignedArr[k] = (powL - powR) / (powL + powR + 1e-10);
        } else {
          cohArr[k] = 1;
          pSignedArr[k] = 0;
        }
      }
    } else {
      ringMag[writeSlot].fill(0);
      ringLRe[writeSlot].fill(0);
      ringLIm[writeSlot].fill(0);
      ringRRe[writeSlot].fill(0);
      ringRIm[writeSlot].fill(0);
      ringCoherence[writeSlot].fill(0);
      ringPanSigned[writeSlot].fill(0);
    }

    // 2. Synthesize center frame (frameIdx - H_HALF)
    const outFrame = frameIdx - H_HALF;
    if (outFrame >= 0 && outFrame < numFrames) {
      const centerSlot = outFrame % H_WIN;
      const prevSlot = (outFrame - 1 + H_WIN) % H_WIN;
      const nextSlot = (outFrame + 1) % H_WIN;

      const curMag = ringMag[centerSlot];
      const prevMag = ringMag[prevSlot];
      const curCoh = ringCoherence[centerSlot];
      const prevCoh = ringCoherence[prevSlot];
      const nextCoh = ringCoherence[nextSlot];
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

      const mVocalsC = maskCMap.vocals!;
      const mVocalsL = maskLMap.vocals!;
      const mVocalsR = maskRMap.vocals!;
      const mBassC = maskCMap.bass!;
      const mBassL = maskLMap.bass!;
      const mBassR = maskRMap.bass!;

      const mDrumsC = maskCMap.drums;
      const mDrumsL = maskLMap.drums;
      const mDrumsR = maskRMap.drums;

      const mKickC = maskCMap.kick;
      const mKickL = maskLMap.kick;
      const mKickR = maskRMap.kick;
      const mSnareC = maskCMap.snare;
      const mSnareL = maskLMap.snare;
      const mSnareR = maskRMap.snare;
      const mHihatC = maskCMap.hihat;
      const mHihatL = maskLMap.hihat;
      const mHihatR = maskRMap.hihat;

      const mGuitarC = maskCMap.guitar;
      const mGuitarL_m = maskLMap.guitar;
      const mGuitarR_m = maskRMap.guitar;

      const mGtrLC = maskCMap.guitarL;
      const mGtrLL = maskLMap.guitarL;
      const mGtrLR = maskRMap.guitarL;

      const mGtrRC = maskCMap.guitarR;
      const mGtrRL = maskLMap.guitarR;
      const mGtrRR = maskRMap.guitarR;

      const mGtrLeadC = maskCMap.guitarLead;
      const mGtrLeadL = maskLMap.guitarLead;
      const mGtrLeadR = maskRMap.guitarLead;

      const mPianoC = maskCMap.piano;
      const mPianoL = maskLMap.piano;
      const mPianoR = maskRMap.piano;

      const mOtherC = maskCMap.other!;
      const mOtherL = maskLMap.other!;
      const mOtherR = maskRMap.other!;

      for (let k = 0; k < HALF_BINS; k++) {
        const lr = curLRe[k];
        const li = curLIm[k];
        const rr = curRRe[k];
        const ri = curRIm[k];

        // 3-frame temporally smoothed stereo coherence prevents frame-to-frame watery artifacts
        const coherence = isStereo
          ? 0.25 * prevCoh[k] + 0.5 * curCoh[k] + 0.25 * nextCoh[k]
          : 1.0;

        // Exact lossless stereo decomposition: L = C + ResL, R = C + ResR
        let cRe = lr;
        let cIm = li;
        let resLRe = 0;
        let resLIm = 0;
        let resRRe = 0;
        let resRIm = 0;

        if (isStereo) {
          const mRe = 0.5 * (lr + rr);
          const mIm = 0.5 * (li + ri);
          const magM = Math.hypot(mRe, mIm);
          const magL = Math.hypot(lr, li);
          const magR = Math.hypot(rr, ri);
          const minLR = magL < magR ? magL : magR;
          const cGain = magM > 1e-10 ? Math.min(coherence, minLR / magM) : 0;

          cRe = cGain * mRe;
          cIm = cGain * mIm;
          resLRe = lr - cRe;
          resLIm = li - cIm;
          resRRe = rr - cRe;
          resRIm = ri - cIm;
        }

        binCRe[k] = cRe;
        binCIm[k] = cIm;
        binResLRe[k] = resLRe;
        binResLIm[k] = resLIm;
        binResRRe[k] = resRRe;
        binResRIm[k] = resRIm;

        // Harmonic median across time (+ robust temporal modulation range for free from sorted scratch)
        for (let t = 0; t < H_WIN; t++) {
          medScratch[t] = ringMag[t][k];
        }
        const harm = quickMedian(medScratch, H_WIN);
        const tempRange = medScratch[H_WIN - 2] - medScratch[1];
        const tempMod = Math.min(1, tempRange / (harm * 1.35 + 1e-6));
        const padSmoothness = 1 - tempMod;

        // Percussive median across frequency (~240 Hz window)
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

        // Spectral peakiness & crunch density:
        // Crisp vocal/piano partials peak sharply above the 240 Hz local median;
        // Distorted / chordal electric guitars create dense broadband harmonic floors (low peakiness)
        const mCur = curMag[k];
        const mPrev = prevMag[k];
        const flux = Math.abs(mCur - mPrev) / (mCur + mPrev + 1e-6);
        const peakRatio = mCur / (perc + 1e-6);
        const peakiness = sigmoid((peakRatio - 1.55) * 1.5);
        const crunchDensity = hMask * (1 - peakiness);

        const signedPan = curPanSigned[k];
        const panAsym = Math.abs(signedPan);

        // =========================================================================
        // A) CENTER COMPONENT C ROUTING (strict sum-to-1)
        // =========================================================================
        const sBassC = bassPrior[k] * (0.82 * hMask + 0.18) * (0.55 + 0.45 * coherence);
        const sDrumsC =
          pMask * (0.95 + 0.65 * drumKickPrior[k] + 0.45 * drumHiPrior[k]);

        // Strict center balance & harmonic selectivity for Vocals (rejects panned & crunch guitars)
        const vocalCenterGate = isStereo
          ? Math.pow(Math.max(0, 1 - panAsym * 1.45), 2.2) *
            Math.pow(coherence, 1.35)
          : 0.68;
        const vocalTonality = 0.34 + 0.86 * peakiness + 0.25 * tempMod;
        const sVocalsC = vocalPrior[k] * hMask * vocalCenterGate * vocalTonality;

        const sInstC =
          hMask *
          (1 - 0.72 * bassPrior[k]) *
          (0.3 +
            0.95 * panAsym +
            0.78 * crunchDensity +
            0.35 * (1 - Math.min(1, vocalPrior[k] * 0.75)));

        const wBC = wienerPow(sBassC);
        const wDC = wienerPow(sDrumsC);
        const wVC = wienerPow(sVocalsC);
        const wIC = wienerPow(sInstC);
        const normC = wBC + wDC + wVC + wIC + 1e-12;

        const baseVC = wVC / normC;
        const baseDC = wDC / normC;
        const baseBC = wBC / normC;
        const baseIC = wIC / normC;

        mVocalsC[k] = baseVC;
        mBassC[k] = baseBC;

        // Center drums -> Kick / Snare & Tom / Hi-Hat
        if (splitDrums && mKickC && mSnareC && mHihatC) {
          const sKickC =
            kickSubPrior[k] * 1.2 + 0.38 * kickClickPrior[k] * kickSubActivity;
          const sSnareC =
            1.0 * snareBodyPrior[k] + 0.95 * snareCrackPrior[k];
          const sHihatC = hihatPrior[k] * 0.85;

          const wk = wienerPow(sKickC);
          const ws = wienerPow(sSnareC);
          const wh = wienerPow(sHihatC);
          const dNormC = wk + ws + wh + 1e-12;

          mKickC[k] = baseDC * (wk / dNormC);
          mSnareC[k] = baseDC * (ws / dNormC);
          mHihatC[k] = baseDC * (wh / dNormC);
        } else if (mDrumsC) {
          mDrumsC[k] = baseDC;
        }

        // Center instruments -> Guitar(s) / Piano / Other
        if (splitInstruments && mPianoC) {
          const sGuitarC =
            guitarBandPrior[k] *
            (0.32 + 1.05 * crunchDensity + 0.85 * panAsym + 0.65 * flux + 0.35 * tempMod);
          const sPianoC =
            pianoPrior[k] *
            (0.16 + 0.95 * peakiness * peakiness) *
            (0.45 + 0.55 * (1 - crunchDensity)) *
            (0.55 + 0.45 * (1 - panAsym));
          const padCueC = padSmoothness * padSmoothness * (1 - 0.7 * flux);
          const sOtherC =
            (0.08 + 1.1 * padCueC) * (0.55 + 0.85 * airPrior[k] + 0.45 * subPadPrior[k]) +
            0.9 * airPrior[k];

          const wgC = wienerPow(sGuitarC);
          const wpC = wienerPow(sPianoC);
          const woC = wienerPow(sOtherC);
          const iNormC = wgC + wpC + woC + 1e-12;

          const baseGC = baseIC * (wgC / iNormC);
          mPianoC[k] = baseIC * (wpC / iNormC);
          mOtherC[k] = baseIC * (woC / iNormC);

          if (splitGuitars && mGtrLC && mGtrRC && mGtrLeadC) {
            const leftLean = Math.max(0, signedPan);
            const rightLean = Math.max(0, -signedPan);
            const centerLean = Math.max(0, 1 - panAsym * 1.8);

            const sGLC = (0.04 + 1.35 * leftLean) * guitarRhythmPrior[k];
            const sGRC = (0.04 + 1.35 * rightLean) * guitarRhythmPrior[k];
            const sGLeadC =
              (0.18 + 1.05 * centerLean) *
              (0.55 + 0.65 * peakiness) *
              guitarLeadPrior[k];

            const wGL = wienerPow(sGLC);
            const wGR = wienerPow(sGRC);
            const wGLead = wienerPow(sGLeadC);
            const gNormC = wGL + wGR + wGLead + 1e-12;

            mGtrLC[k] = baseGC * (wGL / gNormC);
            mGtrRC[k] = baseGC * (wGR / gNormC);
            mGtrLeadC[k] = baseGC * (wGLead / gNormC);
          } else if (mGuitarC) {
            mGuitarC[k] = baseGC;
          }
        } else {
          mOtherC[k] = baseIC;
        }

        // =========================================================================
        // B) STEREO RESIDUALS ResL & ResR ROUTING (strict sum-to-1 per channel)
        //    Vocals receive 0% of ResL / ResR so panned & double-tracked guitars
        //    NEVER bleed into Vocals!
        // =========================================================================
        if (isStereo) {
          const resMagL = Math.hypot(resLRe, resLIm);
          const resMagR = Math.hypot(resRRe, resRIm);
          const resSum = resMagL + resMagR + 1e-10;
          const resAsym = Math.abs(resMagL - resMagR) / resSum;
          const stereoBalance = 1 - resAsym;
          const leftDominance = Math.max(0, (resMagL - resMagR) / resSum);
          const rightDominance = Math.max(0, (resMagR - resMagL) / resSum);

          // Vocals are dead-center: zero residual allocation
          mVocalsL[k] = 0;
          mVocalsR[k] = 0;

          // Shared stereo residual primary cues
          const sBassRes = bassPrior[k] * 0.55 * hMask * (0.45 + 0.55 * stereoBalance);
          const sDrumsRes =
            pMask * (0.95 + 0.78 * drumHiPrior[k] + 0.35 * snareCrackPrior[k]);
          const sInstRes = hMask * (1 - 0.52 * bassPrior[k]) + 0.1 * (1 - pMask);

          const wBR = wienerPow(sBassRes);
          const wDR = wienerPow(sDrumsRes);
          const wIR = wienerPow(sInstRes);
          const normRes = wBR + wDR + wIR + 1e-12;

          const baseBRes = wBR / normRes;
          const baseDRes = wDR / normRes;
          const baseIRes = wIR / normRes;

          mBassL[k] = baseBRes;
          mBassR[k] = baseBRes;

          // Stereo drum overheads / panned toms / hi-hat & cymbals
          if (splitDrums && mKickL && mKickR && mSnareL && mSnareR && mHihatL && mHihatR) {
            const sKickRes = kickSubPrior[k] * 0.55;
            const sSnareRes = 0.85 * snareBodyPrior[k] + 0.88 * snareCrackPrior[k];
            const sHihatRes = hihatPrior[k] * 1.35;

            const wk = wienerPow(sKickRes);
            const ws = wienerPow(sSnareRes);
            const wh = wienerPow(sHihatRes);
            const dNormR = wk + ws + wh + 1e-12;

            const fKick = baseDRes * (wk / dNormR);
            const fSnare = baseDRes * (ws / dNormR);
            const fHihat = baseDRes * (wh / dNormR);

            mKickL[k] = fKick;
            mKickR[k] = fKick;
            mSnareL[k] = fSnare;
            mSnareR[k] = fSnare;
            mHihatL[k] = fHihat;
            mHihatR[k] = fHihat;
          } else if (mDrumsL && mDrumsR) {
            mDrumsL[k] = baseDRes;
            mDrumsR[k] = baseDRes;
          }

          if (splitInstruments && mPianoL && mPianoR) {
            // Stereo Piano: crisp clean harmonic peaks + stereo balance + low distortion crunch
            const sPianoRes =
              pianoPrior[k] *
              (0.12 + 1.05 * peakiness * peakiness) *
              (0.35 + 0.75 * stereoBalance) *
              (0.42 + 0.58 * (1 - crunchDensity));

            // Stereo Other (Synth Pads / Strings / Ambient / Air): smooth sustain + low flux + balanced stereo
            const padCueRes =
              padSmoothness *
              padSmoothness *
              (1 - 0.75 * flux) *
              (0.32 + 0.85 * stereoBalance);
            const sOtherRes =
              (0.08 + 1.22 * padCueRes) * (0.85 + 0.55 * subPadPrior[k]) +
              1.25 * airPrior[k] * (0.55 + 0.45 * stereoBalance);

            const wpRes = wienerPow(sPianoRes);
            const woRes = wienerPow(sOtherRes);

            // LEFT RESIDUAL (ResL): strongly captures Left-panned & Left double-tracked guitars
            const sGuitarResL =
              guitarBandPrior[k] *
              (0.28 +
                1.25 * leftDominance +
                1.1 * crunchDensity +
                0.88 * flux +
                0.55 * tempMod);
            const wgResL = wienerPow(sGuitarResL);
            const iNormL = wgResL + wpRes + woRes + 1e-12;

            const baseGL = baseIRes * (wgResL / iNormL);
            mPianoL[k] = baseIRes * (wpRes / iNormL);
            mOtherL[k] = baseIRes * (woRes / iNormL);

            // RIGHT RESIDUAL (ResR): strongly captures Right-panned & Right double-tracked guitars
            const sGuitarResR =
              guitarBandPrior[k] *
              (0.28 +
                1.25 * rightDominance +
                1.1 * crunchDensity +
                0.88 * flux +
                0.55 * tempMod);
            const wgResR = wienerPow(sGuitarResR);
            const iNormR = wgResR + wpRes + woRes + 1e-12;

            const baseGR = baseIRes * (wgResR / iNormR);
            mPianoR[k] = baseIRes * (wpRes / iNormR);
            mOtherR[k] = baseIRes * (woRes / iNormR);

            if (
              splitGuitars &&
              mGtrLL &&
              mGtrLR &&
              mGtrRL &&
              mGtrRR &&
              mGtrLeadL &&
              mGtrLeadR
            ) {
              // In 10-stem mode: ResL routes cleanly to Guitar L (zero to Guitar R),
              // with high-tonality balanced upper-mid stereo lead delay routed to Guitar Lead.
              const sRhythmL = (0.65 + 1.15 * leftDominance + 0.55 * crunchDensity) * guitarRhythmPrior[k];
              const sLeadFromL =
                0.42 *
                Math.max(0, 1 - leftDominance * 2.0) *
                peakiness *
                guitarLeadPrior[k];
              const wRL = wienerPow(sRhythmL);
              const wLL = wienerPow(sLeadFromL);
              const normGL = wRL + wLL + 1e-12;

              mGtrLL[k] = baseGL * (wRL / normGL);
              mGtrRL[k] = 0;
              mGtrLeadL[k] = baseGL * (wLL / normGL);

              // Symmetrically, ResR routes cleanly to Guitar R (zero to Guitar L)
              const sRhythmR = (0.65 + 1.15 * rightDominance + 0.55 * crunchDensity) * guitarRhythmPrior[k];
              const sLeadFromR =
                0.42 *
                Math.max(0, 1 - rightDominance * 2.0) *
                peakiness *
                guitarLeadPrior[k];
              const wRR = wienerPow(sRhythmR);
              const wLR = wienerPow(sLeadFromR);
              const normGR = wRR + wLR + 1e-12;

              mGtrLR[k] = 0;
              mGtrRR[k] = baseGR * (wRR / normGR);
              mGtrLeadR[k] = baseGR * (wLR / normGR);
            } else if (mGuitarL_m && mGuitarR_m) {
              mGuitarL_m[k] = baseGL;
              mGuitarR_m[k] = baseGR;
            }
          } else {
            mOtherL[k] = baseIRes;
            mOtherR[k] = baseIRes;
          }
        }
      }

      // Smooth masks gently across 3 adjacent bins (preserves exact Σ m = 1.0, eliminates chirping)
      for (const id of activeStems) {
        smoothMaskInPlace(maskCMap[id]!, smoothScratch);
        if (isStereo) {
          smoothMaskInPlace(maskLMap[id]!, smoothScratch);
          smoothMaskInPlace(maskRMap[id]!, smoothScratch);
        }
      }

      const outSampleStart = outFrame * HOP_SIZE - HOP_SIZE;

      // Reconstruct both L and R channels for each active stem via IFFT + overlap-add
      for (const id of activeStems) {
        const mC = maskCMap[id]!;
        const mL = maskLMap[id]!;
        const mR = maskRMap[id]!;
        const [destL, destR] = outData[id]!;

        // Left channel IFFT: mC * C + mL * ResL
        for (let k = 0; k < HALF_BINS; k++) {
          const mc = mC[k];
          if (isStereo) {
            const ml = mL[k];
            synRe[k] = mc * binCRe[k] + ml * binResLRe[k];
            synIm[k] = mc * binCIm[k] + ml * binResLIm[k];
          } else {
            synRe[k] = mc * binCRe[k];
            synIm[k] = mc * binCIm[k];
          }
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

        // Right channel IFFT: mC * C + mR * ResR (or copy L directly for true mono)
        if (isStereo) {
          for (let k = 0; k < HALF_BINS; k++) {
            const mc = mC[k];
            const mr = mR[k];
            synRe[k] = mc * binCRe[k] + mr * binResRRe[k];
            synIm[k] = mc * binCIm[k] + mr * binResRIm[k];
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
        } else {
          for (let i = 0; i < FFT_SIZE; i++) {
            const idx = outSampleStart + i;
            if (idx >= 0 && idx < outLength) {
              destR[idx] += synRe[i] * sineWindow[i];
            }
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
            ? 'Separazione spaziale Centro/L/R e armonico-percussiva...'
            : pct < 74
              ? splitGuitars
                ? 'Estrazione 10 stem: Batteria divisa + 3 Chitarre (Ritmica L/R, Solista)...'
                : splitDrums
                  ? 'Estrazione 8 stem: Voce pulita, Cassa, Rullante, Piatti, Basso, Chitarra, Piano...'
                  : splitInstruments
                    ? 'Estrazione 6 stem: Voce pulita, Batteria, Basso, Chitarra, Piano, Synth...'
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
    engineUsed: 'fast',
    engineBackend: 'dsp',
    activeStems,
    stems: outBuffers,
    peaks,
    clickBuffer,
    clickPeaks,
    masterPeaks,
  };
}

/**
 * Dedicated Drum Kit Sub-Splitter (runs ONLY on an already-isolated neural Drums stem):
 * Splits neural Drums losslessly into Kick, Snare & Tom, and Hi-Hat & Cymbals.
 */
export async function splitDrumsStem(
  drumsBuffer: AudioBuffer,
  audioCtx: BaseAudioContext,
  signal?: AbortSignal
): Promise<{ kick: AudioBuffer; snare: AudioBuffer; hihat: AudioBuffer }> {
  const sampleRate = drumsBuffer.sampleRate;
  const length = drumsBuffer.length;
  const inL = drumsBuffer.getChannelData(0);
  const inR = drumsBuffer.numberOfChannels > 1 ? drumsBuffer.getChannelData(1) : inL;

  const kickBuf = audioCtx.createBuffer(2, length, sampleRate);
  const snareBuf = audioCtx.createBuffer(2, length, sampleRate);
  const hihatBuf = audioCtx.createBuffer(2, length, sampleRate);

  const kL = kickBuf.getChannelData(0);
  const kR = kickBuf.getChannelData(1);
  const sL = snareBuf.getChannelData(0);
  const sR = snareBuf.getChannelData(1);
  const hL = hihatBuf.getChannelData(0);
  const hR = hihatBuf.getChannelData(1);

  const binHz = sampleRate / FFT_SIZE;
  const kickSubPrior = new Float32Array(HALF_BINS);
  const kickClickPrior = new Float32Array(HALF_BINS);
  const snareBodyPrior = new Float32Array(HALF_BINS);
  const snareCrackPrior = new Float32Array(HALF_BINS);
  const hihatPrior = new Float32Array(HALF_BINS);

  const kickBinMin = Math.max(1, Math.floor(38 / binHz));
  const kickBinMax = Math.min(HALF_BINS - 1, Math.ceil(135 / binHz));

  for (let k = 0; k < HALF_BINS; k++) {
    const f = k * binHz;
    kickSubPrior[k] = sigmoid((f - 28) / 8) * sigmoid((155 - f) / 18);
    kickClickPrior[k] = Math.exp(-Math.pow((f - 3100) / 900, 2));
    snareBodyPrior[k] = sigmoid((f - 135) / 18) * sigmoid((480 - f) / 70);
    snareCrackPrior[k] = sigmoid((f - 620) / 140) * sigmoid((4800 - f) / 620);
    hihatPrior[k] = sigmoid((f - 3800) / 500);
  }

  const reL = new Float32Array(FFT_SIZE);
  const imL = new Float32Array(FFT_SIZE);
  const reR = new Float32Array(FFT_SIZE);
  const imR = new Float32Array(FFT_SIZE);
  const synRe = new Float32Array(FFT_SIZE);
  const synIm = new Float32Array(FFT_SIZE);
  const prevMag = new Float32Array(HALF_BINS);
  const curMag = new Float32Array(HALF_BINS);
  const mKick = new Float32Array(HALF_BINS);
  const mSnare = new Float32Array(HALF_BINS);
  const mHihat = new Float32Array(HALF_BINS);
  const smoothScratch = new Float32Array(HALF_BINS);

  const numFrames = Math.ceil((length + FFT_SIZE) / HOP_SIZE);
  const yieldToUI = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  for (let frameIdx = 0; frameIdx < numFrames; frameIdx++) {
    if (signal?.aborted) {
      throw new DOMException('Separazione annullata', 'AbortError');
    }
    const sampleStart = frameIdx * HOP_SIZE - HOP_SIZE;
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

    let curKickE = 0;
    let prevKickE = 0;
    for (let k = 0; k < HALF_BINS; k++) {
      const powL = reL[k] * reL[k] + imL[k] * imL[k];
      const powR = reR[k] * reR[k] + imR[k] * imR[k];
      curMag[k] = Math.sqrt(0.5 * (powL + powR));
      if (k >= kickBinMin && k <= kickBinMax) {
        curKickE += curMag[k];
        prevKickE += prevMag[k];
      }
    }
    const kickSubActivity = Math.max(
      0,
      Math.min(1, (curKickE / (prevKickE + curKickE * 0.35 + 1e-6) - 0.65) * 1.45)
    );

    for (let k = 0; k < HALF_BINS; k++) {
      const powL = reL[k] * reL[k] + imL[k] * imL[k];
      const powR = reR[k] * reR[k] + imR[k] * imR[k];
      const dot = reL[k] * reR[k] + imL[k] * imR[k];
      const coh = Math.max(0, (2 * dot) / (powL + powR + 1e-10));

      const sKick =
        kickSubPrior[k] * (0.75 + 0.55 * coh) +
        0.4 * kickClickPrior[k] * kickSubActivity * coh;
      const sSnare =
        (1.0 * snareBodyPrior[k] + 0.92 * snareCrackPrior[k]) * (0.65 + 0.35 * coh);
      const sHihat = hihatPrior[k] * (0.75 + 0.55 * (1 - coh));

      const wk = wienerPow(sKick);
      const ws = wienerPow(sSnare);
      const wh = wienerPow(sHihat);
      const norm = wk + ws + wh + 1e-12;
      mKick[k] = wk / norm;
      mSnare[k] = ws / norm;
      mHihat[k] = wh / norm;
      prevMag[k] = curMag[k];
    }

    smoothMaskInPlace(mKick, smoothScratch);
    smoothMaskInPlace(mSnare, smoothScratch);
    smoothMaskInPlace(mHihat, smoothScratch);

    const targets: Array<[Float32Array, Float32Array, Float32Array]> = [
      [mKick, kL, kR],
      [mSnare, sL, sR],
      [mHihat, hL, hR],
    ];

    for (const [m, destL, destR] of targets) {
      for (let k = 0; k < HALF_BINS; k++) {
        synRe[k] = reL[k] * m[k];
        synIm[k] = imL[k] * m[k];
      }
      for (let k = 1; k < HALF_BINS - 1; k++) {
        synRe[FFT_SIZE - k] = synRe[k];
        synIm[FFT_SIZE - k] = -synIm[k];
      }
      fftInPlace(synRe, synIm, true);
      for (let i = 0; i < FFT_SIZE; i++) {
        const idx = sampleStart + i;
        if (idx >= 0 && idx < length) destL[idx] += synRe[i] * sineWindow[i];
      }

      for (let k = 0; k < HALF_BINS; k++) {
        synRe[k] = reR[k] * m[k];
        synIm[k] = imR[k] * m[k];
      }
      for (let k = 1; k < HALF_BINS - 1; k++) {
        synRe[FFT_SIZE - k] = synRe[k];
        synIm[FFT_SIZE - k] = -synIm[k];
      }
      fftInPlace(synRe, synIm, true);
      for (let i = 0; i < FFT_SIZE; i++) {
        const idx = sampleStart + i;
        if (idx >= 0 && idx < length) destR[idx] += synRe[i] * sineWindow[i];
      }
    }

    if (frameIdx % 90 === 0) await yieldToUI();
  }

  return { kick: kickBuf, snare: snareBuf, hihat: hihatBuf };
}

/**
 * Dedicated 3-Guitar Spatial Sub-Splitter (runs ONLY on an already-isolated neural Guitar stem):
 * Uses exact complex stereo decomposition (L = C + ResL, R = C + ResR) so:
 * - Rhythm L captures Left-panned & Left double-tracked guitar takes (ResL + left-leaning C)
 * - Rhythm R captures Right-panned & Right double-tracked guitar takes (ResR + right-leaning C)
 * - Lead / Solo captures center guitar solos & high-tonality center melodies (center C)
 */
export async function splitGuitarStem(
  guitarBuffer: AudioBuffer,
  audioCtx: BaseAudioContext,
  signal?: AbortSignal
): Promise<{ guitarL: AudioBuffer; guitarR: AudioBuffer; guitarLead: AudioBuffer }> {
  const sampleRate = guitarBuffer.sampleRate;
  const length = guitarBuffer.length;
  const inL = guitarBuffer.getChannelData(0);
  const inR = guitarBuffer.numberOfChannels > 1 ? guitarBuffer.getChannelData(1) : inL;
  const isStereo = guitarBuffer.numberOfChannels > 1 && detectEffectiveStereo(inL, inR);

  const gtrLBuf = audioCtx.createBuffer(2, length, sampleRate);
  const gtrRBuf = audioCtx.createBuffer(2, length, sampleRate);
  const gtrLeadBuf = audioCtx.createBuffer(2, length, sampleRate);

  const oLL = gtrLBuf.getChannelData(0);
  const oLR = gtrLBuf.getChannelData(1);
  const oRL = gtrRBuf.getChannelData(0);
  const oRR = gtrRBuf.getChannelData(1);
  const oLeadL = gtrLeadBuf.getChannelData(0);
  const oLeadR = gtrLeadBuf.getChannelData(1);

  const binHz = sampleRate / FFT_SIZE;
  const rhythmPrior = new Float32Array(HALF_BINS);
  const leadPrior = new Float32Array(HALF_BINS);
  for (let k = 0; k < HALF_BINS; k++) {
    const f = k * binHz;
    rhythmPrior[k] = 0.55 + 0.65 * sigmoid((4800 - f) / 700) * sigmoid((f - 95) / 22);
    leadPrior[k] =
      0.3 +
      1.05 *
        sigmoid((f - 460) / 120) *
        sigmoid((5800 - f) / 720) *
        (0.75 + 0.45 * Math.exp(-Math.pow((f - 2050) / 1100, 2)));
  }

  const reL = new Float32Array(FFT_SIZE);
  const imL = new Float32Array(FFT_SIZE);
  const reR = new Float32Array(FFT_SIZE);
  const imR = new Float32Array(FFT_SIZE);
  const synRe = new Float32Array(FFT_SIZE);
  const synIm = new Float32Array(FFT_SIZE);

  const binCRe = new Float32Array(HALF_BINS);
  const binCIm = new Float32Array(HALF_BINS);
  const binResLRe = new Float32Array(HALF_BINS);
  const binResLIm = new Float32Array(HALF_BINS);
  const binResRRe = new Float32Array(HALF_BINS);
  const binResRIm = new Float32Array(HALF_BINS);

  const mLC = new Float32Array(HALF_BINS);
  const mRC = new Float32Array(HALF_BINS);
  const mLeadC = new Float32Array(HALF_BINS);
  const mLL = new Float32Array(HALF_BINS);
  const mLeadL = new Float32Array(HALF_BINS);
  const mRR = new Float32Array(HALF_BINS);
  const mLeadR = new Float32Array(HALF_BINS);
  const smoothScratch = new Float32Array(HALF_BINS);

  const numFrames = Math.ceil((length + FFT_SIZE) / HOP_SIZE);
  const yieldToUI = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  for (let frameIdx = 0; frameIdx < numFrames; frameIdx++) {
    if (signal?.aborted) {
      throw new DOMException('Separazione annullata', 'AbortError');
    }
    const sampleStart = frameIdx * HOP_SIZE - HOP_SIZE;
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

    for (let k = 0; k < HALF_BINS; k++) {
      const lr = reL[k];
      const li = imL[k];
      const rr = reR[k];
      const ri = imR[k];

      const powL = lr * lr + li * li;
      const powR = rr * rr + ri * ri;
      const signedPan = isStereo ? (powL - powR) / (powL + powR + 1e-10) : 0;
      const panAsym = Math.abs(signedPan);

      let cRe = lr;
      let cIm = li;
      let resLRe = 0;
      let resLIm = 0;
      let resRRe = 0;
      let resRIm = 0;

      if (isStereo) {
        const dot = lr * rr + li * ri;
        const coh = Math.max(0, (2 * dot) / (powL + powR + 1e-10));
        const mRe = 0.5 * (lr + rr);
        const mIm = 0.5 * (li + ri);
        const magM = Math.hypot(mRe, mIm);
        const minLR = Math.min(Math.sqrt(powL), Math.sqrt(powR));
        const cGain = magM > 1e-10 ? Math.min(coh, minLR / magM) : 0;

        cRe = cGain * mRe;
        cIm = cGain * mIm;
        resLRe = lr - cRe;
        resLIm = li - cIm;
        resRRe = rr - cRe;
        resRIm = ri - cIm;
      }

      binCRe[k] = cRe;
      binCIm[k] = cIm;
      binResLRe[k] = resLRe;
      binResLIm[k] = resLIm;
      binResRRe[k] = resRRe;
      binResRIm[k] = resRIm;

      // Center C -> mostly Guitar Lead (with off-center lean returning to L/R)
      const leftLean = Math.max(0, signedPan);
      const rightLean = Math.max(0, -signedPan);
      const centerLean = Math.max(0, 1 - panAsym * 1.75);

      const sLC = (0.04 + 1.4 * leftLean) * rhythmPrior[k];
      const sRC = (0.04 + 1.4 * rightLean) * rhythmPrior[k];
      const sLeadC = (0.2 + 1.15 * centerLean) * leadPrior[k];
      const wLC = wienerPow(sLC);
      const wRC = wienerPow(sRC);
      const wLeadC = wienerPow(sLeadC);
      const nC = wLC + wRC + wLeadC + 1e-12;
      mLC[k] = wLC / nC;
      mRC[k] = wRC / nC;
      mLeadC[k] = wLeadC / nC;

      if (isStereo) {
        const magResL = Math.hypot(resLRe, resLIm);
        const magResR = Math.hypot(resRRe, resRIm);
        const rSum = magResL + magResR + 1e-10;
        const leftDom = Math.max(0, (magResL - magResR) / rSum);
        const rightDom = Math.max(0, (magResR - magResL) / rSum);

        // ResL -> Guitar L (dominant) + tiny stereo lead delay
        const wRL = wienerPow((0.75 + 1.2 * leftDom) * rhythmPrior[k]);
        const wLL = wienerPow(0.28 * Math.max(0, 1 - leftDom * 2.2) * leadPrior[k]);
        mLL[k] = wRL / (wRL + wLL + 1e-12);
        mLeadL[k] = wLL / (wRL + wLL + 1e-12);

        // ResR -> Guitar R (dominant) + tiny stereo lead delay
        const wRR = wienerPow((0.75 + 1.2 * rightDom) * rhythmPrior[k]);
        const wLR = wienerPow(0.28 * Math.max(0, 1 - rightDom * 2.2) * leadPrior[k]);
        mRR[k] = wRR / (wRR + wLR + 1e-12);
        mLeadR[k] = wLR / (wRR + wLR + 1e-12);
      }
    }

    smoothMaskInPlace(mLC, smoothScratch);
    smoothMaskInPlace(mRC, smoothScratch);
    smoothMaskInPlace(mLeadC, smoothScratch);
    if (isStereo) {
      smoothMaskInPlace(mLL, smoothScratch);
      smoothMaskInPlace(mLeadL, smoothScratch);
      smoothMaskInPlace(mRR, smoothScratch);
      smoothMaskInPlace(mLeadR, smoothScratch);
    }

    const synthesizeChannel = (
      mC: Float32Array,
      mRes: Float32Array | null,
      resRe: Float32Array,
      resIm: Float32Array,
      dest: Float32Array
    ) => {
      for (let k = 0; k < HALF_BINS; k++) {
        const mc = mC[k];
        if (isStereo && mRes) {
          const mr = mRes[k];
          synRe[k] = mc * binCRe[k] + mr * resRe[k];
          synIm[k] = mc * binCIm[k] + mr * resIm[k];
        } else {
          synRe[k] = mc * binCRe[k];
          synIm[k] = mc * binCIm[k];
        }
      }
      for (let k = 1; k < HALF_BINS - 1; k++) {
        synRe[FFT_SIZE - k] = synRe[k];
        synIm[FFT_SIZE - k] = -synIm[k];
      }
      fftInPlace(synRe, synIm, true);
      for (let i = 0; i < FFT_SIZE; i++) {
        const idx = sampleStart + i;
        if (idx >= 0 && idx < length) dest[idx] += synRe[i] * sineWindow[i];
      }
    };

    // Guitar L: C*mLC + ResL*mLL on L, C*mLC on R
    synthesizeChannel(mLC, mLL, binResLRe, binResLIm, oLL);
    synthesizeChannel(mLC, null, binResRRe, binResRIm, oLR);

    // Guitar R: C*mRC on L, C*mRC + ResR*mRR on R
    synthesizeChannel(mRC, null, binResLRe, binResLIm, oRL);
    synthesizeChannel(mRC, mRR, binResRRe, binResRIm, oRR);

    // Guitar Lead: C*mLeadC + ResL*mLeadL on L, C*mLeadC + ResR*mLeadR on R
    synthesizeChannel(mLeadC, mLeadL, binResLRe, binResLIm, oLeadL);
    synthesizeChannel(mLeadC, mLeadR, binResRRe, binResRIm, oLeadR);

    if (frameIdx % 90 === 0) await yieldToUI();
  }

  return { guitarL: gtrLBuf, guitarR: gtrRBuf, guitarLead: gtrLeadBuf };
}

