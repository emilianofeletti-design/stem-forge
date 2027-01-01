/**
 * Pure TypeScript Exporters for Transcribed Scores (100% MIT, Zero Dependencies)
 * - Standard MIDI File (SMF Format 1 multi-track with tempo, time sig, GM instruments, drums ch 10 & lyrics)
 * - MusicXML 4.0 Score-Partwise (opens in Guitar Pro, MuseScore, TuxGuitar, Finale, Sibelius)
 * - Synchronized LRC Karaoke Lyrics (.lrc)
 */

import type { TimeSignature } from '../types/audio';
import {
  GUITAR_TUNINGS,
  type InstrumentProfile,
  type LyricWord,
  type QuantizeGrid,
  type TranscribedTrackData,
} from '../types/transcription';
import {
  detectMusicalKey,
  parseTimeSignature,
  quantizeTrackToMeasures,
} from './scoreQuantizer';
import { triggerBlobDownload } from './wavExporter';

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'trascrizione'
  );
}

function writeVarLen(value: number): number[] {
  let v = Math.max(0, Math.round(value));
  const bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

function encodeAsciiBytes(text: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    bytes.push(code < 128 ? code : 0x3f);
  }
  return bytes;
}

function uint32BE(v: number): number[] {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

function uint16BE(v: number): number[] {
  return [(v >>> 8) & 0xff, v & 0xff];
}

function gmProgramForInstrument(inst: InstrumentProfile): number {
  switch (inst) {
    case 'guitar':
      return 27; // Electric Guitar (Clean)
    case 'bass':
      return 33; // Electric Bass (Finger)
    case 'piano':
      return 0; // Acoustic Grand Piano
    case 'vocals':
      return 53; // Voice Oohs
    default:
      return 0;
  }
}

function buildMidiTrackChunk(events: Array<{ tick: number; bytes: number[] }>): number[] {
  events.sort((a, b) => a.tick - b.tick);
  const body: number[] = [];
  let lastTick = 0;

  for (const ev of events) {
    const delta = Math.max(0, ev.tick - lastTick);
    lastTick = ev.tick;
    body.push(...writeVarLen(delta), ...ev.bytes);
  }

  // End of Track meta event
  body.push(0x00, 0xff, 0x2f, 0x00);

  return [
    0x4d, 0x54, 0x72, 0x6b, // "MTrk"
    ...uint32BE(body.length),
    ...body,
  ];
}

/**
 * Exports one or multiple transcribed tracks (+ optional vocal lyrics) into a Standard MIDI File (.mid).
 */
export function exportTracksToMidi(params: {
  title: string;
  tracks: TranscribedTrackData[];
  lyrics?: LyricWord[];
  bpm: number;
  timeSignature: TimeSignature;
}): void {
  const { title, tracks, lyrics = [], bpm, timeSignature } = params;
  const ppq = 480;
  const safeBpm = Math.max(40, Math.min(240, bpm || 120));
  const microPerQuarter = Math.round(60_000_000 / safeBpm);
  const { beatsPerMeasure, beatUnit } = parseTimeSignature(timeSignature);
  const beatUnitPow = Math.max(0, Math.round(Math.log2(beatUnit)));

  const secToTick = (sec: number) => Math.max(0, Math.round((sec * safeBpm * ppq) / 60));

  // Track 0: Conductor track (tempo + time signature + title)
  const titleBytes = encodeAsciiBytes(title);
  const conductorEvents: Array<{ tick: number; bytes: number[] }> = [
    { tick: 0, bytes: [0xff, 0x03, titleBytes.length, ...titleBytes] },
    {
      tick: 0,
      bytes: [
        0xff,
        0x51,
        0x03,
        (microPerQuarter >> 16) & 0xff,
        (microPerQuarter >> 8) & 0xff,
        microPerQuarter & 0xff,
      ],
    },
    {
      tick: 0,
      bytes: [0xff, 0x58, 0x04, beatsPerMeasure, beatUnitPow, 24, 8],
    },
  ];

  const chunks: number[][] = [buildMidiTrackChunk(conductorEvents)];

  let nextMelodicChannel = 0;

  for (const t of tracks) {
    const isDrum = t.instrument === 'drums';
    let ch = 9; // GM Drum Channel 10 (0-indexed 9)
    if (!isDrum) {
      if (nextMelodicChannel === 9) nextMelodicChannel = 10;
      ch = nextMelodicChannel % 16;
      nextMelodicChannel += 1;
    }

    const nameBytes = encodeAsciiBytes(t.label);
    const evs: Array<{ tick: number; bytes: number[] }> = [
      { tick: 0, bytes: [0xff, 0x03, nameBytes.length, ...nameBytes] },
    ];

    if (!isDrum) {
      evs.push({ tick: 0, bytes: [0xc0 | ch, gmProgramForInstrument(t.instrument)] });
    }

    for (const n of t.notes) {
      const startTick = secToTick(n.startSec);
      const endTick = Math.max(startTick + 60, secToTick(n.startSec + n.durationSec));
      const pitch = Math.max(0, Math.min(127, Math.round(n.midi)));
      const vel = Math.max(25, Math.min(127, Math.round(n.velocity * 118)));

      evs.push({ tick: startTick, bytes: [0x90 | ch, pitch, vel] });
      evs.push({ tick: endTick, bytes: [0x80 | ch, pitch, 0] });
    }

    // Embed synced lyrics meta-events onto vocal track
    if (t.instrument === 'vocals' && lyrics.length > 0) {
      for (const w of lyrics) {
        const lBytes = encodeAsciiBytes(`${w.text} `);
        evs.push({
          tick: secToTick(w.startSec),
          bytes: [0xff, 0x05, lBytes.length, ...lBytes],
        });
      }
    }

    chunks.push(buildMidiTrackChunk(evs));
  }

  const header = [
    0x4d, 0x54, 0x68, 0x64, // "MThd"
    0x00, 0x00, 0x00, 0x06,
    ...uint16BE(1), // SMF Format 1 (multi-track)
    ...uint16BE(chunks.length),
    ...uint16BE(ppq),
  ];

  const totalLen = header.length + chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  out.set(header, pos);
  pos += header.length;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }

  const suffix = tracks.length === 1 ? slugify(tracks[0].label) : 'completo';
  triggerBlobDownload(
    new Blob([out], { type: 'audio/midi' }),
    `${slugify(title)}_${suffix}.mid`
  );
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function midiToXmlPitch(midi: number): { step: string; alter: number; octave: number } {
  const clamped = Math.max(21, Math.min(108, Math.round(midi)));
  const octave = Math.floor(clamped / 12) - 1;
  const map: Array<{ step: string; alter: number }> = [
    { step: 'C', alter: 0 },
    { step: 'C', alter: 1 },
    { step: 'D', alter: 0 },
    { step: 'D', alter: 1 },
    { step: 'E', alter: 0 },
    { step: 'F', alter: 0 },
    { step: 'F', alter: 1 },
    { step: 'G', alter: 0 },
    { step: 'G', alter: 1 },
    { step: 'A', alter: 0 },
    { step: 'A', alter: 1 },
    { step: 'B', alter: 0 },
  ];
  const entry = map[clamped % 12];
  return { step: entry.step, alter: entry.alter, octave };
}

function drumPieceToXmlDisplay(piece?: string): { step: string; octave: number; notehead?: string } {
  switch (piece) {
    case 'kick':
      return { step: 'F', octave: 4 };
    case 'snare':
      return { step: 'C', octave: 5 };
    case 'tom':
      return { step: 'D', octave: 5 };
    case 'crash':
      return { step: 'A', octave: 5, notehead: 'x' };
    case 'openhat':
    case 'hihat':
    default:
      return { step: 'G', octave: 5, notehead: 'x' };
  }
}

/**
 * Exports one or multiple transcribed tracks into Score-Partwise MusicXML 4.0 (.musicxml)
 * compatible with MuseScore, Guitar Pro, TuxGuitar, Finale, Sibelius, and REAPER.
 */
export function exportTracksToMusicXml(params: {
  title: string;
  tracks: TranscribedTrackData[];
  lyrics?: LyricWord[];
  durationSec: number;
  bpm: number;
  timeSignature: TimeSignature;
  beatOffsetSec: number;
  trackedBeats?: number[];
  quantize: QuantizeGrid;
}): void {
  const {
    title,
    tracks,
    lyrics = [],
    durationSec,
    bpm,
    timeSignature,
    beatOffsetSec,
    trackedBeats,
    quantize,
  } = params;

  const { beatsPerMeasure, beatUnit } = parseTimeSignature(timeSignature);
  const safeBpm = Math.max(40, Math.min(240, Math.round(bpm || 120)));

  const partListLines: string[] = [];
  const partBodyLines: string[] = [];

  tracks.forEach((t, idx) => {
    const partId = `P${idx + 1}`;
    const isTab = t.instrument === 'guitar' || t.instrument === 'bass';
    const isDrum = t.instrument === 'drums';
    const isBass = t.instrument === 'bass';
    const tuning = GUITAR_TUNINGS[t.tuningId];
    const detectedKey = isDrum ? null : detectMusicalKey(t.notes);

    partListLines.push(
      `    <score-part id="${partId}">`,
      `      <part-name>${escapeXml(t.label)}</part-name>`,
      `    </score-part>`
    );

    const measures = quantizeTrackToMeasures({
      notes: t.notes,
      lyrics: t.instrument === 'vocals' ? lyrics : [],
      durationSec,
      bpm: safeBpm,
      timeSignature,
      beatOffsetSec,
      trackedBeats,
      quantize,
    });

    const mLines: string[] = [`  <part id="${partId}">`];

    measures.forEach((measure, mIdx) => {
      mLines.push(`    <measure number="${mIdx + 1}">`);

      if (mIdx === 0) {
        mLines.push(`      <attributes>`);
        mLines.push(`        <divisions>4</divisions>`); // 4 divisions per quarter = 16th resolution
        mLines.push(`        <key><fifths>${detectedKey ? detectedKey.fifths : 0}</fifths></key>`);
        mLines.push(
          `        <time><beats>${beatsPerMeasure}</beats><beat-type>${beatUnit}</beat-type></time>`
        );

        if (isDrum) {
          mLines.push(`        <clef><sign>percussion</sign><line>2</line></clef>`);
        } else if (isTab) {
          mLines.push(`        <clef><sign>TAB</sign><line>5</line></clef>`);
          mLines.push(`        <staff-details>`);
          mLines.push(`          <staff-lines>${tuning.openMidi.length}</staff-lines>`);
          // MusicXML staff-tuning lines are numbered from bottom (lowest pitch) to top (highest pitch)
          const bottomToTop = [...tuning.openMidi].reverse();
          bottomToTop.forEach((openM, lineIdx) => {
            const p = midiToXmlPitch(openM);
            mLines.push(
              `          <staff-tuning line="${lineIdx + 1}"><tuning-step>${p.step}</tuning-step>${
                p.alter ? `<tuning-alter>${p.alter}</tuning-alter>` : ''
              }<tuning-octave>${p.octave}</tuning-octave></staff-tuning>`
            );
          });
          mLines.push(`        </staff-details>`);
        } else if (isBass) {
          mLines.push(`        <clef><sign>F</sign><line>4</line></clef>`);
        } else {
          mLines.push(`        <clef><sign>G</sign><line>2</line></clef>`);
        }

        mLines.push(`      </attributes>`);
        mLines.push(`      <direction placement="above">`);
        mLines.push(
          `        <direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${safeBpm}</per-minute></metronome></direction-type>`
        );
        mLines.push(`        <sound tempo="${safeBpm}"/>`);
        mLines.push(`      </direction>`);
      }

      for (const slot of measure.slots) {
        if (slot.isRest || slot.notes.length === 0) {
          mLines.push(`      <note>`);
          mLines.push(`        <rest/>`);
          mLines.push(`        <duration>${slot.stepLength}</duration>`);
          mLines.push(`        <type>${slot.xmlType}</type>`);
          if (slot.dotted) mLines.push(`        <dot/>`);
          mLines.push(`      </note>`);
        } else {
          slot.notes.forEach((n, nIdx) => {
            mLines.push(`      <note>`);
            if (nIdx > 0) mLines.push(`        <chord/>`);

            if (isDrum) {
              const dp = drumPieceToXmlDisplay(n.drumPiece);
              mLines.push(
                `        <unpitched><display-step>${dp.step}</display-step><display-octave>${dp.octave}</display-octave></unpitched>`
              );
            } else {
              const p = midiToXmlPitch(n.midi);
              mLines.push(
                `        <pitch><step>${p.step}</step>${
                  p.alter ? `<alter>${p.alter}</alter>` : ''
                }<octave>${p.octave}</octave></pitch>`
              );
            }

            mLines.push(`        <duration>${slot.stepLength}</duration>`);
            mLines.push(`        <type>${slot.xmlType}</type>`);
            if (slot.dotted) mLines.push(`        <dot/>`);

            if (isDrum) {
              const dp = drumPieceToXmlDisplay(n.drumPiece);
              if (dp.notehead) {
                mLines.push(`        <notehead>${dp.notehead}</notehead>`);
              }
            }

            if (isTab && n.string !== undefined && n.fret !== undefined) {
              mLines.push(
                `        <notations><technical><string>${n.string}</string><fret>${n.fret}</fret></technical></notations>`
              );
            }

            if (nIdx === 0 && slot.lyricText) {
              mLines.push(
                `        <lyric number="1"><syllabic>single</syllabic><text>${escapeXml(
                  slot.lyricText
                )}</text></lyric>`
              );
            }

            mLines.push(`      </note>`);
          });
        }
      }

      mLines.push(`    </measure>`);
    });

    mLines.push(`  </part>`);
    partBodyLines.push(mLines.join('\n'));
  });

  const xml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">`,
    `<score-partwise version="4.0">`,
    `  <work><work-title>${escapeXml(title)}</work-title></work>`,
    `  <identification><encoding><software>StemForge</software></encoding></identification>`,
    `  <part-list>`,
    ...partListLines,
    `  </part-list>`,
    ...partBodyLines,
    `</score-partwise>`,
  ].join('\n');

  const suffix = tracks.length === 1 ? slugify(tracks[0].label) : 'completo';
  triggerBlobDownload(
    new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml' }),
    `${slugify(title)}_${suffix}.musicxml`
  );
}

function formatLrcTimestamp(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const wholeSec = Math.floor(rem);
  const hundredths = Math.floor((rem - wholeSec) * 100);
  return `[${String(mins).padStart(2, '0')}:${String(wholeSec).padStart(2, '0')}.${String(
    hundredths
  ).padStart(2, '0')}]`;
}

/**
 * Groups LyricWord[] into natural musical lines (splitting on >= 1.1s pauses or ~8 words per line)
 * and exports a standard synchronized .lrc karaoke file.
 */
export function groupLyricsIntoLines(words: LyricWord[]): Array<{
  startSec: number;
  endSec: number;
  words: LyricWord[];
}> {
  if (words.length === 0) return [];
  const lines: Array<{ startSec: number; endSec: number; words: LyricWord[] }> = [];
  let current: LyricWord[] = [];

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const prev = current[current.length - 1];
    const gap = prev ? w.startSec - prev.endSec : 0;
    const prevEndsSentence = prev ? /[.!?]$/.test(prev.text) : false;

    if (current.length > 0 && (gap >= 1.15 || current.length >= 9 || prevEndsSentence)) {
      lines.push({
        startSec: current[0].startSec,
        endSec: current[current.length - 1].endSec,
        words: current,
      });
      current = [w];
    } else {
      current.push(w);
    }
  }

  if (current.length > 0) {
    lines.push({
      startSec: current[0].startSec,
      endSec: current[current.length - 1].endSec,
      words: current,
    });
  }
  return lines;
}

export function exportLyricsToLrc(title: string, words: LyricWord[]): void {
  const lines = groupLyricsIntoLines(words);
  const header = [`[ti:${title}]`, `[by:StemForge]`];
  const body = lines.map(
    (line) => `${formatLrcTimestamp(line.startSec)}${line.words.map((w) => w.text).join(' ')}`
  );
  const content = [...header, '', ...body].join('\n');
  triggerBlobDownload(
    new Blob([content], { type: 'text/plain;charset=utf-8' }),
    `${slugify(title)}_testo.lrc`
  );
}
