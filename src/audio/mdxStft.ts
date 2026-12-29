/**
 * Exact PyTorch-parity mixed-radix STFT & iSTFT for UVR MDX-Net ONNX models.
 * Supports:
 *   - n_fft = 7680 (= 5 × 3 × 512)  → UVR-MDX-NET-Voc_FT, Kim_Vocal_2
 *   - n_fft = 5120 (= 5 × 1024)     → UVR-MDX-NET-Inst_HQ_4, UVR_MDX_NET_Inst_HQ_5_FT_Metal
 *
 * Matches `audio_separator/separator/uvr_lib_v5/tfc_tdf_v3.py`:
 *   torch.stft(x, n_fft, hop_length=1024, window=torch.hann_window(n_fft, periodic=True), center=True)
 *   - keeps first `dim_f` bins, zeroes bins 0..2
 *   - packs stereo complex bins as planar `[1, 4, dim_f, 256]` = [L_re, L_im, R_re, R_im]
 */

export interface MdxModelSpec {
  nFft: number;
  hop: number;
  dimF: number;
  dimT: number;
  compensate: number;
}

interface TwiddleTable {
  cos: Float32Array;
  sin: Float32Array;
}

interface Radix2Tables {
  n: number;
  bitRev: Uint32Array;
  cos: Float32Array;
  sin: Float32Array;
}

function makeRadix2Tables(n: number): Radix2Tables {
  const bits = Math.log2(n);
  const bitRev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let rev = 0;
    let x = i;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }
  const half = n >> 1;
  const cos = new Float32Array(half);
  const sin = new Float32Array(half);
  for (let i = 0; i < half; i++) {
    const angle = (-2 * Math.PI * i) / n;
    cos[i] = Math.cos(angle);
    sin[i] = Math.sin(angle);
  }
  return { n, bitRev, cos, sin };
}

function fftRadix2(re: Float32Array, im: Float32Array, tbl: Radix2Tables): void {
  const { n, bitRev, cos, sin } = tbl;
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
        const wr = cos[k];
        const wi = sin[k];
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

function makeTwiddle(n: number): TwiddleTable {
  const cos = new Float32Array(n);
  const sin = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const angle = (-2 * Math.PI * i) / n;
    cos[i] = Math.cos(angle);
    sin[i] = Math.sin(angle);
  }
  return { cos, sin };
}

// Precomputed constants for radix-3 and radix-5 DFT butterflies
const SIN_2PI_3 = Math.sin((2 * Math.PI) / 3); // 0.8660254037844386
const W5_1R = Math.cos((2 * Math.PI) / 5);
const W5_1I = -Math.sin((2 * Math.PI) / 5);
const W5_2R = Math.cos((4 * Math.PI) / 5);
const W5_2I = -Math.sin((4 * Math.PI) / 5);

const radix2_512 = makeRadix2Tables(512);
const radix2_1024 = makeRadix2Tables(1024);
const twiddle_1536 = makeTwiddle(1536);
const twiddle_5120 = makeTwiddle(5120);
const twiddle_7680 = makeTwiddle(7680);

// Scratch arrays for zero-allocation mixed-radix transforms
const sub512Re = [new Float32Array(512), new Float32Array(512), new Float32Array(512)];
const sub512Im = [new Float32Array(512), new Float32Array(512), new Float32Array(512)];
const sub1024Re = Array.from({ length: 5 }, () => new Float32Array(1024));
const sub1024Im = Array.from({ length: 5 }, () => new Float32Array(1024));
const sub1536Re = Array.from({ length: 5 }, () => new Float32Array(1536));
const sub1536Im = Array.from({ length: 5 }, () => new Float32Array(1536));

/**
 * Exact 1536-point FFT = 3 × 512 (DIT Cooley-Tukey).
 */
function fft1536(re: Float32Array, im: Float32Array): void {
  const M = 512;
  for (let m = 0; m < M; m++) {
    const i0 = 3 * m;
    sub512Re[0][m] = re[i0];
    sub512Im[0][m] = im[i0];
    sub512Re[1][m] = re[i0 + 1];
    sub512Im[1][m] = im[i0 + 1];
    sub512Re[2][m] = re[i0 + 2];
    sub512Im[2][m] = im[i0 + 2];
  }
  fftRadix2(sub512Re[0], sub512Im[0], radix2_512);
  fftRadix2(sub512Re[1], sub512Im[1], radix2_512);
  fftRadix2(sub512Re[2], sub512Im[2], radix2_512);

  const { cos, sin } = twiddle_1536;
  const r0 = sub512Re[0];
  const i0 = sub512Im[0];
  const r1 = sub512Re[1];
  const i1 = sub512Im[1];
  const r2 = sub512Re[2];
  const i2 = sub512Im[2];

  for (let j = 0; j < M; j++) {
    const aR = r0[j];
    const aI = i0[j];

    const c1 = cos[j];
    const s1 = sin[j];
    const bR = r1[j] * c1 - i1[j] * s1;
    const bI = r1[j] * s1 + i1[j] * c1;

    const c2 = cos[2 * j];
    const s2 = sin[2 * j];
    const dR = r2[j] * c2 - i2[j] * s2;
    const dI = r2[j] * s2 + i2[j] * c2;

    const t1R = bR + dR;
    const t1I = bI + dI;
    const t2R = (bR - dR) * SIN_2PI_3;
    const t2I = (bI - dI) * SIN_2PI_3;
    const mR = aR - 0.5 * t1R;
    const mI = aI - 0.5 * t1I;

    // q = 0
    re[j] = aR + t1R;
    im[j] = aI + t1I;
    // q = 1 (W_3^1 = -0.5 - i*sin(2pi/3), W_3^2 = -0.5 + i*sin(2pi/3))
    re[j + M] = mR + t2I;
    im[j + M] = mI - t2R;
    // q = 2
    re[j + 2 * M] = mR - t2I;
    im[j + 2 * M] = mI + t2R;
  }
}

/**
 * Combines 5 sub-FFTs of length M into a single FFT of length N = 5 * M.
 */
function combineRadix5(
  re: Float32Array,
  im: Float32Array,
  subRe: Float32Array[],
  subIm: Float32Array[],
  M: number,
  tw: TwiddleTable
): void {
  const { cos, sin } = tw;
  const r0 = subRe[0];
  const i0 = subIm[0];
  const r1 = subRe[1];
  const i1 = subIm[1];
  const r2 = subRe[2];
  const i2 = subIm[2];
  const r3 = subRe[3];
  const i3 = subIm[3];
  const r4 = subRe[4];
  const i4 = subIm[4];
  const M2 = 2 * M;
  const M3 = 3 * M;
  const M4 = 4 * M;

  for (let j = 0; j < M; j++) {
    const a0R = r0[j];
    const a0I = i0[j];

    const c1 = cos[j];
    const s1 = sin[j];
    const a1R = r1[j] * c1 - i1[j] * s1;
    const a1I = r1[j] * s1 + i1[j] * c1;

    const c2 = cos[2 * j];
    const s2 = sin[2 * j];
    const a2R = r2[j] * c2 - i2[j] * s2;
    const a2I = r2[j] * s2 + i2[j] * c2;

    const c3 = cos[3 * j];
    const s3 = sin[3 * j];
    const a3R = r3[j] * c3 - i3[j] * s3;
    const a3I = r3[j] * s3 + i3[j] * c3;

    const c4 = cos[4 * j];
    const s4 = sin[4 * j];
    const a4R = r4[j] * c4 - i4[j] * s4;
    const a4I = r4[j] * s4 + i4[j] * c4;

    const s14R = a1R + a4R;
    const s14I = a1I + a4I;
    const d14R = a1R - a4R;
    const d14I = a1I - a4I;

    const s23R = a2R + a3R;
    const s23I = a2I + a3I;
    const d23R = a2R - a3R;
    const d23I = a2I - a3I;

    // q = 0
    re[j] = a0R + s14R + s23R;
    im[j] = a0I + s14I + s23I;

    // q = 1, 4
    const p1R = a0R + W5_1R * s14R + W5_2R * s23R;
    const p1I = a0I + W5_1R * s14I + W5_2R * s23I;
    const q1R = W5_1I * d14R + W5_2I * d23R;
    const q1I = W5_1I * d14I + W5_2I * d23I;
    // Multiply (q1R + i*q1I) by i => (-q1I + i*q1R)
    re[j + M] = p1R - q1I;
    im[j + M] = p1I + q1R;
    re[j + M4] = p1R + q1I;
    im[j + M4] = p1I - q1R;

    // q = 2, 3
    const p2R = a0R + W5_2R * s14R + W5_1R * s23R;
    const p2I = a0I + W5_2R * s14I + W5_1R * s23I;
    const q2R = W5_2I * d14R - W5_1I * d23R;
    const q2I = W5_2I * d14I - W5_1I * d23I;
    re[j + M2] = p2R - q2I;
    im[j + M2] = p2I + q2R;
    re[j + M3] = p2R + q2I;
    im[j + M3] = p2I - q2R;
  }
}

export function mdxFftInPlace(re: Float32Array, im: Float32Array, nFft: number): void {
  if (nFft === 5120) {
    const M = 1024;
    for (let m = 0; m < M; m++) {
      const b = 5 * m;
      sub1024Re[0][m] = re[b];
      sub1024Im[0][m] = im[b];
      sub1024Re[1][m] = re[b + 1];
      sub1024Im[1][m] = im[b + 1];
      sub1024Re[2][m] = re[b + 2];
      sub1024Im[2][m] = im[b + 2];
      sub1024Re[3][m] = re[b + 3];
      sub1024Im[3][m] = im[b + 3];
      sub1024Re[4][m] = re[b + 4];
      sub1024Im[4][m] = im[b + 4];
    }
    for (let r = 0; r < 5; r++) {
      fftRadix2(sub1024Re[r], sub1024Im[r], radix2_1024);
    }
    combineRadix5(re, im, sub1024Re, sub1024Im, M, twiddle_5120);
  } else if (nFft === 7680) {
    const M = 1536;
    for (let m = 0; m < M; m++) {
      const b = 5 * m;
      sub1536Re[0][m] = re[b];
      sub1536Im[0][m] = im[b];
      sub1536Re[1][m] = re[b + 1];
      sub1536Im[1][m] = im[b + 1];
      sub1536Re[2][m] = re[b + 2];
      sub1536Im[2][m] = im[b + 2];
      sub1536Re[3][m] = re[b + 3];
      sub1536Im[3][m] = im[b + 3];
      sub1536Re[4][m] = re[b + 4];
      sub1536Im[4][m] = im[b + 4];
    }
    for (let r = 0; r < 5; r++) {
      fft1536(sub1536Re[r], sub1536Im[r]);
    }
    combineRadix5(re, im, sub1536Re, sub1536Im, M, twiddle_7680);
  } else {
    throw new Error(`Unsupported MDX n_fft: ${nFft}`);
  }
}

function reflectIndex(i: number, len: number): number {
  if (i >= 0 && i < len) return i;
  if (len <= 1) return 0;
  const period = 2 * (len - 1);
  const m = ((i % period) + period) % period;
  return m < len ? m : period - m;
}

export class MdxStftProcessor {
  readonly nFft: number;
  readonly hop: number;
  readonly dimF: number;
  readonly dimT: number;
  readonly halfNfft: number;
  readonly chunkSize: number;
  private readonly hann: Float32Array;
  private readonly hannInvN: Float32Array;
  private readonly paddedLen: number;
  private readonly invWindowSum: Float32Array;
  private readonly scratchRe: Float32Array;
  private readonly scratchIm: Float32Array;
  private readonly paddedOut: Float32Array;

  constructor(spec: MdxModelSpec) {
    this.nFft = spec.nFft;
    this.hop = spec.hop;
    this.dimF = spec.dimF;
    this.dimT = spec.dimT;
    this.halfNfft = spec.nFft >> 1;
    this.chunkSize = spec.hop * (spec.dimT - 1); // 1024 * 255 = 261,120

    this.hann = new Float32Array(this.nFft);
    this.hannInvN = new Float32Array(this.nFft);
    const invN = 1 / this.nFft;
    for (let i = 0; i < this.nFft; i++) {
      const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / this.nFft));
      this.hann[i] = w;
      this.hannInvN[i] = w * invN;
    }

    this.paddedLen = (this.dimT - 1) * this.hop + this.nFft;
    const winSum = new Float32Array(this.paddedLen);
    for (let t = 0; t < this.dimT; t++) {
      const start = t * this.hop;
      for (let i = 0; i < this.nFft; i++) {
        winSum[start + i] += this.hann[i] * this.hann[i];
      }
    }
    this.invWindowSum = new Float32Array(this.paddedLen);
    for (let i = 0; i < this.paddedLen; i++) {
      this.invWindowSum[i] = winSum[i] > 1e-8 ? 1 / winSum[i] : 0;
    }

    this.scratchRe = new Float32Array(this.nFft);
    this.scratchIm = new Float32Array(this.nFft);
    this.paddedOut = new Float32Array(this.paddedLen);
  }

  /**
   * Forward stereo STFT into planar `[1, 4, dimF, dimT]` tensor buffer:
   * plane 0 = L_re, plane 1 = L_im, plane 2 = R_re, plane 3 = R_im.
   * Zeroes bins 0..2 to match UVR `mdx_separator.py`.
   */
  forward(chunkL: Float32Array, chunkR: Float32Array, outSpec: Float32Array): void {
    const { nFft, hop, dimF, dimT, halfNfft, chunkSize, hann, scratchRe, scratchIm } =
      this;
    const planeStride = dimF * dimT;
    const channels = [chunkL, chunkR];

    for (let c = 0; c < 2; c++) {
      const src = channels[c];
      const baseRe = c * 2 * planeStride;
      const baseIm = baseRe + planeStride;

      for (let t = 0; t < dimT; t++) {
        const frameStart = t * hop - halfNfft;
        for (let i = 0; i < nFft; i++) {
          const idx = reflectIndex(frameStart + i, chunkSize);
          scratchRe[i] = src[idx] * hann[i];
          scratchIm[i] = 0;
        }
        mdxFftInPlace(scratchRe, scratchIm, nFft);

        // Zero bins 0, 1, 2 (matching UVR `spek[:, :, :3, :] *= 0`)
        for (let k = 0; k < 3; k++) {
          const outIdx = k * dimT + t;
          outSpec[baseRe + outIdx] = 0;
          outSpec[baseIm + outIdx] = 0;
        }
        for (let k = 3; k < dimF; k++) {
          const outIdx = k * dimT + t;
          outSpec[baseRe + outIdx] = scratchRe[k];
          outSpec[baseIm + outIdx] = scratchIm[k];
        }
      }
    }
  }

  /**
   * Inverse stereo STFT from planar `[1, 4, dimF, dimT]` tensor buffer into `(outL, outR)`.
   * Zero-pads missing upper bins `[dimF .. nFft/2]` back to full Hermitian spectrum.
   */
  inverse(spec: Float32Array, outL: Float32Array, outR: Float32Array): void {
    const {
      nFft,
      hop,
      dimF,
      dimT,
      halfNfft,
      chunkSize,
      hannInvN,
      invWindowSum,
      scratchRe,
      scratchIm,
      paddedOut,
    } = this;
    const planeStride = dimF * dimT;
    const outputs = [outL, outR];

    for (let c = 0; c < 2; c++) {
      const baseRe = c * 2 * planeStride;
      const baseIm = baseRe + planeStride;
      paddedOut.fill(0);

      for (let t = 0; t < dimT; t++) {
        scratchRe.fill(0);
        scratchIm.fill(0);

        // DC bin (real)
        scratchRe[0] = spec[baseRe + t];
        scratchIm[0] = -spec[baseIm + t];

        // Positive bins 1..dimF-1 with Hermitian negative mirrors
        for (let k = 1; k < dimF; k++) {
          const idx = k * dimT + t;
          const re = spec[baseRe + idx];
          const im = -spec[baseIm + idx];
          scratchRe[k] = re;
          scratchIm[k] = im;
          const mirror = nFft - k;
          scratchRe[mirror] = re;
          scratchIm[mirror] = -im;
        }

        mdxFftInPlace(scratchRe, scratchIm, nFft);

        const frameStart = t * hop;
        for (let i = 0; i < nFft; i++) {
          paddedOut[frameStart + i] += scratchRe[i] * hannInvN[i];
        }
      }

      const dst = outputs[c];
      for (let i = 0; i < chunkSize; i++) {
        dst[i] = paddedOut[halfNfft + i] * invWindowSum[halfNfft + i];
      }
    }
  }
}
