/**
 * Self-contained AudioWorkletProcessor for real-time stereo pitch shifting
 * without changing playback tempo (dual-grain Hann-windowed ring buffer).
 * Zero-latency transparent bypass when pitchRatio === 1.0.
 */

const PITCH_WORKLET_CODE = `
class StemForgePitchProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      {
        name: 'pitchRatio',
        defaultValue: 1.0,
        minValue: 0.5,
        maxValue: 2.0,
        automationRate: 'k-rate',
      },
    ];
  }

  constructor() {
    super();
    this.bufSize = 8192;
    this.bufMask = this.bufSize - 1;
    this.grainSize = 2048;
    this.bufL = new Float32Array(this.bufSize);
    this.bufR = new Float32Array(this.bufSize);
    this.writePos = 0;
    this.phase = 0;
    this.smoothRatio = 1.0;
  }

  readSample(buf, readIdx) {
    const i0 = Math.floor(readIdx) & this.bufMask;
    const i1 = (i0 + 1) & this.bufMask;
    const frac = readIdx - Math.floor(readIdx);
    return buf[i0] + frac * (buf[i1] - buf[i0]);
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !output || input.length === 0 || output.length === 0) {
      return true;
    }

    const inL = input[0];
    const inR = input.length > 1 ? input[1] : inL;
    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;
    const targetRatio = parameters.pitchRatio[0];
    const blockLen = outL.length;

    // Smooth ratio to prevent zipper clicks while dragging slider
    this.smoothRatio += (targetRatio - this.smoothRatio) * 0.25;
    if (Math.abs(this.smoothRatio - targetRatio) < 0.0002) {
      this.smoothRatio = targetRatio;
    }

    // Transparent zero-latency bypass at unity pitch
    if (Math.abs(this.smoothRatio - 1.0) < 0.0005) {
      for (let i = 0; i < blockLen; i++) {
        const sL = inL ? inL[i] : 0;
        const sR = inR ? inR[i] : sL;
        this.bufL[this.writePos] = sL;
        this.bufR[this.writePos] = sR;
        this.writePos = (this.writePos + 1) & this.bufMask;
        outL[i] = sL;
        if (outR) outR[i] = sR;
      }
      return true;
    }

    const phaseStep = (1.0 - this.smoothRatio) / this.grainSize;
    const twoPi = 6.283185307179586;

    for (let i = 0; i < blockLen; i++) {
      const sL = inL ? inL[i] : 0;
      const sR = inR ? inR[i] : sL;
      this.bufL[this.writePos] = sL;
      this.bufR[this.writePos] = sR;

      const pA = this.phase;
      let pB = pA + 0.5;
      if (pB >= 1.0) pB -= 1.0;

      const dA = pA * this.grainSize + 16;
      const dB = pB * this.grainSize + 16;

      // Raised-cosine Hann windows sum identically to 1.0 everywhere
      const wA = 0.5 * (1.0 - Math.cos(twoPi * pA));
      const wB = 0.5 * (1.0 - Math.cos(twoPi * pB));

      const rA = this.writePos - dA + this.bufSize;
      const rB = this.writePos - dB + this.bufSize;

      outL[i] = this.readSample(this.bufL, rA) * wA + this.readSample(this.bufL, rB) * wB;
      if (outR) {
        outR[i] = this.readSample(this.bufR, rA) * wA + this.readSample(this.bufR, rB) * wB;
      }

      this.phase += phaseStep;
      if (this.phase >= 1.0) this.phase -= 1.0;
      if (this.phase < 0.0) this.phase += 1.0;

      this.writePos = (this.writePos + 1) & this.bufMask;
    }

    return true;
  }
}

registerProcessor('stemforge-pitch-processor', StemForgePitchProcessor);
`;

let cachedWorkletUrl: string | null = null;

export function getPitchWorkletBlobUrl(): string {
  if (!cachedWorkletUrl) {
    const blob = new Blob([PITCH_WORKLET_CODE], { type: 'application/javascript' });
    cachedWorkletUrl = URL.createObjectURL(blob);
  }
  return cachedWorkletUrl;
}

export function semitonesAndCentsToRatio(semitones: number, cents: number): number {
  const totalCents = semitones * 100 + cents;
  return Math.pow(2, totalCents / 1200);
}

/**
 * Pure TypeScript fallback granular pitch-shifter for AudioBuffer
 * used during offline WAV export if OfflineAudioContext.audioWorklet is unavailable.
 */
export function pitchShiftAudioBufferFallback(
  buffer: AudioBuffer,
  ratio: number
): AudioBuffer {
  if (Math.abs(ratio - 1) < 0.0005) return buffer;

  const numChannels = buffer.numberOfChannels;
  const length = buffer.length;
  const out = new AudioBuffer({
    length,
    numberOfChannels: numChannels,
    sampleRate: buffer.sampleRate,
  });

  const bufSize = 8192;
  const bufMask = bufSize - 1;
  const grainSize = 2048;
  const phaseStep = (1 - ratio) / grainSize;
  const twoPi = Math.PI * 2;

  for (let ch = 0; ch < numChannels; ch++) {
    const src = buffer.getChannelData(ch);
    const dst = out.getChannelData(ch);
    const ring = new Float32Array(bufSize);
    let writePos = 0;
    let phase = 0;

    for (let i = 0; i < length; i++) {
      ring[writePos] = src[i];
      const pA = phase;
      const pB = pA + 0.5 >= 1 ? pA - 0.5 : pA + 0.5;
      const wA = 0.5 * (1 - Math.cos(twoPi * pA));
      const wB = 0.5 * (1 - Math.cos(twoPi * pB));

      const rA = writePos - (pA * grainSize + 16) + bufSize;
      const rB = writePos - (pB * grainSize + 16) + bufSize;

      const iA0 = Math.floor(rA) & bufMask;
      const sA = ring[iA0] + (rA - Math.floor(rA)) * (ring[(iA0 + 1) & bufMask] - ring[iA0]);

      const iB0 = Math.floor(rB) & bufMask;
      const sB = ring[iB0] + (rB - Math.floor(rB)) * (ring[(iB0 + 1) & bufMask] - ring[iB0]);

      dst[i] = sA * wA + sB * wB;

      phase += phaseStep;
      if (phase >= 1) phase -= 1;
      if (phase < 0) phase += 1;
      writePos = (writePos + 1) & bufMask;
    }
  }

  return out;
}
