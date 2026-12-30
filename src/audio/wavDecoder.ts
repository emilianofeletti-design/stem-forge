/**
 * Fast, zero-IPC PCM WAV decoder for Web Audio API.
 *
 * Chrome's native `AudioContext.decodeAudioData()` copies large 70-100 MB WAV
 * ArrayBuffers across IPC and resamples them, which can freeze the tab for
 * 30-60 seconds and spike RAM by 1+ GB on 8 GB laptops.
 *
 * Parsing standard PCM (16-bit int, 24-bit int, 32-bit float) directly in JS
 * takes ~30-50 ms per 74 MB stem with zero IPC overhead, falling back cleanly
 * to `audioCtx.decodeAudioData()` for compressed or exotic WAV formats.
 */
export async function decodeWavFast(
  audioCtx: BaseAudioContext,
  arrayBuffer: ArrayBuffer
): Promise<AudioBuffer> {
  try {
    const parsed = tryParsePcmWav(audioCtx, arrayBuffer);
    if (parsed) return parsed;
  } catch {
    // Fall back to native browser decoder below
  }
  return await audioCtx.decodeAudioData(arrayBuffer.slice(0));
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

function tryParsePcmWav(
  audioCtx: BaseAudioContext,
  arrayBuffer: ArrayBuffer
): AudioBuffer | null {
  if (arrayBuffer.byteLength < 44) return null;
  const view = new DataView(arrayBuffer);

  if (readAscii(view, 0, 4) !== 'RIFF' || readAscii(view, 8, 4) !== 'WAVE') {
    return null;
  }

  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  const totalBytes = arrayBuffer.byteLength;

  while (offset + 8 <= totalBytes) {
    const chunkId = readAscii(view, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;

    if (chunkId === 'fmt ' && chunkSize >= 16 && bodyStart + 16 <= totalBytes) {
      audioFormat = view.getUint16(bodyStart, true);
      numChannels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      bitsPerSample = view.getUint16(bodyStart + 14, true);
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      dataSize = Math.min(chunkSize, totalBytes - bodyStart);
      break;
    }

    // RIFF chunks are word-aligned (padded to even byte boundary)
    const advance = chunkSize + (chunkSize & 1);
    if (advance < 0 || bodyStart + advance > totalBytes + 1) break;
    offset = bodyStart + advance;
  }

  // Only handle standard uncompressed PCM (1) or IEEE float (3)
  const isPcm16 = audioFormat === 1 && bitsPerSample === 16;
  const isPcm24 = audioFormat === 1 && bitsPerSample === 24;
  const isFloat32 = audioFormat === 3 && bitsPerSample === 32;

  if (
    (!isPcm16 && !isPcm24 && !isFloat32) ||
    numChannels < 1 ||
    numChannels > 2 ||
    sampleRate < 8000 ||
    sampleRate > 192000 ||
    dataOffset < 0 ||
    dataSize <= 0
  ) {
    return null;
  }

  const bytesPerSample = bitsPerSample / 8;
  const frameBytes = bytesPerSample * numChannels;
  const numFrames = Math.floor(dataSize / frameBytes);
  if (numFrames <= 0) return null;

  const buffer = audioCtx.createBuffer(numChannels, numFrames, sampleRate);
  const ch0 = buffer.getChannelData(0);
  const ch1 = numChannels > 1 ? buffer.getChannelData(1) : null;

  if (isPcm16) {
    const scale = 1 / 32768;
    // Fast path using typed Int16Array when byte offset is 2-byte aligned (standard WAV = 44)
    if ((dataOffset & 1) === 0) {
      const pcm = new Int16Array(arrayBuffer, dataOffset, numFrames * numChannels);
      if (numChannels === 2 && ch1) {
        for (let i = 0, j = 0; i < numFrames; i++, j += 2) {
          ch0[i] = pcm[j] * scale;
          ch1[i] = pcm[j + 1] * scale;
        }
      } else {
        for (let i = 0; i < numFrames; i++) {
          ch0[i] = pcm[i] * scale;
        }
      }
    } else {
      let pos = dataOffset;
      if (numChannels === 2 && ch1) {
        for (let i = 0; i < numFrames; i++) {
          ch0[i] = view.getInt16(pos, true) * scale;
          ch1[i] = view.getInt16(pos + 2, true) * scale;
          pos += 4;
        }
      } else {
        for (let i = 0; i < numFrames; i++) {
          ch0[i] = view.getInt16(pos, true) * scale;
          pos += 2;
        }
      }
    }
    return buffer;
  }

  if (isFloat32) {
    const isLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
    if (isLittleEndian && (dataOffset & 3) === 0) {
      const f32 = new Float32Array(arrayBuffer, dataOffset, numFrames * numChannels);
      if (numChannels === 2 && ch1) {
        for (let i = 0, j = 0; i < numFrames; i++, j += 2) {
          ch0[i] = f32[j];
          ch1[i] = f32[j + 1];
        }
      } else {
        ch0.set(f32);
      }
    } else {
      let pos = dataOffset;
      if (numChannels === 2 && ch1) {
        for (let i = 0; i < numFrames; i++) {
          ch0[i] = view.getFloat32(pos, true);
          ch1[i] = view.getFloat32(pos + 4, true);
          pos += 8;
        }
      } else {
        for (let i = 0; i < numFrames; i++) {
          ch0[i] = view.getFloat32(pos, true);
          pos += 4;
        }
      }
    }
    return buffer;
  }

  // 24-bit signed little-endian PCM
  const bytes = new Uint8Array(arrayBuffer, dataOffset, numFrames * frameBytes);
  const scale24 = 1 / 8388608;
  let bPos = 0;
  if (numChannels === 2 && ch1) {
    for (let i = 0; i < numFrames; i++) {
      let v0 = bytes[bPos] | (bytes[bPos + 1] << 8) | (bytes[bPos + 2] << 16);
      if (v0 & 0x800000) v0 |= 0xff000000;
      let v1 = bytes[bPos + 3] | (bytes[bPos + 4] << 8) | (bytes[bPos + 5] << 16);
      if (v1 & 0x800000) v1 |= 0xff000000;
      ch0[i] = v0 * scale24;
      ch1[i] = v1 * scale24;
      bPos += 6;
    }
  } else {
    for (let i = 0; i < numFrames; i++) {
      let v0 = bytes[bPos] | (bytes[bPos + 1] << 8) | (bytes[bPos + 2] << 16);
      if (v0 & 0x800000) v0 |= 0xff000000;
      ch0[i] = v0 * scale24;
      bPos += 3;
    }
  }
  return buffer;
}
