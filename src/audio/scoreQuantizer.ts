/**
 * Beat-Synchronous Measure Quantizer & Musical Key Detector
 * Converts continuous-time TranscribedNote[] + LyricWord[] into clean rhythmic measures
 * locked to real dynamic-programming tracked beats (follows human tempo drift & rubato!)
 * ready for both VexFlow SVG engraving and MusicXML export.
 */

import type { TimeSignature } from '../types/audio';
import type {
  LyricWord,
  QuantizeGrid,
  TranscribedNote,
} from '../types/transcription';

export interface QuantizedSlot {
  /** Start step within the measure (0 .. stepsPerMeasure - 1) */
  step: number;
  /** Duration in grid steps (e.g. 1 = 1/16, 2 = 1/8, 4 = 1/4) */
  stepLength: number;
  /** Exact VexFlow duration token ('w', 'h', 'q', '8', '16', plus 'd' if dotted, plus 'r' if rest) */
  vexDuration: string;
  /** MusicXML note type ('whole' | 'half' | 'quarter' | 'eighth' | '16th') */
  xmlType: 'whole' | 'half' | 'quarter' | 'eighth' | '16th';
  dotted: boolean;
  isRest: boolean;
  startSec: number;
  endSec: number;
  notes: TranscribedNote[];
  lyricText?: string;
}

export interface QuantizedMeasure {
  measureIndex: number; // 0-indexed
  startSec: number;
  endSec: number;
  beatsPerMeasure: number;
  beatUnit: number;
  stepsPerBeat: number;
  stepsPerMeasure: number;
  slots: QuantizedSlot[];
}

export interface DetectedKeySignature {
  tonicPc: number;
  mode: 'major' | 'minor';
  label: string;
  shortLabel: string;
  fifths: number;
  scalePcs: Set<number>;
}

const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10];
const MAJOR_FIFTHS = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];
const MINOR_FIFTHS = [-3, 4, -1, 6, 1, -4, 3, -2, 5, 0, -5, 2];
const NOTE_NAMES_IT = ['Do', 'Do#', 'Re', 'Mib', 'Mi', 'Fa', 'Fa#', 'Sol', 'Lab', 'La', 'Sib', 'Si'];
const NOTE_NAMES_EN = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

/**
 * Estimates musical key signature via Krumhansl-Schmuckler pitch-class profile correlation.
 */
export function detectMusicalKey(notes: TranscribedNote[]): DetectedKeySignature | null {
  const melodic = notes.filter((n) => !n.drumPiece && Number.isFinite(n.midi));
  if (melodic.length < 8) return null;

  const hist = new Float64Array(12);
  let totalWeight = 0;
  for (const n of melodic) {
    const pc = ((Math.round(n.midi) % 12) + 12) % 12;
    const w = Math.max(0.08, Math.min(2.0, n.durationSec)) * Math.max(0.25, n.confidence);
    hist[pc] += w;
    totalWeight += w;
  }
  if (totalWeight <= 0) return null;

  const meanH = totalWeight / 12;
  const correlate = (profile: number[], shift: number): number => {
    const meanP = profile.reduce((a, b) => a + b, 0) / 12;
    let num = 0;
    let denH = 0;
    let denP = 0;
    for (let i = 0; i < 12; i++) {
      const h = hist[(i + shift) % 12] - meanH;
      const p = profile[i] - meanP;
      num += h * p;
      denH += h * h;
      denP += p * p;
    }
    return num / Math.sqrt(Math.max(1e-12, denH * denP));
  };

  let bestScore = -Infinity;
  let bestTonic = 0;
  let bestMode: 'major' | 'minor' = 'major';

  for (let pc = 0; pc < 12; pc++) {
    const maj = correlate(MAJOR_PROFILE, pc);
    if (maj > bestScore) {
      bestScore = maj;
      bestTonic = pc;
      bestMode = 'major';
    }
    const min = correlate(MINOR_PROFILE, pc);
    if (min > bestScore) {
      bestScore = min;
      bestTonic = pc;
      bestMode = 'minor';
    }
  }

  const intervals = bestMode === 'major' ? MAJOR_SCALE : MINOR_SCALE;
  const scalePcs = new Set(intervals.map((iv) => (bestTonic + iv) % 12));
  return {
    tonicPc: bestTonic,
    mode: bestMode,
    label: `${NOTE_NAMES_IT[bestTonic]} ${bestMode === 'major' ? 'magg' : 'min'}`,
    shortLabel: `${NOTE_NAMES_EN[bestTonic]}${bestMode === 'minor' ? 'm' : ''}`,
    fifths: bestMode === 'major' ? MAJOR_FIFTHS[bestTonic] : MINOR_FIFTHS[bestTonic],
    scalePcs,
  };
}

export function parseTimeSignature(sig: TimeSignature): {
  beatsPerMeasure: number;
  beatUnit: number;
} {
  const [numStr, denStr] = sig.split('/');
  const beatsPerMeasure = Math.max(1, Number(numStr) || 4);
  const beatUnit = Math.max(2, Number(denStr) || 4);
  return { beatsPerMeasure, beatUnit };
}

/**
 * Splits a step count into standard VexFlow/MusicXML note durations (16th-based units where 4 = quarter).
 */
function decomposeStepsToDurations(
  totalSixteenths: number
): Array<{
  sixteenths: number;
  vexBase: string;
  xmlType: 'whole' | 'half' | 'quarter' | 'eighth' | '16th';
  dotted: boolean;
}> {
  const chunks: Array<{
    sixteenths: number;
    vexBase: string;
    xmlType: 'whole' | 'half' | 'quarter' | 'eighth' | '16th';
    dotted: boolean;
  }> = [];

  const table: Array<{
    sixteenths: number;
    vexBase: string;
    xmlType: 'whole' | 'half' | 'quarter' | 'eighth' | '16th';
    dotted: boolean;
  }> = [
    { sixteenths: 16, vexBase: 'w', xmlType: 'whole', dotted: false },
    { sixteenths: 12, vexBase: 'h', xmlType: 'half', dotted: true },
    { sixteenths: 8, vexBase: 'h', xmlType: 'half', dotted: false },
    { sixteenths: 6, vexBase: 'q', xmlType: 'quarter', dotted: true },
    { sixteenths: 4, vexBase: 'q', xmlType: 'quarter', dotted: false },
    { sixteenths: 3, vexBase: '8', xmlType: 'eighth', dotted: true },
    { sixteenths: 2, vexBase: '8', xmlType: 'eighth', dotted: false },
    { sixteenths: 1, vexBase: '16', xmlType: '16th', dotted: false },
  ];

  let rem = Math.max(1, Math.round(totalSixteenths));
  while (rem > 0) {
    const match = table.find((t) => t.sixteenths <= rem) ?? table[table.length - 1];
    chunks.push(match);
    rem -= match.sixteenths;
  }
  return chunks;
}

interface BeatTimeline {
  totalMeasures: number;
  secToSixteenth: (sec: number) => number;
  sixteenthToSec: (absSixteenth: number) => number;
  localSixteenthSec: (absSixteenth: number) => number;
}

/**
 * Builds either a piecewise-linear tempo-adaptive beat timeline from real tracked drum beats
 * or a constant-BPM fallback timeline, always stepping backward by full measures so intro pickup
 * notes before beatOffsetSec never pile up at Bar 1 Beat 1.
 */
function buildBeatTimeline(params: {
  trackedBeats?: number[];
  bpm: number;
  beatOffsetSec: number;
  beatsPerMeasure: number;
  beatUnit: number;
  stepsPerBeat: number;
  sixteenthsPerMeasure: number;
  totalSec: number;
}): BeatTimeline {
  const {
    trackedBeats,
    bpm,
    beatOffsetSec,
    beatsPerMeasure,
    beatUnit,
    stepsPerBeat,
    sixteenthsPerMeasure,
    totalSec,
  } = params;

  const safeBpm = Math.max(40, Math.min(240, bpm || 120));
  const quarterSec = 60 / safeBpm;
  const fallbackBeatSec = quarterSec * (4 / beatUnit);

  // Filter valid strictly increasing tracked beats (usually quarter-note beats from drum tracker)
  const cleanTracked: number[] = [];
  if (trackedBeats && trackedBeats.length >= 4 && beatUnit === 4) {
    for (const t of trackedBeats) {
      if (Number.isFinite(t) && t >= 0) {
        if (cleanTracked.length === 0 || t > cleanTracked[cleanTracked.length - 1] + 0.14) {
          cleanTracked.push(t);
        }
      }
    }
  }

  if (cleanTracked.length >= 4) {
    // Compute robust median beat duration for clean extrapolation at intro/outro
    const diffs: number[] = [];
    for (let i = 1; i < cleanTracked.length; i++) {
      const d = cleanTracked[i] - cleanTracked[i - 1];
      if (d >= 0.22 && d <= 1.6) diffs.push(d);
    }
    diffs.sort((a, b) => a - b);
    const medBeat = diffs.length > 0 ? diffs[Math.floor(diffs.length / 2)] : fallbackBeatSec;

    // Anchor downbeat (Bar 1 Beat 1) to the tracked beat closest to beatOffsetSec
    let anchorIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < cleanTracked.length; i++) {
      const dist = Math.abs(cleanTracked[i] - beatOffsetSec);
      if (dist < bestDist) {
        bestDist = dist;
        anchorIdx = i;
      }
    }

    // Step backward in whole-measure strides so any music before beatOffsetSec lands on its true beat
    const prefixBeats: number[] = [];
    let firstIdx = anchorIdx;
    while (firstIdx >= beatsPerMeasure) {
      firstIdx -= beatsPerMeasure;
    }
    const baseSlice = cleanTracked.slice(firstIdx);
    // If beat 0 is still far past 0.15s, prepend whole-measure extrapolated beats back near 0
    if (baseSlice[0] > medBeat * 0.75) {
      let cur = baseSlice[0];
      const prep: number[] = [];
      while (cur - medBeat >= -0.05) {
        cur -= medBeat;
        prep.unshift(Math.max(0, cur));
      }
      // Keep measure alignment by only prepending if it aligns cleanly, else shift first beat smoothly
      if (prep.length >= beatsPerMeasure) {
        const wholeBars = Math.floor(prep.length / beatsPerMeasure) * beatsPerMeasure;
        prefixBeats.push(...prep.slice(prep.length - wholeBars));
      }
    }

    const beatGrid = [...prefixBeats, ...baseSlice];

    // Extrapolate forward to cover full song duration + 1 complete measure
    const targetEndSec = totalSec + medBeat * beatsPerMeasure;
    while (beatGrid[beatGrid.length - 1] < targetEndSec && beatGrid.length < 180 * beatsPerMeasure + 2) {
      beatGrid.push(beatGrid[beatGrid.length - 1] + medBeat);
    }

    const totalMeasures = Math.max(
      1,
      Math.min(180, Math.ceil((beatGrid.length - 1) / beatsPerMeasure))
    );
    while (beatGrid.length <= totalMeasures * beatsPerMeasure) {
      beatGrid.push(beatGrid[beatGrid.length - 1] + medBeat);
    }

    const secToSixteenth = (sec: number): number => {
      if (sec <= beatGrid[0]) {
        const frac = (sec - beatGrid[0]) / medBeat;
        return Math.max(0, frac * stepsPerBeat);
      }
      const lastIdx = beatGrid.length - 1;
      if (sec >= beatGrid[lastIdx]) {
        return (lastIdx + (sec - beatGrid[lastIdx]) / medBeat) * stepsPerBeat;
      }
      // Binary search for beat interval containing sec
      let lo = 0;
      let hi = lastIdx - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (beatGrid[mid] <= sec) lo = mid;
        else hi = mid - 1;
      }
      const t0 = beatGrid[lo];
      const t1 = beatGrid[lo + 1];
      const span = Math.max(0.05, t1 - t0);
      return (lo + (sec - t0) / span) * stepsPerBeat;
    };

    const sixteenthToSec = (absSixteenth: number): number => {
      const beatFloat = absSixteenth / stepsPerBeat;
      if (beatFloat <= 0) return Math.max(0, beatGrid[0] + beatFloat * medBeat);
      const bIdx = Math.floor(beatFloat);
      const frac = beatFloat - bIdx;
      if (bIdx >= beatGrid.length - 1) {
        return beatGrid[beatGrid.length - 1] + (beatFloat - (beatGrid.length - 1)) * medBeat;
      }
      const t0 = beatGrid[bIdx];
      const t1 = beatGrid[bIdx + 1];
      return t0 + frac * (t1 - t0);
    };

    const localSixteenthSec = (absSixteenth: number): number => {
      const bIdx = Math.max(0, Math.min(beatGrid.length - 2, Math.floor(absSixteenth / stepsPerBeat)));
      return Math.max(0.02, (beatGrid[bIdx + 1] - beatGrid[bIdx]) / stepsPerBeat);
    };

    return { totalMeasures, secToSixteenth, sixteenthToSec, localSixteenthSec };
  }

  // Constant-BPM fallback (with whole-measure rewind so pickup notes before beatOffsetSec stay aligned)
  const measureSec = fallbackBeatSec * beatsPerMeasure;
  const sixteenthSec = measureSec / sixteenthsPerMeasure;
  let originSec = beatOffsetSec;
  while (originSec >= measureSec - 0.05) {
    originSec -= measureSec;
  }
  const totalMeasures = Math.max(
    1,
    Math.min(180, Math.ceil(Math.max(0.1, totalSec - originSec) / measureSec))
  );

  return {
    totalMeasures,
    secToSixteenth: (sec: number) => Math.max(0, (sec - originSec) / sixteenthSec),
    sixteenthToSec: (absSixteenth: number) => Math.max(0, originSec + absSixteenth * sixteenthSec),
    localSixteenthSec: () => sixteenthSec,
  };
}

function pushBeatAlignedRests(params: {
  slots: QuantizedSlot[];
  startStep: number;
  endStep: number;
  stepsPerBeat: number;
  measureBaseSixteenth: number;
  sixteenthToSec: (absSixteenth: number) => number;
}): void {
  const { slots, startStep, endStep, stepsPerBeat, measureBaseSixteenth, sixteenthToSec } = params;
  let cursor = startStep;
  const safeBeat = Math.max(2, stepsPerBeat);

  while (cursor < endStep) {
    const rem = endStep - cursor;
    const offsetInBeat = cursor % safeBeat;
    let chunkSize = rem;
    if (offsetInBeat !== 0 && cursor + (safeBeat - offsetInBeat) < endStep) {
      chunkSize = safeBeat - offsetInBeat;
    } else if (offsetInBeat === 0 && rem > safeBeat && rem % safeBeat !== 0) {
      chunkSize = Math.floor(rem / safeBeat) * safeBeat;
    }

    const parts = decomposeStepsToDurations(chunkSize);
    for (const rp of parts) {
      slots.push({
        step: cursor,
        stepLength: rp.sixteenths,
        vexDuration: `${rp.vexBase}${rp.dotted ? 'd' : ''}r`,
        xmlType: rp.xmlType,
        dotted: rp.dotted,
        isRest: true,
        startSec: sixteenthToSec(measureBaseSixteenth + cursor),
        endSec: sixteenthToSec(measureBaseSixteenth + cursor + rp.sixteenths),
        notes: [],
      });
      cursor += rp.sixteenths;
    }
  }
}

/**
 * Quantizes notes (and optional vocal lyrics) into full, exact-tick measures,
 * automatically locking to tracked drum beats when available.
 */
export function quantizeTrackToMeasures(params: {
  notes: TranscribedNote[];
  lyrics?: LyricWord[];
  durationSec: number;
  bpm: number;
  timeSignature: TimeSignature;
  beatOffsetSec: number;
  trackedBeats?: number[];
  quantize: QuantizeGrid;
}): QuantizedMeasure[] {
  const {
    notes,
    lyrics = [],
    durationSec,
    bpm,
    timeSignature,
    beatOffsetSec,
    trackedBeats,
    quantize,
  } = params;

  const { beatsPerMeasure, beatUnit } = parseTimeSignature(timeSignature);
  const sixteenthsPerMeasure = Math.max(4, Math.round(beatsPerMeasure * (16 / beatUnit)));
  const stepsPerBeat = Math.max(2, Math.round(16 / beatUnit));
  const gridStride = quantize === 4 ? 4 : quantize === 8 ? 2 : 1;

  const lastNoteEnd = notes.reduce(
    (max, n) => Math.max(max, n.startSec + n.durationSec),
    0
  );
  const totalSec = Math.max(durationSec, lastNoteEnd, 2.0);

  const timeline = buildBeatTimeline({
    trackedBeats,
    bpm,
    beatOffsetSec,
    beatsPerMeasure,
    beatUnit,
    stepsPerBeat,
    sixteenthsPerMeasure,
    totalSec,
  });

  // Bucket notes by (measureIndex, quantizedStepInSixteenths)
  const buckets = new Map<string, TranscribedNote[]>();
  const sortedNotes = [...notes].sort((a, b) => a.startSec - b.startSec || b.confidence - a.confidence);
  for (const n of sortedNotes) {
    const rawCont = timeline.secToSixteenth(n.startSec);
    const rawSixteenth = Math.round(rawCont / gridStride) * gridStride;
    const mIdx = Math.floor(rawSixteenth / sixteenthsPerMeasure);
    if (mIdx < 0 || mIdx >= timeline.totalMeasures) continue;
    const step = rawSixteenth - mIdx * sixteenthsPerMeasure;
    const key = `${mIdx}:${step}`;
    const list = buckets.get(key);
    if (list) {
      // Avoid duplicate identical MIDI pitch inside the exact same chord slot
      if (!list.some((existing) => existing.midi === n.midi && existing.drumPiece === n.drumPiece)) {
        // Only stack into a vertical chord if the notes actually attacked close together (<=75ms)
        // OR if the finer grid slot is unavailable; keeps fast arpeggios cleaner!
        const firstInBucket = list[0];
        if (Math.abs(n.startSec - firstInBucket.startSec) <= 0.085 || gridStride === 1) {
          list.push(n);
        } else {
          // Shift late sequential arpeggio note to the next free sub-step if available
          const nextAbs = rawSixteenth + Math.max(1, gridStride >> 1);
          const nextM = Math.floor(nextAbs / sixteenthsPerMeasure);
          const nextS = nextAbs - nextM * sixteenthsPerMeasure;
          const altKey = `${nextM}:${nextS}`;
          if (nextM < timeline.totalMeasures && !buckets.has(altKey)) {
            buckets.set(altKey, [n]);
          } else {
            list.push(n);
          }
        }
      }
    } else {
      buckets.set(key, [n]);
    }
  }

  // Bucket lyrics by (measureIndex, quantizedStepInSixteenths)
  const lyricBuckets = new Map<string, string[]>();
  for (const w of lyrics) {
    const rawCont = timeline.secToSixteenth(w.startSec);
    const rawSixteenth = Math.round(rawCont / gridStride) * gridStride;
    const mIdx = Math.floor(rawSixteenth / sixteenthsPerMeasure);
    if (mIdx < 0 || mIdx >= timeline.totalMeasures) continue;
    const step = rawSixteenth - mIdx * sixteenthsPerMeasure;
    const key = `${mIdx}:${step}`;
    const list = lyricBuckets.get(key);
    if (list) list.push(w.text);
    else lyricBuckets.set(key, [w.text]);
  }

  const measures: QuantizedMeasure[] = [];

  for (let m = 0; m < timeline.totalMeasures; m++) {
    const measureBase = m * sixteenthsPerMeasure;
    const mStart = timeline.sixteenthToSec(measureBase);
    const mEnd = timeline.sixteenthToSec(measureBase + sixteenthsPerMeasure);

    // Collect occupied event steps inside this measure (scan at 1-sixteenth resolution so shifted arpeggios render!)
    const occupiedSteps: number[] = [];
    for (let s = 0; s < sixteenthsPerMeasure; s += 1) {
      if (buckets.has(`${m}:${s}`)) {
        occupiedSteps.push(s);
      }
    }

    const slots: QuantizedSlot[] = [];

    if (occupiedSteps.length === 0) {
      const parts = decomposeStepsToDurations(sixteenthsPerMeasure);
      let cursor = 0;
      for (const p of parts) {
        slots.push({
          step: cursor,
          stepLength: p.sixteenths,
          vexDuration: `${p.vexBase}${p.dotted ? 'd' : ''}r`,
          xmlType: p.xmlType,
          dotted: p.dotted,
          isRest: true,
          startSec: timeline.sixteenthToSec(measureBase + cursor),
          endSec: timeline.sixteenthToSec(measureBase + cursor + p.sixteenths),
          notes: [],
        });
        cursor += p.sixteenths;
      }
    } else {
      let cursor = 0;

      for (let idx = 0; idx < occupiedSteps.length; idx++) {
        const eventStep = occupiedSteps[idx];
        const nextStep =
          idx + 1 < occupiedSteps.length ? occupiedSteps[idx + 1] : sixteenthsPerMeasure;

        if (eventStep > cursor) {
          pushBeatAlignedRests({
            slots,
            startStep: cursor,
            endStep: eventStep,
            stepsPerBeat,
            measureBaseSixteenth: measureBase,
            sixteenthToSec: timeline.sixteenthToSec,
          });
          cursor = eventStep;
        }

        const chordNotes = buckets.get(`${m}:${eventStep}`) ?? [];
        const maxAvailable = Math.max(1, nextStep - eventStep);
        const avgDurSec =
          chordNotes.reduce((s, n) => s + n.durationSec, 0) / Math.max(1, chordNotes.length);
        const local16 = timeline.localSixteenthSec(measureBase + eventStep);
        const rawDurSteps = avgDurSec / local16;

        let desiredSteps = Math.max(
          1,
          Math.min(maxAvailable, Math.round(rawDurSteps))
        );

        // Smooth legato snapping: absorb tiny 1/16 rest gaps between consecutive notes so scores read cleanly!
        if (maxAvailable <= 4 && rawDurSteps >= maxAvailable * 0.58) {
          desiredSteps = maxAvailable;
        } else if (
          maxAvailable - desiredSteps === 1 &&
          desiredSteps >= 2 &&
          rawDurSteps >= maxAvailable - 1.45
        ) {
          desiredSteps = maxAvailable;
        }

        // Pick largest clean single rhythmic value <= desiredSteps
        const noteParts = decomposeStepsToDurations(desiredSteps);
        const primary = noteParts[0];
        const lyricHere = lyricBuckets.get(`${m}:${eventStep}`)?.join(' ');

        slots.push({
          step: eventStep,
          stepLength: primary.sixteenths,
          vexDuration: `${primary.vexBase}${primary.dotted ? 'd' : ''}`,
          xmlType: primary.xmlType,
          dotted: primary.dotted,
          isRest: false,
          startSec: timeline.sixteenthToSec(measureBase + eventStep),
          endSec: timeline.sixteenthToSec(measureBase + eventStep + primary.sixteenths),
          notes: chordNotes,
          lyricText: lyricHere,
        });
        cursor = eventStep + primary.sixteenths;
      }

      if (cursor < sixteenthsPerMeasure) {
        pushBeatAlignedRests({
          slots,
          startStep: cursor,
          endStep: sixteenthsPerMeasure,
          stepsPerBeat,
          measureBaseSixteenth: measureBase,
          sixteenthToSec: timeline.sixteenthToSec,
        });
      }
    }

    measures.push({
      measureIndex: m,
      startSec: mStart,
      endSec: mEnd,
      beatsPerMeasure,
      beatUnit,
      stepsPerBeat,
      stepsPerMeasure: sixteenthsPerMeasure,
      slots,
    });
  }

  return measures;
}
