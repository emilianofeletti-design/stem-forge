import type {
  ClickSettings,
  CompressorSettings,
  MasterEffectsState,
  ParametricEQ,
  SeparatedTrack,
  StemControlState,
  StemId,
} from '../types/audio';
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
 * Encodes a stereo AudioBuffer into a standard 16-bit PCM WAV Blob.
 */
export function encodeAudioBufferToWav(buffer: AudioBuffer): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const sampleRate = buffer.sampleRate;
  const numFrames = buffer.length;
  const bytesPerSample = 2;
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
  view.setUint16(34, 16, true);
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  const ch0 = buffer.getChannelData(0);
  const ch1 = numChannels > 1 ? buffer.getChannelData(1) : ch0;

  // Fast path on little-endian architectures (all modern x86/ARM browsers): ~6-8x faster than DataView.setInt16
  const isLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  if (isLittleEndian) {
    const pcm = new Int16Array(arrayBuffer, 44, numFrames * numChannels);
    if (numChannels === 2) {
      for (let i = 0, p = 0; i < numFrames; i++, p += 2) {
        const s0 = ch0[i];
        pcm[p] = s0 <= -1 ? -0x8000 : s0 >= 1 ? 0x7fff : s0 < 0 ? (s0 * 0x8000) | 0 : (s0 * 0x7fff) | 0;
        const s1 = ch1[i];
        pcm[p + 1] = s1 <= -1 ? -0x8000 : s1 >= 1 ? 0x7fff : s1 < 0 ? (s1 * 0x8000) | 0 : (s1 * 0x7fff) | 0;
      }
    } else {
      for (let i = 0; i < numFrames; i++) {
        const s0 = ch0[i];
        pcm[i] = s0 <= -1 ? -0x8000 : s0 >= 1 ? 0x7fff : s0 < 0 ? (s0 * 0x8000) | 0 : (s0 * 0x7fff) | 0;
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

  const cLen = clickBuf.length;
  const maxOut = Math.min(target.length, Math.floor((cLen - 1) / effectiveSpeed));

  for (let i = 0; i < maxOut; i++) {
    const srcPos = i * effectiveSpeed;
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
 * using OfflineAudioContext for bit-accurate, faster-than-realtime WAV export.
 */
export async function renderAndDownloadWav(params: {
  track: SeparatedTrack;
  stemControls: Record<StemId, StemControlState>;
  masterFx: MasterEffectsState;
  clickSettings: ClickSettings;
  clickBuffer: AudioBuffer | null;
  mode: 'mix' | 'click' | StemId;
  includeFx: boolean;
}): Promise<void> {
  const {
    track,
    stemControls,
    masterFx,
    clickSettings,
    clickBuffer,
    mode,
    includeFx,
  } = params;
  const baseSlug = slugify(track.title);
  const sampleRate = track.sampleRate;

  // Export standalone Click Track WAV
  if (mode === 'click') {
    if (!clickBuffer) {
      throw new Error('Genera prima la traccia Click dalla batteria.');
    }
    const modeTag = clickSettings.followDrums ? 'live_' : '';
    if (!includeFx) {
      const blob = encodeAudioBufferToWav(clickBuffer);
      triggerBlobDownload(blob, `${baseSlug}_click_${modeTag}${clickSettings.bpm}bpm.wav`);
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
    const blob = encodeAudioBufferToWav(renderedClick);
    triggerBlobDownload(blob, `${baseSlug}_click_${modeTag}${clickSettings.bpm}bpm.wav`);
    return;
  }

  if (mode !== 'mix' && !includeFx) {
    const buf = track.stems[mode];
    if (!buf) return;
    const blob = encodeAudioBufferToWav(buf);
    triggerBlobDownload(blob, `${baseSlug}_${mode}_dry.wav`);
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

  const blob = encodeAudioBufferToWav(rendered);
  const suffix = mode === 'mix' ? 'mix_completo' : `${mode}_fx`;
  triggerBlobDownload(blob, `${baseSlug}_${suffix}.wav`);
}
