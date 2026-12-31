/**
 * Beat & Measure Quantizer
 * Converts continuous-time TranscribedNote[] + LyricWord[] into clean rhythmic measures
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

function pushBeatAlignedRests(params: {
  slots: QuantizedSlot[];
  startStep: number;
  endStep: number;
  stepsPerBeat: number;
  mStart: number;
  sixteenthSec: number;
}): void {
  const { slots, startStep, endStep, stepsPerBeat, mStart, sixteenthSec } = params;
  let cursor = startStep;
  const safeBeat = Math.max(2, stepsPerBeat);

  while (cursor < endStep) {
    const rem = endStep - cursor;
    // If cursor is off-beat and gap crosses the next beat boundary, fill up to the beat first
    const offsetInBeat = cursor % safeBeat;
    let chunkSize = rem;
    if (offsetInBeat !== 0 && cursor + (safeBeat - offsetInBeat) < endStep) {
      chunkSize = safeBeat - offsetInBeat;
    } else if (offsetInBeat === 0 && rem > safeBeat && rem % safeBeat !== 0) {
      // Keep whole beats grouped before any fractional tail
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
        startSec: mStart + cursor * sixteenthSec,
        endSec: mStart + (cursor + rp.sixteenths) * sixteenthSec,
        notes: [],
      });
      cursor += rp.sixteenths;
    }
  }
}

/**
 * Quantizes notes (and optional vocal lyrics) into full, exact-tick measures.
 */
export function quantizeTrackToMeasures(params: {
  notes: TranscribedNote[];
  lyrics?: LyricWord[];
  durationSec: number;
  bpm: number;
  timeSignature: TimeSignature;
  beatOffsetSec: number;
  quantize: QuantizeGrid;
}): QuantizedMeasure[] {
  const { notes, lyrics = [], durationSec, bpm, timeSignature, beatOffsetSec, quantize } =
    params;

  const safeBpm = Math.max(40, Math.min(240, bpm || 120));
  const { beatsPerMeasure, beatUnit } = parseTimeSignature(timeSignature);

  // Duration of one quarter note in seconds
  const quarterSec = 60 / safeBpm;
  // Duration of one beat in the time signature (e.g., 8th in 6/8 or quarter in 4/4)
  const beatSec = quarterSec * (4 / beatUnit);
  const measureSec = beatSec * beatsPerMeasure;

  // Always represent internal grid in 16th-note units (1 quarter = 4 sixteenths)
  const sixteenthsPerMeasure = Math.max(
    4,
    Math.round(beatsPerMeasure * (16 / beatUnit))
  );
  const stepsPerBeat = Math.max(2, Math.round(16 / beatUnit));
  const sixteenthSec = measureSec / sixteenthsPerMeasure;

  // Snap stride in 16th units: 1/4 -> 4, 1/8 -> 2, 1/16 -> 1
  const gridStride = quantize === 4 ? 4 : quantize === 8 ? 2 : 1;

  const lastNoteEnd = notes.reduce(
    (max, n) => Math.max(max, n.startSec + n.durationSec),
    0
  );
  const totalSec = Math.max(durationSec, lastNoteEnd, measureSec);
  const totalMeasures = Math.max(
    1,
    Math.min(180, Math.ceil(Math.max(0.1, totalSec - beatOffsetSec) / measureSec))
  );

  // Bucket notes by (measureIndex, quantizedStepInSixteenths)
  const buckets = new Map<string, TranscribedNote[]>();
  for (const n of notes) {
    const relSec = Math.max(0, n.startSec - beatOffsetSec);
    const rawSixteenth = Math.round(relSec / sixteenthSec / gridStride) * gridStride;
    const mIdx = Math.floor(rawSixteenth / sixteenthsPerMeasure);
    if (mIdx < 0 || mIdx >= totalMeasures) continue;
    const step = rawSixteenth - mIdx * sixteenthsPerMeasure;
    const key = `${mIdx}:${step}`;
    const list = buckets.get(key);
    if (list) {
      // Avoid duplicate identical MIDI pitch inside the exact same chord slot
      if (!list.some((existing) => existing.midi === n.midi && existing.drumPiece === n.drumPiece)) {
        list.push(n);
      }
    } else {
      buckets.set(key, [n]);
    }
  }

  // Bucket lyrics by (measureIndex, quantizedStepInSixteenths)
  const lyricBuckets = new Map<string, string[]>();
  for (const w of lyrics) {
    const relSec = Math.max(0, w.startSec - beatOffsetSec);
    const rawSixteenth = Math.round(relSec / sixteenthSec / gridStride) * gridStride;
    const mIdx = Math.floor(rawSixteenth / sixteenthsPerMeasure);
    if (mIdx < 0 || mIdx >= totalMeasures) continue;
    const step = rawSixteenth - mIdx * sixteenthsPerMeasure;
    const key = `${mIdx}:${step}`;
    const list = lyricBuckets.get(key);
    if (list) list.push(w.text);
    else lyricBuckets.set(key, [w.text]);
  }

  const measures: QuantizedMeasure[] = [];

  for (let m = 0; m < totalMeasures; m++) {
    const mStart = beatOffsetSec + m * measureSec;
    const mEnd = mStart + measureSec;

    // Collect occupied event steps inside this measure
    const occupiedSteps: number[] = [];
    for (let s = 0; s < sixteenthsPerMeasure; s += gridStride) {
      if (buckets.has(`${m}:${s}`)) {
        occupiedSteps.push(s);
      }
    }

    const slots: QuantizedSlot[] = [];

    if (occupiedSteps.length === 0) {
      // Full-measure rest cleanly split into exact measure ticks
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
          startSec: mStart + cursor * sixteenthSec,
          endSec: mStart + (cursor + p.sixteenths) * sixteenthSec,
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

        // Fill leading rest gap before eventStep using clean beat boundaries
        if (eventStep > cursor) {
          pushBeatAlignedRests({
            slots,
            startStep: cursor,
            endStep: eventStep,
            stepsPerBeat,
            mStart,
            sixteenthSec,
          });
          cursor = eventStep;
        }

        const chordNotes = buckets.get(`${m}:${eventStep}`) ?? [];
        const maxAvailable = Math.max(1, nextStep - eventStep);
        const avgDurSec =
          chordNotes.reduce((s, n) => s + n.durationSec, 0) / Math.max(1, chordNotes.length);
        let desiredSteps = Math.max(
          gridStride,
          Math.min(maxAvailable, Math.round(avgDurSec / sixteenthSec))
        );

        // Snap legato notes cleanly to nextStep when only 1 tiny leftover step remains (avoids messy 1/16 rests!)
        if (maxAvailable - desiredSteps === 1 && desiredSteps >= 2 && avgDurSec / sixteenthSec >= maxAvailable - 1.35) {
          desiredSteps = maxAvailable;
        }

        // Pick largest clean single duration <= desiredSteps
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
          startSec: mStart + eventStep * sixteenthSec,
          endSec: mStart + (eventStep + primary.sixteenths) * sixteenthSec,
          notes: chordNotes,
          lyricText: lyricHere,
        });
        cursor = eventStep + primary.sixteenths;
      }

      // Fill trailing rest until end of measure using clean beat boundaries
      if (cursor < sixteenthsPerMeasure) {
        pushBeatAlignedRests({
          slots,
          startStep: cursor,
          endStep: sixteenthsPerMeasure,
          stepsPerBeat,
          mStart,
          sixteenthSec,
        });
      }
    }

    measures.push({
      measureIndex: m,
      startSec: mStart,
      endSec: mEnd,
      beatsPerMeasure,
      beatUnit,
      stepsPerBeat: Math.round(16 / beatUnit),
      stepsPerMeasure: sixteenthsPerMeasure,
      slots,
    });
  }

  return measures;
}
