/**
 * Fast native-C++ WebCodecs Ogg Opus audio compressor (RFC 7845).
 *
 * Compresses a 7-minute stereo AudioBuffer (~80 MB uncompressed WAV) down to
 * ~10 MB transparent 192 kbps stereo Ogg Opus in ~0.3-0.6s using Chromium's
 * built-in libopus WebCodecs AudioEncoder — 8x smaller & faster to upload!
 *
 * Returns null cleanly on browsers without WebCodecs Opus support so callers
 * fall back seamlessly to fast Int16Array WAV encoding.
 */

export interface CompressedAudioResult {
  blob: Blob;
  ext: '.ogg';
  mimeType: string;
  encodeMs: number;
}

// Standard Ogg CRC-32 lookup table (polynomial 0x04c11db7, direct/non-reflected)
const OGG_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) {
      r = (r & 0x80000000) !== 0 ? ((r << 1) ^ 0x04c11db7) >>> 0 : (r << 1) >>> 0;
    }
    table[i] = r >>> 0;
  }
  return table;
})();

function oggCrc32(bytes: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = ((crc << 8) ^ OGG_CRC_TABLE[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
  }
  return crc >>> 0;
}

function buildOggPage(
  packets: Uint8Array[],
  headerType: number,
  granulePos: bigint,
  serial: number,
  pageSequence: number
): Uint8Array {
  const lacing: number[] = [];
  let payloadLen = 0;

  for (const pkt of packets) {
    payloadLen += pkt.byteLength;
    let rem = pkt.byteLength;
    while (rem >= 255) {
      lacing.push(255);
      rem -= 255;
    }
    lacing.push(rem);
  }

  const headerLen = 27 + lacing.length;
  const page = new Uint8Array(headerLen + payloadLen);
  const view = new DataView(page.buffer);

  // Capture pattern "OggS"
  page[0] = 0x4f;
  page[1] = 0x67;
  page[2] = 0x67;
  page[3] = 0x53;
  page[4] = 0; // stream_structure_version
  page[5] = headerType;

  // 64-bit little-endian granule position
  const lo = Number(granulePos & 0xffffffffn);
  const hi = Number((granulePos >> 32n) & 0xffffffffn);
  view.setUint32(6, lo, true);
  view.setUint32(10, hi, true);

  view.setUint32(14, serial >>> 0, true);
  view.setUint32(18, pageSequence >>> 0, true);
  view.setUint32(22, 0, true); // CRC placeholder
  page[26] = lacing.length;

  for (let i = 0; i < lacing.length; i++) {
    page[27 + i] = lacing[i];
  }

  let offset = headerLen;
  for (const pkt of packets) {
    page.set(pkt, offset);
    offset += pkt.byteLength;
  }

  const crc = oggCrc32(page);
  view.setUint32(22, crc, true);
  return page;
}

function buildOpusHead(channels: number, inputSampleRate: number, preSkip = 312): Uint8Array {
  const buf = new Uint8Array(19);
  const view = new DataView(buf.buffer);
  // "OpusHead"
  buf.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64], 0);
  buf[8] = 1; // Version
  buf[9] = channels;
  view.setUint16(10, preSkip, true);
  view.setUint32(12, inputSampleRate >>> 0, true);
  view.setInt16(16, 0, true); // Output gain 0 dB
  buf[18] = 0; // Channel mapping family 0 (mono / stereo)
  return buf;
}

function buildOpusTags(vendor = 'StemForge'): Uint8Array {
  const vendorBytes = new TextEncoder().encode(vendor);
  const buf = new Uint8Array(8 + 4 + vendorBytes.length + 4);
  const view = new DataView(buf.buffer);
  // "OpusTags"
  buf.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73], 0);
  view.setUint32(8, vendorBytes.length, true);
  buf.set(vendorBytes, 12);
  view.setUint32(12 + vendorBytes.length, 0, true); // 0 user comments
  return buf;
}

function resampleChannelLinear(
  src: Float32Array,
  srcRate: number,
  dstRate: number,
  dstStart: number,
  dstCount: number,
  dst: Float32Array
): void {
  const ratio = srcRate / dstRate;
  const maxSrcIdx = src.length - 1;
  for (let i = 0; i < dstCount; i++) {
    const pos = (dstStart + i) * ratio;
    const idx = pos | 0;
    if (idx >= maxSrcIdx) {
      dst[i] = src[maxSrcIdx];
    } else {
      const frac = pos - idx;
      dst[i] = src[idx] + (src[idx + 1] - src[idx]) * frac;
    }
  }
}

/**
 * Encodes an AudioBuffer into a compact 192 kbps stereo Ogg Opus Blob via WebCodecs.
 * Returns null if WebCodecs AudioEncoder / Opus is unsupported or fails.
 */
export async function encodeAudioBufferToOggOpus(
  buffer: AudioBuffer,
  bitrate = 192_000,
  signal?: AbortSignal
): Promise<CompressedAudioResult | null> {
  if (
    typeof AudioEncoder === 'undefined' ||
    typeof AudioData === 'undefined' ||
    typeof AudioEncoder.isConfigSupported !== 'function'
  ) {
    return null;
  }

  const numChannels = Math.min(2, buffer.numberOfChannels);
  const targetSampleRate = 48000;
  const config: AudioEncoderConfig = {
    codec: 'opus',
    sampleRate: targetSampleRate,
    numberOfChannels: numChannels,
    bitrate,
  };

  try {
    const support = await AudioEncoder.isConfigSupported(config);
    if (!support.supported) return null;
  } catch {
    return null;
  }

  const t0 = performance.now();
  const packets: { data: Uint8Array; samples: number }[] = [];
  let encodeError: Error | null = null;

  const encoder = new AudioEncoder({
    output: (chunk) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      // Opus packet duration in 48 kHz samples (typically 960 = 20 ms)
      const samples =
        chunk.duration && chunk.duration > 0
          ? Math.max(120, Math.round((chunk.duration * targetSampleRate) / 1_000_000))
          : 960;
      packets.push({ data, samples });
    },
    error: (err) => {
      encodeError = err instanceof Error ? err : new Error(String(err));
    },
  });

  try {
    encoder.configure(config);

    const srcRate = buffer.sampleRate;
    const ch0 = buffer.getChannelData(0);
    const ch1 = numChannels > 1 ? buffer.getChannelData(1) : null;
    const totalDstFrames =
      srcRate === targetSampleRate
        ? buffer.length
        : Math.max(1, Math.round((buffer.length * targetSampleRate) / srcRate));

    // Feed 0.5-second planar Float32 chunks (48000 * 0.5 = 24000 frames) to keep RAM tiny
    const CHUNK_FRAMES = 24000;
    const planarBuf = new Float32Array(CHUNK_FRAMES * numChannels);
    const tmpCh0 = srcRate !== targetSampleRate ? new Float32Array(CHUNK_FRAMES) : null;
    const tmpCh1 =
      srcRate !== targetSampleRate && numChannels > 1
        ? new Float32Array(CHUNK_FRAMES)
        : null;

    for (let pos = 0; pos < totalDstFrames; pos += CHUNK_FRAMES) {
      if (signal?.aborted) {
        throw new DOMException('Separazione annullata', 'AbortError');
      }
      if (encodeError) throw encodeError;

      const count = Math.min(CHUNK_FRAMES, totalDstFrames - pos);
      const frameBuf =
        count === CHUNK_FRAMES ? planarBuf : new Float32Array(count * numChannels);

      if (srcRate === targetSampleRate) {
        frameBuf.set(ch0.subarray(pos, pos + count), 0);
        if (numChannels > 1 && ch1) {
          frameBuf.set(ch1.subarray(pos, pos + count), count);
        }
      } else {
        const dst0 = count === CHUNK_FRAMES && tmpCh0 ? tmpCh0 : new Float32Array(count);
        resampleChannelLinear(ch0, srcRate, targetSampleRate, pos, count, dst0);
        frameBuf.set(dst0, 0);
        if (numChannels > 1 && ch1) {
          const dst1 = count === CHUNK_FRAMES && tmpCh1 ? tmpCh1 : new Float32Array(count);
          resampleChannelLinear(ch1, srcRate, targetSampleRate, pos, count, dst1);
          frameBuf.set(dst1, count);
        }
      }

      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate: targetSampleRate,
        numberOfFrames: count,
        numberOfChannels: numChannels,
        timestamp: Math.round((pos * 1_000_000) / targetSampleRate),
        data: frameBuf,
      });

      encoder.encode(audioData);
      audioData.close();

      // Let encoder drain periodically so queue stays shallow on long 10-min tracks
      if (encoder.encodeQueueSize > 8) {
        await encoder.flush();
      }
    }

    await encoder.flush();
    if (encodeError) throw encodeError;
    if (packets.length === 0) return null;

    // Mux Opus packets into RFC 7845 Ogg pages
    const serial = (Math.random() * 0xffffffff) >>> 0;
    const pages: Uint8Array<ArrayBuffer>[] = [];
    let pageSeq = 0;

    // Page 0: BOS OpusHead
    pages.push(
      buildOggPage(
        [buildOpusHead(numChannels, srcRate, 312)],
        0x02,
        0n,
        serial,
        pageSeq++
      ) as Uint8Array<ArrayBuffer>
    );

    // Page 1: OpusTags
    pages.push(
      buildOggPage(
        [buildOpusTags('StemForge')],
        0x00,
        0n,
        serial,
        pageSeq++
      ) as Uint8Array<ArrayBuffer>
    );

    // Audio pages (~25 packets = 0.5s per page, well under Ogg's 255-segment limit)
    let granule = 312n; // Include pre-skip offset per RFC 7845
    const MAX_PACKETS_PER_PAGE = 25;
    let batch: Uint8Array[] = [];
    let batchSegments = 0;

    for (let i = 0; i < packets.length; i++) {
      const pkt = packets[i];
      const segsNeeded = Math.floor(pkt.data.byteLength / 255) + 1;
      const isLast = i === packets.length - 1;

      if (
        batch.length > 0 &&
        (batch.length >= MAX_PACKETS_PER_PAGE || batchSegments + segsNeeded > 250)
      ) {
        pages.push(
          buildOggPage(batch, 0x00, granule, serial, pageSeq++) as Uint8Array<ArrayBuffer>
        );
        batch = [];
        batchSegments = 0;
      }

      batch.push(pkt.data);
      batchSegments += segsNeeded;
      granule += BigInt(pkt.samples);

      if (isLast) {
        pages.push(
          buildOggPage(batch, 0x04, granule, serial, pageSeq++) as Uint8Array<ArrayBuffer>
        );
      }
    }

    const blob = new Blob(pages, { type: 'audio/ogg; codecs=opus' });
    return {
      blob,
      ext: '.ogg',
      mimeType: 'audio/ogg; codecs=opus',
      encodeMs: Math.round(performance.now() - t0),
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    return null;
  } finally {
    try {
      if (encoder.state !== 'closed') {
        encoder.close();
      }
    } catch {
      // Ignore close error
    }
  }
}
