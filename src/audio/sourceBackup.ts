import { encodeAudioBufferToWav } from './wavExporter';
import { decodeWavFast } from './wavDecoder';

export interface SavedSourceMeta {
  title: string;
  artist: string;
  sourceType: 'youtube' | 'file' | 'capture';
  sourceUrl?: string;
  thumbnailUrl?: string;
  duration: number;
  savedAt: number;
}

const BACKUP_DIR_NAME = 'stemforge-source-backup';
const WAV_FILE_NAME = 'last-source.wav';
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
  preEncodedWav?: Blob
): Promise<boolean> {
  try {
    const dir = await getBackupDir(true);
    if (!dir) return false;

    const wavBlob = preEncodedWav ?? encodeAudioBufferToWav(buffer);
    const wavHandle = await dir.getFileHandle(WAV_FILE_NAME, { create: true });
    const wavStream = await wavHandle.createWritable();
    await wavStream.write(wavBlob);
    await wavStream.close();

    const fullMeta: SavedSourceMeta = {
      ...meta,
      duration: buffer.duration,
      savedAt: Date.now(),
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
    // Verify WAV file actually exists too
    await dir.getFileHandle(WAV_FILE_NAME);
    const metaHandle = await dir.getFileHandle(META_FILE_NAME);
    const file = await metaHandle.getFile();
    const raw = await file.text();
    const parsed = JSON.parse(raw) as SavedSourceMeta;
    if (!parsed || typeof parsed.title !== 'string' || typeof parsed.duration !== 'number') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function loadSavedSourceBackup(
  audioCtx: BaseAudioContext
): Promise<{ buffer: AudioBuffer; meta: SavedSourceMeta; wavBlob: Blob } | null> {
  try {
    const dir = await getBackupDir(false);
    if (!dir) return null;
    const metaHandle = await dir.getFileHandle(META_FILE_NAME);
    const metaFile = await metaHandle.getFile();
    const meta = JSON.parse(await metaFile.text()) as SavedSourceMeta;

    const wavHandle = await dir.getFileHandle(WAV_FILE_NAME);
    const wavFile = await wavHandle.getFile();
    const bytes = await wavFile.arrayBuffer();
    const buffer = await decodeWavFast(audioCtx, bytes);
    return { buffer, meta, wavBlob: wavFile };
  } catch {
    return null;
  }
}

export async function getSavedSourceBackupWavBlob(): Promise<{
  blob: Blob;
  title: string;
} | null> {
  try {
    const dir = await getBackupDir(false);
    if (!dir) return null;
    const metaHandle = await dir.getFileHandle(META_FILE_NAME);
    const meta = JSON.parse(await (await metaHandle.getFile()).text()) as SavedSourceMeta;
    const wavHandle = await dir.getFileHandle(WAV_FILE_NAME);
    const wavFile = await wavHandle.getFile();
    return { blob: wavFile, title: meta.title || 'audio-registrato' };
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
