import type {
  ClickSettings,
  CompressorSettings,
  ExportOptions,
  MasterEffectsState,
  Mp3Bitrate,
  ParametricEQ,
  SeparatedTrack,
  StemControlState,
  StemId,
  WavBitDepth,
} from '../types/audio';
import { createDefaultExportOptions } from '../types/audio';
import { applyBandToNode, applyCompressorToNodes } from './audioEngine';
import {
  pitchShiftAudioBufferFallback,
  semitonesAndCentsToRatio,
} from './pitchWorklet';
import { buildReverbImpulse } from './reverbIR';

function writeString(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

/**
 * Encodes a stereo AudioBuffer into a standard 16-bit or 24-bit PCM WAV Blob.
 */
export function encodeAudioBufferToWav(
  buffer: AudioBuffer,
  bitDepth: WavBitDepth = 16
): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const sampleRate = buffer.sampleRate;
  const numFrames = buffer.length;
  const bytesPerSample = bitDepth === 24 ? 3 : 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  const ch0 = buffer.getChannelData(0);
  const ch1 = numChannels > 1 ? buffer.getChannelData(1) : ch0;

  if (bitDepth === 24) {
    const out = new Uint8Array(arrayBuffer, 44, dataSize);
    let offset = 0;
    for (let i = 0; i < numFrames; i++) {
      const s0 = Math.max(-1, Math.min(1, ch0[i]));
      const v0 = s0 < 0 ? Math.round(s0 * 0x800000) : Math.round(s0 * 0x7fffff);
      out[offset++] = v0 & 0xff;
      out[offset++] = (v0 >> 8) & 0xff;
      out[offset++] = (v0 >> 16) & 0xff;

      if (numChannels > 1) {
        const s1 = Math.max(-1, Math.min(1, ch1[i]));
        const v1 = s1 < 0 ? Math.round(s1 * 0x800000) : Math.round(s1 * 0x7fffff);
        out[offset++] = v1 & 0xff;
        out[offset++] = (v1 >> 8) & 0xff;
        out[offset++] = (v1 >> 16) & 0xff;
      }
    }
    return new Blob([arrayBuffer], { type: 'audio/wav' });
  }

  // Fast 16-bit path on little-endian architectures (all modern x86/ARM browsers)
  const isLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  if (isLittleEndian) {
    const pcm = new Int16Array(arrayBuffer, 44, numFrames * numChannels);
    if (numChannels === 2) {
      for (let i = 0, p = 0; i < numFrames; i++, p += 2) {
        const s0 = ch0[i];
        pcm[p] =
          s0 <= -1
            ? -0x8000
            : s0 >= 1
              ? 0x7fff
              : s0 < 0
                ? (s0 * 0x8000) | 0
                : (s0 * 0x7fff) | 0;
        const s1 = ch1[i];
        pcm[p + 1] =
          s1 <= -1
            ? -0x8000
            : s1 >= 1
              ? 0x7fff
              : s1 < 0
                ? (s1 * 0x8000) | 0
                : (s1 * 0x7fff) | 0;
      }
    } else {
      for (let i = 0; i < numFrames; i++) {
        const s0 = ch0[i];
        pcm[i] =
          s0 <= -1
            ? -0x8000
            : s0 >= 1
              ? 0x7fff
              : s0 < 0
                ? (s0 * 0x8000) | 0
                : (s0 * 0x7fff) | 0;
      }
    }
  } else {
    let offset = 44;
    for (let i = 0; i < numFrames; i++) {
      const s0 = Math.max(-1, Math.min(1, ch0[i]));
      view.setInt16(offset, s0 < 0 ? s0 * 0x8000 : s0 * 0x7fff, true);
      offset += 2;

      if (numChannels > 1) {
        const s1 = Math.max(-1, Math.min(1, ch1[i]));
        view.setInt16(offset, s1 < 0 ? s1 * 0x8000 : s1 * 0x7fff, true);
        offset += 2;
      }
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

const VALID_MP3_RATES = new Set([16000, 22050, 24000, 32000, 44100, 48000]);

function resolveTargetSampleRate(
  sourceRate: number,
  options: ExportOptions
): number {
  let rate = options.sampleRate === 'source' ? sourceRate : options.sampleRate;
  if (options.format === 'mp3' && !VALID_MP3_RATES.has(rate)) {
    rate = rate >= 48000 ? 48000 : 44100;
  }
  return rate;
}

async function resampleAudioBuffer(
  buffer: AudioBuffer,
  targetRate: number
): Promise<AudioBuffer> {
  if (buffer.sampleRate === targetRate) return buffer;
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const targetLength = Math.max(1, Math.ceil(buffer.duration * targetRate));
  const off = new OfflineAudioContext(numChannels, targetLength, targetRate);
  const src = off.createBufferSource();
  src.buffer = buffer;
  src.connect(off.destination);
  src.start(0);
  return off.startRendering();
}

/**
 * Peak-normalizes a buffer in-place to targetPeak (-0.5 dBFS ≈ 0.944) to avoid inter-sample clipping.
 */
function normalizeAudioBufferInPlace(buffer: AudioBuffer, targetPeak = 0.944): void {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  let maxAbs = 0;
  for (let c = 0; c < numChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > maxAbs) maxAbs = a;
    }
  }
  if (maxAbs < 1e-5 || Math.abs(maxAbs - targetPeak) < 1e-3) return;
  const scale = targetPeak / maxAbs;
  for (let c = 0; c < numChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      data[i] = Math.max(-1, Math.min(1, data[i] * scale));
    }
  }
}

function cloneAudioBufferForProcessing(buffer: AudioBuffer): AudioBuffer {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const off = new OfflineAudioContext(numChannels, buffer.length, buffer.sampleRate);
  const copy = off.createBuffer(numChannels, buffer.length, buffer.sampleRate);
  for (let c = 0; c < numChannels; c++) {
    copy.copyToChannel(buffer.getChannelData(c), c);
  }
  return copy;
}

function floatToInt16Chunk(
  input: Float32Array,
  start: number,
  length: number,
  out: Int16Array
): Int16Array {
  const slice = out.length === length ? out : out.subarray(0, length);
  for (let i = 0; i < length; i++) {
    const s = input[start + i];
    slice[i] =
      s <= -1
        ? -0x8000
        : s >= 1
          ? 0x7fff
          : s < 0
            ? (s * 0x8000) | 0
            : (s * 0x7fff) | 0;
  }
  return slice;
}

/**
 * Encodes an AudioBuffer into an MP3 Blob client-side using @breezystack/lamejs (faster than realtime).
 */
export async function encodeAudioBufferToMp3(
  buffer: AudioBuffer,
  kbps: Mp3Bitrate = 320
): Promise<Blob> {
  const safeBuffer = VALID_MP3_RATES.has(buffer.sampleRate)
    ? buffer
    : await resampleAudioBuffer(buffer, buffer.sampleRate >= 48000 ? 48000 : 44100);

  const { Mp3Encoder } = await import('@breezystack/lamejs');
  const numChannels = Math.min(2, safeBuffer.numberOfChannels);
  const encoder = new Mp3Encoder(numChannels, safeBuffer.sampleRate, kbps);

  const ch0 = safeBuffer.getChannelData(0);
  const ch1 = numChannels > 1 ? safeBuffer.getChannelData(1) : null;
  const totalSamples = safeBuffer.length;
  const blockSize = 1152;
  const leftBuf = new Int16Array(blockSize);
  const rightBuf = ch1 ? new Int16Array(blockSize) : null;

  const mp3Chunks: BlobPart[] = [];
  let frameCounter = 0;

  for (let i = 0; i < totalSamples; i += blockSize) {
    const len = Math.min(blockSize, totalSamples - i);
    const leftChunk = floatToInt16Chunk(ch0, i, len, leftBuf);
    const encoded =
      ch1 && rightBuf
        ? encoder.encodeBuffer(leftChunk, floatToInt16Chunk(ch1, i, len, rightBuf))
        : encoder.encodeBuffer(leftChunk);

    if (encoded.length > 0) {
      mp3Chunks.push(new Uint8Array(encoded));
    }

    // Yield periodically so the UI spinner remains smooth on long tracks
    frameCounter += 1;
    if (frameCounter % 350 === 0) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    }
  }

  const flushed = encoder.flush();
  if (flushed.length > 0) {
    mp3Chunks.push(new Uint8Array(flushed));
  }

  return new Blob(mp3Chunks, { type: 'audio/mpeg' });
}

async function encodeAndDownloadBuffer(
  buffer: AudioBuffer,
  filenameBase: string,
  options: ExportOptions,
  isOwnedBuffer: boolean
): Promise<void> {
  const targetRate = resolveTargetSampleRate(buffer.sampleRate, options);
  let working = buffer;
  let owned = isOwnedBuffer;

  if (working.sampleRate !== targetRate) {
    working = await resampleAudioBuffer(working, targetRate);
    owned = true;
  }

  if (options.normalize) {
    if (!owned) {
      working = cloneAudioBufferForProcessing(working);
    }
    normalizeAudioBufferInPlace(working, 0.944);
  }

  if (options.format === 'mp3') {
    const blob = await encodeAudioBufferToMp3(working, options.mp3Bitrate);
    triggerBlobDownload(blob, `${filenameBase}.mp3`);
  } else {
    const blob = encodeAudioBufferToWav(working, options.wavBitDepth);
    triggerBlobDownload(blob, `${filenameBase}.wav`);
  }
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'traccia'
  );
}

function buildOfflineEqChain(
  off: OfflineAudioContext,
  eq: ParametricEQ,
  applyFx: boolean
): { input: AudioNode; output: AudioNode } {
  const nodes: BiquadFilterNode[] = eq.bands.map((band) => {
    const node = off.createBiquadFilter();
    applyBandToNode(node, band, applyFx && eq.enabled);
    return node;
  });

  for (let i = 0; i < nodes.length - 1; i++) {
    nodes[i].connect(nodes[i + 1]);
  }
  return { input: nodes[0], output: nodes[nodes.length - 1] };
}

function buildOfflineCompressorChain(
  off: OfflineAudioContext,
  comp: CompressorSettings,
  applyFx: boolean
): { input: AudioNode; output: AudioNode } {
  const node = off.createDynamicsCompressor();
  const makeup = off.createGain();
  applyCompressorToNodes(node, makeup, { ...comp, enabled: applyFx && comp.enabled });
  node.connect(makeup);
  return { input: node, output: makeup };
}

/**
 * Mixes a stereo Click AudioBuffer cleanly into a target AudioBuffer with pan & gain,
 * resampled at effectiveSpeed so the click stays crisp & un-pitched even after tempo-preserved pitch shifting.
 */
function mixClickIntoBuffer(
  target: AudioBuffer,
  clickBuf: AudioBuffer,
  effectiveSpeed: number,
  volume: number,
  pan: number
): void {
  const tL = target.getChannelData(0);
  const tR = target.numberOfChannels > 1 ? target.getChannelData(1) : tL;
  const cL = clickBuf.getChannelData(0);
  const cR = clickBuf.numberOfChannels > 1 ? clickBuf.getChannelData(1) : cL;

  // Constant-power stereo pan law matching Web Audio StereoPannerNode
  const x = (Math.max(-1, Math.min(1, pan)) + 1) * 0.5;
  const gainL = Math.cos(x * Math.PI * 0.5) * volume;
  const gainR = Math.sin(x * Math.PI * 0.5) * volume;

  const rateScale = clickBuf.sampleRate / target.sampleRate;
  const step = effectiveSpeed * rateScale;
  const cLen = clickBuf.length;
  const maxOut = Math.min(target.length, Math.floor((cLen - 1) / step));

  for (let i = 0; i < maxOut; i++) {
    const srcPos = i * step;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const sL = cL[idx] + (cL[idx + 1] - cL[idx]) * frac;
    const sR = cR[idx] + (cR[idx + 1] - cR[idx]) * frac;
    tL[i] = Math.max(-1, Math.min(1, tL[i] + sL * gainL));
    if (tR !== tL) {
      tR[i] = Math.max(-1, Math.min(1, tR[i] + sR * gainR));
    }
  }
}

/**
 * Renders a single stem, the Click Track, or the full custom mix (with active Click if enabled)
 * using OfflineAudioContext and exports to MP3 (default) or WAV (16/24-bit PCM).
 */
export async function renderAndDownloadAudio(params: {
  track: SeparatedTrack;
  stemControls: Record<StemId, StemControlState>;
  masterFx: MasterEffectsState;
  clickSettings: ClickSettings;
  clickBuffer: AudioBuffer | null;
  mode: 'mix' | 'click' | StemId;
  exportOptions?: ExportOptions;
}): Promise<void> {
  const {
    track,
    stemControls,
    masterFx,
    clickSettings,
    clickBuffer,
    mode,
  } = params;
  const options = params.exportOptions ?? createDefaultExportOptions();
  const { includeFx } = options;
  const baseSlug = slugify(track.title);
  const sampleRate = resolveTargetSampleRate(track.sampleRate, options);

  // Export standalone Click Track
  if (mode === 'click') {
    if (!clickBuffer) {
      throw new Error('Genera prima la traccia Click dalla batteria.');
    }
    const modeTag = clickSettings.followDrums ? 'live_' : '';
    const fileBase = `${baseSlug}_click_${modeTag}${clickSettings.bpm}bpm`;

    if (!includeFx) {
      await encodeAndDownloadBuffer(clickBuffer, fileBase, options, false);
      return;
    }

    const pitchRatio = semitonesAndCentsToRatio(
      masterFx.pitchSemitones,
      masterFx.pitchCents
    );
    const useVarispeed =
      Math.abs(pitchRatio - 1) > 0.0005 && !masterFx.pitchPreserveTempo;
    const effectiveSpeed = useVarispeed
      ? masterFx.playbackRate * pitchRatio
      : masterFx.playbackRate;
    const totalSamples = Math.max(
      1,
      Math.ceil((track.duration / effectiveSpeed) * sampleRate)
    );

    const off = new OfflineAudioContext(2, totalSamples, sampleRate);
    const src = off.createBufferSource();
    src.buffer = clickBuffer;
    src.playbackRate.value = effectiveSpeed;

    const panner = off.createStereoPanner();
    panner.pan.value = clickSettings.pan;

    const gain = off.createGain();
    gain.gain.value = Math.max(0.25, clickSettings.volume);

    src.connect(panner);
    panner.connect(gain);
    gain.connect(off.destination);
    src.start(0);

    const renderedClick = await off.startRendering();
    await encodeAndDownloadBuffer(renderedClick, fileBase, options, true);
    return;
  }

  // Dry single stem export
  if (mode !== 'mix' && !includeFx) {
    const buf = track.stems[mode];
    if (!buf) return;
    await encodeAndDownloadBuffer(buf, `${baseSlug}_${mode}_dry`, options, false);
    return;
  }

  const tailSeconds =
    includeFx && masterFx.reverb.enabled ? Math.min(2.5, masterFx.reverb.decay * 0.6) : 0;
  const pitchRatio = includeFx
    ? semitonesAndCentsToRatio(masterFx.pitchSemitones, masterFx.pitchCents)
    : 1;
  const hasPitchShift = Math.abs(pitchRatio - 1) > 0.0005;
  const useVarispeed = hasPitchShift && !masterFx.pitchPreserveTempo;

  const rate = includeFx ? masterFx.playbackRate : 1;
  const effectiveSpeed = useVarispeed ? rate * pitchRatio : rate;
  const outDuration = track.duration / effectiveSpeed + tailSeconds;
  const totalSamples = Math.ceil(outDuration * sampleRate);

  const off = new OfflineAudioContext(2, totalSamples, sampleRate);

  const dryBus = off.createGain();
  const revInput = off.createGain();
  const revDamping = off.createBiquadFilter();
  revDamping.type = 'lowpass';
  revDamping.frequency.value = masterFx.reverb.damping;

  const convolver = off.createConvolver();
  convolver.buffer = buildReverbImpulse(off, masterFx.reverb.preset, masterFx.reverb.decay);

  const revWet = off.createGain();
  revWet.gain.value = includeFx && masterFx.reverb.enabled ? masterFx.reverb.wet : 0;

  const masterEqChain = buildOfflineEqChain(off, masterFx.eq, includeFx);
  const masterCompChain = buildOfflineCompressorChain(
    off,
    masterFx.compressor,
    includeFx
  );

  const limiter = off.createDynamicsCompressor();
  limiter.threshold.value = -2;
  limiter.ratio.value = 4;

  const masterGain = off.createGain();
  masterGain.gain.value = mode === 'mix' ? masterFx.volume : 1;

  dryBus.connect(masterEqChain.input);
  revInput.connect(revDamping);
  revDamping.connect(convolver);
  convolver.connect(revWet);
  revWet.connect(masterEqChain.input);

  masterEqChain.output.connect(masterCompChain.input);
  masterCompChain.output.connect(limiter);
  limiter.connect(masterGain);
  masterGain.connect(off.destination);

  const activeStems = track.activeStems;
  const stemsToRender: StemId[] = mode === 'mix' ? activeStems : [mode];
  const anySolo = activeStems.some((id) => stemControls[id].solo);
  const detuneCents = useVarispeed
    ? masterFx.pitchSemitones * 100 + masterFx.pitchCents
    : 0;

  for (const id of stemsToRender) {
    const ctrl = stemControls[id];
    const stemBuf = track.stems[id];
    if (!stemBuf) continue;
    const audible =
      mode !== 'mix' ? true : anySolo ? ctrl.solo && !ctrl.muted : !ctrl.muted;
    if (!audible || ctrl.volume <= 0.001) continue;

    const src = off.createBufferSource();
    src.buffer = stemBuf;
    src.playbackRate.value = rate;
    src.detune.value = detuneCents;

    const stemEqChain = buildOfflineEqChain(off, ctrl.eq, includeFx);
    const stemCompChain = buildOfflineCompressorChain(off, ctrl.compressor, includeFx);

    const pan = off.createStereoPanner();
    pan.pan.value = includeFx ? ctrl.pan : 0;

    const gain = off.createGain();
    gain.gain.value = mode === 'mix' ? ctrl.volume : Math.max(0.25, ctrl.volume);

    const revSend = off.createGain();
    revSend.gain.value = includeFx && ctrl.fxEnabled ? ctrl.reverbSend : 0;

    src.connect(stemEqChain.input);
    stemEqChain.output.connect(stemCompChain.input);
    stemCompChain.output.connect(pan);
    pan.connect(gain);

    gain.connect(dryBus);
    gain.connect(revSend);
    revSend.connect(revInput);

    src.start(0);
  }

  let rendered = await off.startRendering();
  if (hasPitchShift && masterFx.pitchPreserveTempo) {
    rendered = pitchShiftAudioBufferFallback(rendered, pitchRatio);
  }

  // Mix dry un-pitched Click Track into full mix if generated and enabled
  if (mode === 'mix' && clickSettings.enabled && clickBuffer && clickSettings.volume > 0.001) {
    mixClickIntoBuffer(
      rendered,
      clickBuffer,
      effectiveSpeed,
      clickSettings.volume * masterFx.volume,
      includeFx ? clickSettings.pan : 0
    );
  }

  const suffix = mode === 'mix' ? 'mix_completo' : `${mode}_fx`;
  await encodeAndDownloadBuffer(rendered, `${baseSlug}_${suffix}`, options, true);
}

/** Backward-compatible wrapper */
export const renderAndDownloadWav = renderAndDownloadAudio;
