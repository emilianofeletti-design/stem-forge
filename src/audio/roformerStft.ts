/**
 * PyTorch-parity STFT & iSTFT for BS-RoFormer-SW 6-Stem ONNX inference.
 * Matches: torch.stft(audio, n_fft=2048, hop_length=512, win_length=2048,
 *                     window=torch.hann_window(2048, periodic=True),
 *                     center=True, normalized=False)
 * Reference contract: elicwhite/bs-roformer-web (MIT License).
 */

export const ROFORMER_N_FFT = 2048;
export const ROFORMER_HOP = 512;
export const ROFORMER_HALF_NFFT = ROFORMER_N_FFT >> 1; // 1024
export const ROFORMER_F = ROFORMER_HALF_NFFT + 1; // 1025
export const ROFORMER_CHUNK_SAMPLES = 176400; // 4.0 s @ 44.1 kHz
export const ROFORMER_T = Math.floor(ROFORMER_CHUNK_SAMPLES / ROFORMER_HOP) + 1; // 345

// Precomputed Radix-2 Cooley-Tukey FFT tables + periodic Hann window
const bitRev = new Uint32Array(ROFORMER_N_FFT);
const cosTable = new Float32Array(ROFORMER_N_FFT >> 1);
const sinTable = new Float32Array(ROFORMER_N_FFT >> 1);
const hannWindow = new Float32Array(ROFORMER_N_FFT);
const hannInvN = new Float32Array(ROFORMER_N_FFT);

const PADDED_LEN = (ROFORMER_T - 1) * ROFORMER_HOP + ROFORMER_N_FFT;
const invWindowSum = new Float32Array(PADDED_LEN);

(function initTables() {
  const n = ROFORMER_N_FFT;
  const bits = Math.log2(n);
  for (let i = 0; i < n; i++) {
    let rev = 0;
    let x = i;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }

  for (let i = 0; i < n >> 1; i++) {
    const angle = (-2 * Math.PI * i) / n;
    cosTable[i] = Math.cos(angle);
    sinTable[i] = Math.sin(angle);
  }

  const invN = 1 / n;
  for (let i = 0; i < n; i++) {
    // Periodic Hann window matching torch.hann_window(n, periodic=True)
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / n));
    hannWindow[i] = w;
    hannInvN[i] = w * invN;
  }

  const winSum = new Float32Array(PADDED_LEN);
  for (let t = 0; t < ROFORMER_T; t++) {
    const start = t * ROFORMER_HOP;
    for (let i = 0; i < n; i++) {
      winSum[start + i] += hannWindow[i] * hannWindow[i];
    }
  }
  for (let i = 0; i < PADDED_LEN; i++) {
    invWindowSum[i] = winSum[i] > 1e-8 ? 1 / winSum[i] : 0;
  }
})();

function fftForwardInPlace(re: Float32Array, im: Float32Array): void {
  const n = ROFORMER_N_FFT;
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
        const wi = sinTable[k];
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
}

function reflectIndex(i: number, len: number): number {
  if (i >= 0 && i < len) return i;
  if (len <= 1) return 0;
  const period = 2 * (len - 1);
  const m = ((i % period) + period) % period;
  return m < len ? m : period - m;
}

/**
 * Forward stereo STFT for a fixed 176,400-sample chunk.
 * Writes directly into pre-allocated planar `[2, F, T]` Float32Arrays:
 *   specReal[(c * F + k) * T + t], specImag[(c * F + k) * T + t]
 */
export function roformerStftStereo(
  chunkL: Float32Array,
  chunkR: Float32Array,
  specReal: Float32Array,
  specImag: Float32Array,
  scratchRe: Float32Array,
  scratchIm: Float32Array
): void {
  const channels = [chunkL, chunkR];
  const n = ROFORMER_N_FFT;
  const numSamples = ROFORMER_CHUNK_SAMPLES;
  const F = ROFORMER_F;
  const T = ROFORMER_T;

  for (let c = 0; c < 2; c++) {
    const src = channels[c];
    const chanBase = c * F * T;
    for (let t = 0; t < T; t++) {
      const frameStart = t * ROFORMER_HOP - ROFORMER_HALF_NFFT;
      for (let i = 0; i < n; i++) {
        const idx = reflectIndex(frameStart + i, numSamples);
        scratchRe[i] = src[idx] * hannWindow[i];
        scratchIm[i] = 0;
      }
      fftForwardInPlace(scratchRe, scratchIm);
      for (let k = 0; k < F; k++) {
        const outIdx = chanBase + k * T + t;
        specReal[outIdx] = scratchRe[k];
        specImag[outIdx] = scratchIm[k];
      }
    }
  }
}

/**
 * Inverse STFT for a single `(stem, channel)` slice from `[1, 6, 2, F, T]` ONNX outputs.
 * Uses iFFT(X) = Re(FFT(conj(X))) / N with Hermitian mirror reconstruction and exact COLA normalization.
 */
export function roformerIstftChannel(
  specReal: Float32Array,
  specImag: Float32Array,
  sliceOffset: number,
  outSamples: Float32Array,
  scratchRe: Float32Array,
  scratchIm: Float32Array,
  paddedScratch: Float32Array
): void {
  const n = ROFORMER_N_FFT;
  const F = ROFORMER_F;
  const T = ROFORMER_T;

  paddedScratch.fill(0);

  for (let t = 0; t < T; t++) {
    // DC and Nyquist bins (no negative mirror)
    scratchRe[0] = specReal[sliceOffset + t];
    scratchIm[0] = -specImag[sliceOffset + t];
    const nyqIdx = sliceOffset + (F - 1) * T + t;
    scratchRe[F - 1] = specReal[nyqIdx];
    scratchIm[F - 1] = -specImag[nyqIdx];

    for (let k = 1; k < F - 1; k++) {
      const idx = sliceOffset + k * T + t;
      const re = specReal[idx];
      const im = -specImag[idx];
      scratchRe[k] = re;
      scratchIm[k] = im;
      const mirror = n - k;
      scratchRe[mirror] = re;
      scratchIm[mirror] = -im;
    }

    fftForwardInPlace(scratchRe, scratchIm);

    const frameStart = t * ROFORMER_HOP;
    for (let i = 0; i < n; i++) {
      paddedScratch[frameStart + i] += scratchRe[i] * hannInvN[i];
    }
  }

  const pad = ROFORMER_HALF_NFFT;
  for (let i = 0; i < ROFORMER_CHUNK_SAMPLES; i++) {
    outSamples[i] = paddedScratch[pad + i] * invWindowSum[pad + i];
  }
}
