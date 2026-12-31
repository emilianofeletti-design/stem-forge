/**
 * Ultra-lightweight Zero-Dependency Web Audio Note & Drum Preview Synthesizer (MIT)
 * Gives immediate tactile audio feedback when adding, moving, or clicking notes in the
 * Piano Roll, Guitar/Bass Tab Grid, Drum Sequencer, or VexFlow Score.
 */

import type { DrumPiece, InstrumentProfile } from '../types/transcription';

let noiseBufferCache: WeakMap<AudioContext, AudioBuffer> = new WeakMap();

function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const existing = noiseBufferCache.get(ctx);
  if (existing) return existing;
  const len = Math.floor(ctx.sampleRate * 0.6);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  noiseBufferCache.set(ctx, buf);
  return buf;
}

export function playMidiNotePreview(
  ctx: AudioContext,
  midi: number,
  instrument: InstrumentProfile = 'piano',
  durationSec = 0.28
): void {
  try {
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    const now = ctx.currentTime;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const dur = Math.max(0.12, Math.min(0.65, durationSec));

    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    if (instrument === 'bass') {
      osc.type = 'triangle';
      osc2.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      osc2.frequency.setValueAtTime(freq * 2, now);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(Math.min(1800, freq * 6), now);
      filter.frequency.exponentialRampToValueAtTime(Math.max(180, freq * 2), now + dur);
    } else if (instrument === 'guitar') {
      osc.type = 'sawtooth';
      osc2.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      osc2.frequency.setValueAtTime(freq * 2, now);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(Math.min(4800, freq * 9), now);
      filter.frequency.exponentialRampToValueAtTime(Math.max(380, freq * 2.2), now + dur);
    } else {
      osc.type = 'triangle';
      osc2.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      osc2.frequency.setValueAtTime(freq * 2, now);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(5200, now);
    }

    const overtoneGain = ctx.createGain();
    overtoneGain.gain.value = instrument === 'guitar' ? 0.22 : 0.14;

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.18, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + dur);

    osc.connect(filter);
    osc2.connect(overtoneGain);
    overtoneGain.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc2.start(now);
    osc.stop(now + dur + 0.02);
    osc2.stop(now + dur + 0.02);
  } catch {
    // Ignore audio context autoplay errors
  }
}

export function playDrumPiecePreview(ctx: AudioContext, piece: DrumPiece): void {
  try {
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    const now = ctx.currentTime;

    if (piece === 'kick') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(145, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.11);
      gain.gain.setValueAtTime(0.35, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.2);
      return;
    }

    if (piece === 'tom') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(195, now);
      osc.frequency.exponentialRampToValueAtTime(105, now + 0.16);
      gain.gain.setValueAtTime(0.28, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.24);
      return;
    }

    if (piece === 'snare') {
      // Noise snap + body tone
      const noise = ctx.createBufferSource();
      noise.buffer = getNoiseBuffer(ctx);
      const hp = ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.value = 2200;
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.24, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      noise.connect(hp);
      hp.connect(nGain);
      nGain.connect(ctx.destination);
      noise.start(now);
      noise.stop(now + 0.15);

      const body = ctx.createOscillator();
      const bGain = ctx.createGain();
      body.type = 'triangle';
      body.frequency.setValueAtTime(195, now);
      body.frequency.exponentialRampToValueAtTime(130, now + 0.08);
      bGain.gain.setValueAtTime(0.18, now);
      bGain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
      body.connect(bGain);
      bGain.connect(ctx.destination);
      body.start(now);
      body.stop(now + 0.11);
      return;
    }

    // Hi-Hat / Open HH / Crash
    const noise = ctx.createBufferSource();
    noise.buffer = getNoiseBuffer(ctx);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = piece === 'crash' ? 4200 : 7200;
    const gain = ctx.createGain();
    const decay = piece === 'crash' ? 0.45 : piece === 'openhat' ? 0.24 : 0.065;
    gain.gain.setValueAtTime(piece === 'crash' ? 0.18 : 0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + decay);
    noise.connect(hp);
    hp.connect(gain);
    gain.connect(ctx.destination);
    noise.start(now);
    noise.stop(now + decay + 0.02);
  } catch {
    // Ignore audio context autoplay errors
  }
}
