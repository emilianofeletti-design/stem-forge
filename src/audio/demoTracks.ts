import type { SeparatedTrack, StemId } from '../types/audio';
import { extractPeaks } from './stemSeparator';

export interface DemoTrackDescriptor {
  id: string;
  title: string;
  artist: string;
  genre: string;
  bpm: number;
  durationLabel: string;
  keySignature: string;
}

export const DEMO_TRACKS: DemoTrackDescriptor[] = [
  {
    id: 'notte-analogica',
    title: 'Notte Analogica',
    artist: 'Studio Demo · Synthwave',
    genre: 'Synthwave',
    bpm: 116,
    durationLabel: '0:24',
    keySignature: 'La minore',
  },
  {
    id: 'velluto-urbano',
    title: 'Velluto Urbano',
    artist: 'Studio Demo · Neo-Soul',
    genre: 'Neo-Soul',
    bpm: 92,
    durationLabel: '0:24',
    keySignature: 'Re minore',
  },
  {
    id: 'orizzonte-acustico',
    title: 'Orizzonte Acustico',
    artist: 'Studio Demo · Indie Electronic',
    genre: 'Indie Electronic',
    bpm: 124,
    durationLabel: '0:24',
    keySignature: 'Do maggiore',
  },
];

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function createNoiseBuffer(ctx: BaseAudioContext, seconds = 1): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
  }
  return buf;
}

/**
 * Generates a realistic 4-stem studio composition purely with OfflineAudioContext
 * so users can experience clean, musical stem separation, mixing, EQ, reverb,
 * and WAV export instantly without external network calls.
 */
export async function generateDemoTrack(demoId: string): Promise<SeparatedTrack> {
  const descriptor = DEMO_TRACKS.find((d) => d.id === demoId) ?? DEMO_TRACKS[0];
  const sampleRate = 44100;
  const bpm = descriptor.bpm;
  const beatDur = 60 / bpm;
  const bars = demoId === 'velluto-urbano' ? 9 : 12;
  const duration = Math.min(25, Math.round(bars * 4 * beatDur * 10) / 10);
  const totalSamples = Math.floor(duration * sampleRate);

  const renderStem = async (
    builder: (ctx: OfflineAudioContext, noise: AudioBuffer) => void
  ): Promise<AudioBuffer> => {
    const off = new OfflineAudioContext(2, totalSamples, sampleRate);
    const noise = createNoiseBuffer(off, 0.8);
    builder(off, noise);
    return off.startRendering();
  };

  // Chord progressions per track (MIDI note arrays)
  const progressions: Record<string, number[][]> = {
    'notte-analogica': [
      [57, 60, 64, 67], // Am7
      [53, 57, 60, 64], // Fmaj7
      [48, 52, 55, 60], // C
      [55, 59, 62, 67], // G
    ],
    'velluto-urbano': [
      [50, 53, 57, 60, 64], // Dm9
      [55, 59, 62, 65, 69], // G13
      [48, 52, 55, 59, 62], // Cmaj9
      [57, 60, 64, 67, 71], // Am9
    ],
    'orizzonte-acustico': [
      [48, 52, 55, 60], // C
      [55, 59, 62, 67], // G
      [57, 60, 64, 69], // Am
      [53, 57, 60, 65], // F
    ],
  };

  const melodies: Record<string, Array<[number, number, number]>> = {
    // [beatOffset, midiNote, lengthInBeats]
    'notte-analogica': [
      [0.5, 72, 1.4],
      [2, 71, 0.9],
      [3, 69, 1.5],
      [5, 69, 1.0],
      [6, 72, 0.9],
      [7, 76, 1.8],
      [9.5, 74, 1.3],
      [11, 72, 1.0],
      [12.5, 71, 2.2],
    ],
    'velluto-urbano': [
      [0.75, 69, 1.2],
      [2.25, 72, 1.1],
      [3.5, 74, 1.6],
      [5.5, 72, 0.9],
      [6.5, 69, 1.3],
      [8.5, 67, 1.4],
      [10.25, 69, 1.5],
      [12.25, 64, 2.4],
    ],
    'orizzonte-acustico': [
      [0, 76, 1.2],
      [1.5, 74, 1.0],
      [2.5, 72, 1.3],
      [4, 71, 1.5],
      [6, 74, 1.5],
      [8, 72, 1.2],
      [9.5, 76, 1.4],
      [11, 79, 1.8],
      [13.5, 76, 2.0],
    ],
  };

  const chords = progressions[descriptor.id] ?? progressions['notte-analogica'];
  const melodyPattern = melodies[descriptor.id] ?? melodies['notte-analogica'];

  // 1. DRUMS STEM
  const drumsBuffer = await renderStem((ctx, noise) => {
    const master = ctx.createGain();
    master.gain.value = 0.88;
    master.connect(ctx.destination);

    const stepDur = beatDur / 4; // 16th note
    const totalSteps = Math.floor(duration / stepDur);
    const swing = descriptor.id === 'velluto-urbano' ? 0.028 : 0.006;

    for (let step = 0; step < totalSteps; step++) {
      const barStep = step % 16;
      const t = step * stepDur + (step % 2 === 1 ? swing : 0);
      if (t >= duration - 0.08) break;

      // Kick drum
      const isKick =
        descriptor.id === 'velluto-urbano'
          ? barStep === 0 || barStep === 7 || barStep === 10
          : barStep === 0 || barStep === 4 || barStep === 8 || barStep === 12 || (barStep === 14 && step % 32 > 16);

      if (isKick) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(145, t);
        osc.frequency.exponentialRampToValueAtTime(42, t + 0.11);
        gain.gain.setValueAtTime(0.95, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
        osc.connect(gain);
        gain.connect(master);
        osc.start(t);
        osc.stop(t + 0.3);
      }

      // Snare / Clap on 2 & 4
      if (barStep === 4 || barStep === 12) {
        const src = ctx.createBufferSource();
        src.buffer = noise;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = descriptor.id === 'velluto-urbano' ? 1600 : 2100;
        bp.Q.value = 0.9;

        const g = ctx.createGain();
        g.gain.setValueAtTime(0.52, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
        src.connect(bp);
        bp.connect(g);
        g.connect(master);
        src.start(t);
        src.stop(t + 0.2);

        const body = ctx.createOscillator();
        const bg = ctx.createGain();
        body.type = 'triangle';
        body.frequency.setValueAtTime(210, t);
        body.frequency.exponentialRampToValueAtTime(115, t + 0.08);
        bg.gain.setValueAtTime(0.35, t);
        bg.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
        body.connect(bg);
        bg.connect(master);
        body.start(t);
        body.stop(t + 0.14);
      }

      // Hi-hat (8ths / 16ths with gentle velocity accents)
      const isHat = descriptor.id === 'notte-analogica' ? step % 2 === 0 : barStep % 2 === 0 || barStep === 15;
      if (isHat) {
        const isOpen = barStep === 10 || barStep === 14;
        const src = ctx.createBufferSource();
        src.buffer = noise;
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 7400;

        const pan = ctx.createStereoPanner();
        pan.pan.value = barStep % 4 === 0 ? -0.18 : 0.22;

        const g = ctx.createGain();
        const amp = barStep % 4 === 0 ? 0.19 : 0.11;
        g.gain.setValueAtTime(amp, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + (isOpen ? 0.14 : 0.045));
        src.connect(hp);
        hp.connect(pan);
        pan.connect(g);
        g.connect(master);
        src.start(t);
        src.stop(t + 0.16);
      }
    }
  });

  // 2. BASS STEM
  const bassBuffer = await renderStem((ctx) => {
    const master = ctx.createGain();
    master.gain.value = 0.72;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = descriptor.id === 'notte-analogica' ? 420 : 300;
    lp.Q.value = 1.8;
    lp.connect(master);
    master.connect(ctx.destination);

    const barDur = beatDur * 4;
    const numBars = Math.ceil(duration / barDur);

    for (let bar = 0; bar < numBars; bar++) {
      const chord = chords[bar % chords.length];
      const rootMidi = chord[0] - 12;
      const barStart = bar * barDur;

      const pattern =
        descriptor.id === 'notte-analogica'
          ? [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]
          : descriptor.id === 'velluto-urbano'
            ? [0, 1.75, 2.5, 3.5]
            : [0, 1, 2, 2.5, 3];

      pattern.forEach((beatOff, idx) => {
        const t = barStart + beatOff * beatDur;
        if (t >= duration - 0.06) return;
        const noteDur = (descriptor.id === 'notte-analogica' ? 0.44 : 0.78) * beatDur;
        const midi = idx === pattern.length - 1 ? rootMidi + 7 : rootMidi;
        const freq = midiToFreq(midi);

        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        osc1.type = descriptor.id === 'velluto-urbano' ? 'sine' : 'sawtooth';
        osc2.type = 'triangle';
        osc1.frequency.setValueAtTime(freq, t);
        osc2.frequency.setValueAtTime(freq * 0.5, t);

        const env = ctx.createGain();
        env.gain.setValueAtTime(0.001, t);
        env.gain.linearRampToValueAtTime(0.7, t + 0.014);
        env.gain.exponentialRampToValueAtTime(0.001, Math.min(duration, t + noteDur));

        osc1.connect(env);
        osc2.connect(env);
        env.connect(lp);
        osc1.start(t);
        osc2.start(t);
        osc1.stop(Math.min(duration, t + noteDur + 0.03));
        osc2.stop(Math.min(duration, t + noteDur + 0.03));
      });
    }
  });

  // 3. VOCALS STEM (Expressive Formant-Synthesized Melodic Lead with vibrato)
  const vocalsBuffer = await renderStem((ctx) => {
    const master = ctx.createGain();
    master.gain.value = 0.64;

    // Dual vocal formant bandpass filters (vowel 'Ah'/'Oh' character)
    const f1 = ctx.createBiquadFilter();
    f1.type = 'bandpass';
    f1.frequency.value = 740;
    f1.Q.value = 3.2;

    const f2 = ctx.createBiquadFilter();
    f2.type = 'bandpass';
    f2.frequency.value = 1420;
    f2.Q.value = 4.0;

    const air = ctx.createBiquadFilter();
    air.type = 'highshelf';
    air.frequency.value = 3200;
    air.gain.value = 3.5;

    const mixBus = ctx.createGain();
    mixBus.connect(f1);
    mixBus.connect(f2);
    f1.connect(air);
    f2.connect(air);
    air.connect(master);
    master.connect(ctx.destination);

    const cycleBeats = 16;
    const totalCycles = Math.ceil(duration / (cycleBeats * beatDur));

    for (let c = 0; c < totalCycles; c++) {
      const cycleStart = c * cycleBeats * beatDur;
      for (const [beatOff, midi, lenBeats] of melodyPattern) {
        const t = cycleStart + beatOff * beatDur;
        const noteDur = lenBeats * beatDur;
        if (t >= duration - 0.1) break;

        const freq = midiToFreq(midi + (c % 2 === 1 ? 0 : 0));
        const osc = ctx.createOscillator();
        const sub = ctx.createOscillator();
        osc.type = 'sawtooth';
        sub.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t);
        sub.frequency.setValueAtTime(freq * 2, t);

        // Natural singing vibrato
        const vib = ctx.createOscillator();
        const vibGain = ctx.createGain();
        vib.frequency.value = 5.4;
        vibGain.gain.setValueAtTime(0, t);
        vibGain.gain.linearRampToValueAtTime(freq * 0.011, t + Math.min(0.28, noteDur * 0.5));
        vib.connect(vibGain);
        vibGain.connect(osc.frequency);

        const subGain = ctx.createGain();
        subGain.gain.value = 0.28;

        const env = ctx.createGain();
        env.gain.setValueAtTime(0.001, t);
        env.gain.linearRampToValueAtTime(0.85, t + 0.07);
        env.gain.setValueAtTime(0.75, Math.min(duration, t + noteDur * 0.72));
        env.gain.exponentialRampToValueAtTime(0.001, Math.min(duration, t + noteDur));

        osc.connect(env);
        sub.connect(subGain);
        subGain.connect(env);
        env.connect(mixBus);

        osc.start(t);
        sub.start(t);
        vib.start(t);
        const stopAt = Math.min(duration, t + noteDur + 0.04);
        osc.stop(stopAt);
        sub.stop(stopAt);
        vib.stop(stopAt);
      }
    }
  });

  // 4. OTHER / INSTRUMENTS STEM (Wide Stereo Chords + Arpeggio)
  const otherBuffer = await renderStem((ctx) => {
    const master = ctx.createGain();
    master.gain.value = 0.58;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = descriptor.id === 'velluto-urbano' ? 2400 : 3800;
    lp.connect(master);
    master.connect(ctx.destination);

    const barDur = beatDur * 4;
    const numBars = Math.ceil(duration / barDur);

    for (let bar = 0; bar < numBars; bar++) {
      const chord = chords[bar % chords.length];
      const barStart = bar * barDur;

      // Warm wide stereo pad / Rhodes chord
      chord.forEach((midi, idx) => {
        const freq = midiToFreq(midi);
        const osc = ctx.createOscillator();
        osc.type = descriptor.id === 'velluto-urbano' ? 'triangle' : 'sawtooth';
        osc.frequency.setValueAtTime(freq, barStart);
        osc.detune.value = idx % 2 === 0 ? -7 : 7;

        const pan = ctx.createStereoPanner();
        pan.pan.value = idx % 2 === 0 ? -0.62 : 0.62;

        const env = ctx.createGain();
        env.gain.setValueAtTime(0.001, barStart);
        env.gain.linearRampToValueAtTime(0.24, barStart + 0.14);
        env.gain.exponentialRampToValueAtTime(0.001, Math.min(duration, barStart + barDur - 0.04));

        osc.connect(pan);
        pan.connect(env);
        env.connect(lp);
        osc.start(barStart);
        osc.stop(Math.min(duration, barStart + barDur));
      });

      // Rhythmic stereo arpeggio pluck
      const arpSteps = 8;
      for (let s = 0; s < arpSteps; s++) {
        const t = barStart + s * (beatDur / 2);
        if (t >= duration - 0.08) break;
        const midi = chord[s % chord.length] + 12;
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(midiToFreq(midi), t);

        const pan = ctx.createStereoPanner();
        pan.pan.value = Math.sin(s * 0.9) * 0.7;

        const env = ctx.createGain();
        env.gain.setValueAtTime(0.001, t);
        env.gain.linearRampToValueAtTime(0.22, t + 0.01);
        env.gain.exponentialRampToValueAtTime(0.001, Math.min(duration, t + beatDur * 0.42));

        osc.connect(pan);
        pan.connect(env);
        env.connect(lp);
        osc.start(t);
        osc.stop(Math.min(duration, t + beatDur * 0.45));
      }
    }
  });

  // Build summed master peaks from all 4 stems
  const sumBuf = new AudioBuffer({ length: totalSamples, numberOfChannels: 2, sampleRate });
  const stemBuffers: Record<StemId, AudioBuffer> = {
    vocals: vocalsBuffer,
    drums: drumsBuffer,
    bass: bassBuffer,
    other: otherBuffer,
  };

  for (let ch = 0; ch < 2; ch++) {
    const dest = sumBuf.getChannelData(ch);
    const sV = vocalsBuffer.getChannelData(ch);
    const sD = drumsBuffer.getChannelData(ch);
    const sB = bassBuffer.getChannelData(ch);
    const sO = otherBuffer.getChannelData(ch);
    for (let i = 0; i < totalSamples; i++) {
      dest[i] = (sV[i] + sD[i] + sB[i] + sO[i]) * 0.65;
    }
  }

  return {
    id: `demo_${descriptor.id}`,
    title: descriptor.title,
    artist: descriptor.artist,
    sourceType: 'demo',
    duration,
    sampleRate,
    bpm: descriptor.bpm,
    stems: stemBuffers,
    peaks: {
      vocals: extractPeaks(vocalsBuffer),
      drums: extractPeaks(drumsBuffer),
      bass: extractPeaks(bassBuffer),
      other: extractPeaks(otherBuffer),
    },
    masterPeaks: extractPeaks(sumBuf),
  };
}
