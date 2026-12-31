/**
 * Browser-Native Synchronized Karaoke Lyrics Transcriber
 * Uses @huggingface/transformers (Apache-2.0) + OpenAI Whisper timestamped ONNX models (MIT)
 * running directly on the isolated Vocals stem with word-level timestamps.
 * Hardened for GitHub Pages (single-threaded WASM without SharedArrayBuffer, multi-dtype fallback).
 */

import type { LyricWord, TranscriptionProgress } from '../types/transcription';
import { resampleBufferToMono } from './musicTranscriber';

export type WhisperModelChoice = 'tiny' | 'base';

const MODEL_IDS: Record<WhisperModelChoice, string> = {
  tiny: 'onnx-community/whisper-tiny_timestamped',
  base: 'onnx-community/whisper-base_timestamped',
};

type AsrPipelineFn = (
  audio: Float32Array,
  options?: Record<string, unknown>
) => Promise<{
  text?: string;
  chunks?: Array<{ text: string; timestamp: [number | null, number | null] }>;
}>;

const cachedPipelines: Partial<Record<WhisperModelChoice, AsrPipelineFn>> = {};

let lyricUid = 1;
function nextLyricId(): string {
  lyricUid += 1;
  return `lyr-${lyricUid}`;
}

export async function transcribeVocalsToLyrics(params: {
  audioBuffer: AudioBuffer;
  modelChoice: WhisperModelChoice;
  language: string; // 'auto' | 'italian' | 'english' | 'spanish' | 'french' | 'german'
  onProgress?: (p: TranscriptionProgress) => void;
}): Promise<{ words: LyricWord[]; modelId: string }> {
  const { audioBuffer, modelChoice, language, onProgress } = params;
  const modelId = MODEL_IDS[modelChoice];

  onProgress?.({
    label: `Caricamento motore Whisper (${modelChoice === 'tiny' ? 'Veloce' : 'Preciso'})...`,
    percent: 8,
  });

  let transcriber = cachedPipelines[modelChoice];
  if (!transcriber) {
    const { pipeline, env } = await import('@huggingface/transformers');
    env.allowLocalModels = false;
    env.useBrowserCache = true;

    // GitHub Pages runs without Cross-Origin Isolation (no SharedArrayBuffer):
    // force single-threaded WASM and disable relative worker proxy so it never hangs or 404s.
    const wasmEnv = (
      env as unknown as {
        backends?: { onnx?: { wasm?: { numThreads?: number; proxy?: boolean } } };
      }
    ).backends?.onnx?.wasm;
    if (wasmEnv) {
      wasmEnv.numThreads = 1;
      wasmEnv.proxy = false;
    }

    const progressCallback = (info: { status?: string; progress?: number }) => {
      if (info.status === 'progress' && typeof info.progress === 'number') {
        const pct = 10 + Math.min(50, info.progress * 0.5);
        onProgress?.({
          label: `Download modello Whisper (${Math.round(info.progress)}%)...`,
          percent: pct,
        });
      } else if (info.status === 'initiate') {
        onProgress?.({
          label: `Preparazione modello Whisper (${modelChoice})...`,
          percent: 12,
        });
      }
    };

    // Try compact quantized decoder first, then q8, then repo default so missing quant variants never 404
    const dtypeAttempts: Array<Record<string, unknown>> = [
      {
        dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
        device: 'wasm',
        progress_callback: progressCallback,
      },
      {
        dtype: 'q8',
        device: 'wasm',
        progress_callback: progressCallback,
      },
      {
        device: 'wasm',
        progress_callback: progressCallback,
      },
    ];

    let loadedPipe: unknown = null;
    let lastErr: unknown = null;
    for (const opts of dtypeAttempts) {
      try {
        loadedPipe = await pipeline('automatic-speech-recognition', modelId, opts);
        break;
      } catch (err) {
        lastErr = err;
      }
    }

    if (!loadedPipe) {
      throw lastErr instanceof Error
        ? lastErr
        : new Error('Impossibile inizializzare il modello Whisper nel browser.');
    }

    transcriber = loadedPipe as AsrPipelineFn;
    cachedPipelines[modelChoice] = transcriber;
  }

  onProgress?.({
    label: 'Ricampionamento traccia Voce a 16 kHz...',
    percent: 64,
  });
  const mono16k = await resampleBufferToMono(audioBuffer, 16000);

  onProgress?.({
    label: 'Trascrizione testo con sincronizzazione parola per parola...',
    percent: 74,
  });

  const runOpts: Record<string, unknown> = {
    return_timestamps: 'word',
    chunk_length_s: 30,
    stride_length_s: 5,
    task: 'transcribe',
  };
  if (language && language !== 'auto') {
    runOpts.language = language;
  }

  const output = await transcriber(mono16k, runOpts);
  const rawChunks = Array.isArray(output?.chunks) ? output.chunks : [];

  const words: LyricWord[] = [];
  for (let i = 0; i < rawChunks.length; i++) {
    const chunk = rawChunks[i];
    const cleanText = (chunk.text ?? '').trim();
    if (!cleanText) continue;

    // Skip Whisper non-speech bracketed annotations like [Music], (applause)
    if (/^[\[(].*[\])]$/.test(cleanText)) continue;

    const rawStart =
      typeof chunk.timestamp?.[0] === 'number' && Number.isFinite(chunk.timestamp[0])
        ? chunk.timestamp[0]
        : words.length > 0
          ? words[words.length - 1].endSec + 0.05
          : 0;

    const nextStart =
      i + 1 < rawChunks.length && typeof rawChunks[i + 1].timestamp?.[0] === 'number'
        ? (rawChunks[i + 1].timestamp[0] as number)
        : rawStart + 0.45;

    const rawEnd =
      typeof chunk.timestamp?.[1] === 'number' &&
      Number.isFinite(chunk.timestamp[1]) &&
      chunk.timestamp[1] > rawStart
        ? chunk.timestamp[1]
        : Math.max(rawStart + 0.18, Math.min(audioBuffer.duration, nextStart));

    const clampedStart = Math.max(0, Math.min(audioBuffer.duration, rawStart));
    const clampedEnd = Math.min(
      audioBuffer.duration,
      Math.max(clampedStart + 0.1, rawEnd)
    );

    words.push({
      id: nextLyricId(),
      text: cleanText,
      startSec: clampedStart,
      endSec: clampedEnd,
    });
  }

  // Fallback if Whisper returned full text without word chunks
  if (words.length === 0 && typeof output?.text === 'string' && output.text.trim()) {
    const split = output.text.trim().split(/\s+/);
    const step = audioBuffer.duration / Math.max(1, split.length);
    split.forEach((w, idx) => {
      words.push({
        id: nextLyricId(),
        text: w,
        startSec: idx * step,
        endSec: (idx + 0.9) * step,
      });
    });
  }

  onProgress?.({ label: 'Testo sincronizzato pronto', percent: 100 });
  return { words, modelId };
}
