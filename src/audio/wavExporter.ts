import {
  STEM_ORDER,
  type MasterEffectsState,
  type SeparatedTrack,
  type StemControlState,
  type StemId,
} from '../types/audio';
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
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // Audio format = PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // 16-bit
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  const ch0 = buffer.getChannelData(0);
  const ch1 = numChannels > 1 ? buffer.getChannelData(1) : ch0;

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
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'traccia';
}

/**
 * Renders either a single stem (with optional active FX) or the full custom mix
 * using OfflineAudioContext for bit-accurate, faster-than-realtime WAV export.
 */
export async function renderAndDownloadWav(params: {
  track: SeparatedTrack;
  stemControls: Record<StemId, StemControlState>;
  masterFx: MasterEffectsState;
  mode: 'mix' | StemId;
  includeFx: boolean;
}): Promise<void> {
  const { track, stemControls, masterFx, mode, includeFx } = params;
  const baseSlug = slugify(track.title);

  // Instant dry stem export
  if (mode !== 'mix' && !includeFx) {
    const blob = encodeAudioBufferToWav(track.stems[mode]);
    triggerBlobDownload(blob, `${baseSlug}_${mode}_dry.wav`);
    return;
  }

  const sampleRate = track.sampleRate;
  const tailSeconds = includeFx && masterFx.reverb.enabled ? Math.min(2.5, masterFx.reverb.decay * 0.6) : 0;
  const rate = includeFx ? masterFx.playbackRate : 1;
  const outDuration = track.duration / rate + tailSeconds;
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

  const masterEqLow = off.createBiquadFilter();
  masterEqLow.type = 'lowshelf';
  masterEqLow.frequency.value = 120;
  masterEqLow.gain.value = includeFx ? masterFx.eq.low : 0;

  const masterEqMid = off.createBiquadFilter();
  masterEqMid.type = 'peaking';
  masterEqMid.frequency.value = 1200;
  masterEqMid.Q.value = 1.05;
  masterEqMid.gain.value = includeFx ? masterFx.eq.mid : 0;

  const masterEqHigh = off.createBiquadFilter();
  masterEqHigh.type = 'highshelf';
  masterEqHigh.frequency.value = 7500;
  masterEqHigh.gain.value = includeFx ? masterFx.eq.high : 0;

  const limiter = off.createDynamicsCompressor();
  limiter.threshold.value = -2;
  limiter.ratio.value = 4;

  const masterGain = off.createGain();
  masterGain.gain.value = mode === 'mix' ? masterFx.volume : 1;

  dryBus.connect(masterEqLow);
  revInput.connect(revDamping);
  revDamping.connect(convolver);
  convolver.connect(revWet);
  revWet.connect(masterEqLow);

  masterEqLow.connect(masterEqMid);
  masterEqMid.connect(masterEqHigh);
  masterEqHigh.connect(limiter);
  limiter.connect(masterGain);
  masterGain.connect(off.destination);

  const stemsToRender: StemId[] = mode === 'mix' ? STEM_ORDER : [mode];
  const anySolo = STEM_ORDER.some((id) => stemControls[id].solo);

  for (const id of stemsToRender) {
    const ctrl = stemControls[id];
    const audible = mode !== 'mix' ? true : anySolo ? ctrl.solo && !ctrl.muted : !ctrl.muted;
    if (!audible || ctrl.volume <= 0.001) continue;

    const src = off.createBufferSource();
    src.buffer = track.stems[id];
    src.playbackRate.value = rate;

    const eqL = off.createBiquadFilter();
    eqL.type = 'lowshelf';
    eqL.frequency.value = 120;
    eqL.gain.value = includeFx ? ctrl.eq.low : 0;

    const eqM = off.createBiquadFilter();
    eqM.type = 'peaking';
    eqM.frequency.value = 1200;
    eqM.Q.value = 1.1;
    eqM.gain.value = includeFx ? ctrl.eq.mid : 0;

    const eqH = off.createBiquadFilter();
    eqH.type = 'highshelf';
    eqH.frequency.value = 7500;
    eqH.gain.value = includeFx ? ctrl.eq.high : 0;

    const pan = off.createStereoPanner();
    pan.pan.value = includeFx ? ctrl.pan : 0;

    const gain = off.createGain();
    gain.gain.value = mode === 'mix' ? ctrl.volume : Math.max(0.25, ctrl.volume);

    const revSend = off.createGain();
    revSend.gain.value = includeFx ? ctrl.reverbSend : 0;

    src.connect(eqL);
    eqL.connect(eqM);
    eqM.connect(eqH);
    eqH.connect(pan);
    pan.connect(gain);

    gain.connect(dryBus);
    gain.connect(revSend);
    revSend.connect(revInput);

    src.start(0);
  }

  const rendered = await off.startRendering();
  const blob = encodeAudioBufferToWav(rendered);
  const suffix = mode === 'mix' ? 'mix_completo' : `${mode}_fx`;
  triggerBlobDownload(blob, `${baseSlug}_${suffix}.wav`);
}
