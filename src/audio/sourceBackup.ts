import { encodeAudioBufferToWav } from './wavExporter';
import { decodeWavFast } from './wavDecoder';
import { encodeAudioBufferToOggOpus } from './opusEncoder';

export interface SavedSourceMeta {
  title: string;
  artist: string;
  sourceType: 'youtube' | 'file' | 'capture';
  sourceUrl?: string;
  thumbnailUrl?: string;
  duration: number;
  savedAt: number;
  fileName?: string;
  ext?: string;
}

const BACKUP_DIR_NAME = 'stemforge-source-backup';
const LEGACY_WAV_FILE = 'last-source.wav';
const OPUS_FILE = 'last-source.ogg';
const META_FILE_NAME = 'last-source.json';

async function getBackupDir(create: boolean): Promise<FileSystemDirectoryHandle | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
      return null;
    }
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(BACKUP_DIR_NAME, { create });
  } catch {
    return null;
  }
}

export async function saveSourceBackup(
  buffer: AudioBuffer,
  meta: Omit<SavedSourceMeta, 'duration' | 'savedAt'>,
  preEncodedBlob?: Blob,
  preEncodedExt?: string
): Promise<boolean> {
  try {
    const dir = await getBackupDir(true);
    if (!dir) return false;

    let blobToSave: Blob;
    let ext = (preEncodedExt || '').toLowerCase();

    if (preEncodedBlob && preEncodedBlob.size > 0 && ext && ext !== '.wav' && ext !== '.flac') {
      blobToSave = preEncodedBlob;
    } else {
      // Compress backup to ~10 MB Ogg Opus via WebCodecs (8x smaller & faster than 80 MB WAV!)
      const compressed = await encodeAudioBufferToOggOpus(buffer, 192_000);
      if (compressed && compressed.blob.size > 0) {
        blobToSave = compressed.blob;
        ext = '.ogg';
      } else {
        blobToSave = preEncodedBlob && ext === '.wav' ? preEncodedBlob : encodeAudioBufferToWav(buffer);
        ext = '.wav';
      }
    }

    const fileName = ext === '.wav' ? LEGACY_WAV_FILE : ext === '.ogg' ? OPUS_FILE : `last-source${ext}`;
    const audioHandle = await dir.getFileHandle(fileName, { create: true });
    const audioStream = await audioHandle.createWritable();
    await audioStream.write(blobToSave);
    await audioStream.close();

    // Remove any previous backup file with a different extension so only 1 slot is ever stored
    for (const stale of [LEGACY_WAV_FILE, OPUS_FILE]) {
      if (stale !== fileName) {
        try {
          await dir.removeEntry(stale);
        } catch {
          // Ignore if absent
        }
      }
    }

    const fullMeta: SavedSourceMeta = {
      ...meta,
      duration: buffer.duration,
      savedAt: Date.now(),
      fileName,
      ext,
    };
    const metaHandle = await dir.getFileHandle(META_FILE_NAME, { create: true });
    const metaStream = await metaHandle.createWritable();
    await metaStream.write(JSON.stringify(fullMeta));
    await metaStream.close();
    return true;
  } catch {
    return false;
  }
}

export async function getSavedSourceBackupMeta(): Promise<SavedSourceMeta | null> {
  try {
    const dir = await getBackupDir(false);
    if (!dir) return null;
    const metaHandle = await dir.getFileHandle(META_FILE_NAME);
    const file = await metaHandle.getFile();
    const raw = await file.text();
    const parsed = JSON.parse(raw) as SavedSourceMeta;
    if (!parsed || typeof parsed.title !== 'string' || typeof parsed.duration !== 'number') {
      return null;
    }
    const targetFile = parsed.fileName || LEGACY_WAV_FILE;
    await dir.getFileHandle(targetFile);
    return parsed;
  } catch {
    return null;
  }
}

export async function loadSavedSourceBackup(
  audioCtx: BaseAudioContext
): Promise<{ buffer: AudioBuffer; meta: SavedSourceMeta; rawBlob: Blob; rawExt: string } | null> {
  try {
    const dir = await getBackupDir(false);
    if (!dir) return null;
    const metaHandle = await dir.getFileHandle(META_FILE_NAME);
    const metaFile = await metaHandle.getFile();
    const meta = JSON.parse(await metaFile.text()) as SavedSourceMeta;

    const targetFile = meta.fileName || LEGACY_WAV_FILE;
    const rawExt = (meta.ext || (targetFile.endsWith('.ogg') ? '.ogg' : '.wav')).toLowerCase();
    const audioHandle = await dir.getFileHandle(targetFile);
    const audioFile = await audioHandle.getFile();
    const bytes = await audioFile.arrayBuffer();
    const buffer =
      rawExt === '.wav'
        ? await decodeWavFast(audioCtx, bytes)
        : await audioCtx.decodeAudioData(bytes.slice(0));
    return { buffer, meta, rawBlob: audioFile, rawExt };
  } catch {
    return null;
  }
}

export async function getSavedSourceBackupWavBlob(
  audioCtx: BaseAudioContext
): Promise<{ blob: Blob; title: string } | null> {
  try {
    const dir = await getBackupDir(false);
    if (!dir) return null;
    const metaHandle = await dir.getFileHandle(META_FILE_NAME);
    const meta = JSON.parse(await (await metaHandle.getFile()).text()) as SavedSourceMeta;
    const targetFile = meta.fileName || LEGACY_WAV_FILE;
    const rawExt = (meta.ext || (targetFile.endsWith('.ogg') ? '.ogg' : '.wav')).toLowerCase();
    const audioHandle = await dir.getFileHandle(targetFile);
    const audioFile = await audioHandle.getFile();
    if (rawExt === '.wav') {
      return { blob: audioFile, title: meta.title || 'audio-registrato' };
    }
    const bytes = await audioFile.arrayBuffer();
    const decoded = await audioCtx.decodeAudioData(bytes.slice(0));
    return {
      blob: encodeAudioBufferToWav(decoded),
      title: meta.title || 'audio-registrato',
    };
  } catch {
    return null;
  }
}

export async function clearSavedSourceBackup(): Promise<void> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return;
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(BACKUP_DIR_NAME, { recursive: true });
  } catch {
    // Ignore if already absent
  }
}
