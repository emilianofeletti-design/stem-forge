/**
 * Streaming Browser Model Cache using Origin Private File System (OPFS)
 * Streams large ONNX models (136-336 MB) chunk-by-chunk directly to disk via `.part`
 * temporary files so download memory stays tiny and subsequent runs load instantaneously.
 * Gracefully falls back to in-memory Uint8Array if OPFS is restricted (e.g. private mode).
 */

const OPFS_DIR_NAME = 'stemforge-onnx-models-v1';
const OPFS_FLUSH_BYTES = 4 * 1024 * 1024; // 4 MB coalesced writes prevent OPFS IPC throttling

export interface ModelDownloadProgress {
  phase: 'cache-hit' | 'fetching' | 'ready';
  loadedBytes: number;
  totalBytes: number;
  speedMbps?: number;
  etaSec?: number;
}

type OpfsWritable = {
  write: (data: BufferSource | Blob | string) => Promise<void>;
  close: () => Promise<void>;
};

type OpfsFileHandle = FileSystemFileHandle & {
  createWritable?: () => Promise<OpfsWritable>;
  move?: (newName: string) => Promise<void>;
};

async function getOpfsDir(): Promise<FileSystemDirectoryHandle | null> {
  try {
    if (
      typeof navigator === 'undefined' ||
      !navigator.storage ||
      typeof navigator.storage.getDirectory !== 'function'
    ) {
      return null;
    }
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(OPFS_DIR_NAME, { create: true });
  } catch {
    return null;
  }
}

async function getExistingFile(
  dir: FileSystemDirectoryHandle,
  key: string
): Promise<FileSystemFileHandle | null> {
  try {
    return await dir.getFileHandle(key);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotFoundError') return null;
    return null;
  }
}

export async function isModelCachedInOpfs(key: string): Promise<boolean> {
  const dir = await getOpfsDir();
  if (!dir) return false;
  const handle = await getExistingFile(dir, key);
  if (!handle) return false;
  try {
    const file = await handle.getFile();
    return file.size > 40_000_000;
  } catch {
    return false;
  }
}

export async function clearOpfsModelCache(): Promise<boolean> {
  try {
    if (
      typeof navigator === 'undefined' ||
      !navigator.storage ||
      typeof navigator.storage.getDirectory !== 'function'
    ) {
      return false;
    }
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(OPFS_DIR_NAME, { recursive: true });
    return true;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotFoundError') {
      return true;
    }
    return false;
  }
}

export async function loadOrFetchModelBytes(options: {
  url: string;
  cacheKey: string;
  expectedBytes: number;
  minValidBytes?: number;
  onProgress?: (p: ModelDownloadProgress) => void;
  signal?: AbortSignal;
}): Promise<Uint8Array> {
  const {
    url,
    cacheKey,
    expectedBytes,
    minValidBytes = 40_000_000,
    onProgress,
    signal,
  } = options;

  // 1. Try OPFS cache hit first (instant local read, 0 network bytes)
  const dir = await getOpfsDir();
  if (dir) {
    const existing = await getExistingFile(dir, cacheKey);
    if (existing) {
      try {
        const file = await existing.getFile();
        if (file.size >= minValidBytes) {
          onProgress?.({
            phase: 'cache-hit',
            loadedBytes: file.size,
            totalBytes: file.size,
          });
          const bytes = new Uint8Array(await file.arrayBuffer());
          onProgress?.({
            phase: 'ready',
            loadedBytes: bytes.byteLength,
            totalBytes: bytes.byteLength,
          });
          return bytes;
        }
      } catch {
        // Corrupted or unreadable cache entry -> re-download cleanly
      }
    }
  }

  // 2. Fetch model with streaming progress
  const resp = await fetch(url, { signal, mode: 'cors' });
  if (!resp.ok) {
    throw new Error(`Impossibile scaricare il modello AI (HTTP ${resp.status}).`);
  }

  const totalBytes = Number(resp.headers.get('content-length') || 0) || expectedBytes;

  // 3. Stream directly to OPFS `.part` file when writable stream is supported (Chrome/Edge/Firefox)
  if (dir && resp.body) {
    const tmpKey = `${cacheKey}.part`;
    let tmpHandle: OpfsFileHandle | null = null;
    let writable: OpfsWritable | null = null;
    try {
      tmpHandle = (await dir.getFileHandle(tmpKey, { create: true })) as OpfsFileHandle;
      if (typeof tmpHandle.createWritable === 'function') {
        writable = await tmpHandle.createWritable();
      }
    } catch {
      writable = null;
    }

    if (tmpHandle && writable) {
      const reader = resp.body.getReader();
      let loaded = 0;
      const t0 = performance.now();
      let lastReport = 0;
      // Coalesce small network chunks into 4 MB batches before writing to OPFS disk
      let pending: Uint8Array[] = [];
      let pendingBytes = 0;

      const flushPending = async () => {
        if (pendingBytes === 0) return;
        if (pending.length === 1) {
          await writable!.write(pending[0] as unknown as BufferSource);
        } else {
          const merged = new Uint8Array(pendingBytes);
          let off = 0;
          for (const part of pending) {
            merged.set(part, off);
            off += part.byteLength;
          }
          await writable!.write(merged as unknown as BufferSource);
        }
        pending = [];
        pendingBytes = 0;
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (signal?.aborted) {
            await reader.cancel();
            throw new DOMException('Separazione annullata', 'AbortError');
          }
          if (value) {
            pending.push(value);
            pendingBytes += value.byteLength;
            loaded += value.byteLength;
            if (pendingBytes >= OPFS_FLUSH_BYTES) {
              await flushPending();
            }
            const now = performance.now();
            if (now - lastReport > 140) {
              lastReport = now;
              const elapsed = Math.max(0.05, (now - t0) / 1000);
              const speedMbps = loaded / (1024 * 1024) / elapsed;
              const etaSec =
                totalBytes > loaded && loaded > 0
                  ? (elapsed * (totalBytes - loaded)) / loaded
                  : undefined;
              onProgress?.({
                phase: 'fetching',
                loadedBytes: loaded,
                totalBytes,
                speedMbps,
                etaSec,
              });
            }
          }
        }
        await flushPending();
        await writable.close();
        writable = null;
      } catch (err) {
        if (writable) {
          try {
            await writable.close();
          } catch {
            // ignore
          }
        }
        await dir.removeEntry(tmpKey).catch(() => {});
        throw err;
      }

      // Atomically promote .part -> final cacheKey
      try {
        await dir.removeEntry(cacheKey).catch(() => {});
        if (typeof tmpHandle.move === 'function') {
          await tmpHandle.move(cacheKey);
        } else {
          const finalH = (await dir.getFileHandle(cacheKey, {
            create: true,
          })) as OpfsFileHandle;
          if (typeof finalH.createWritable === 'function') {
            const w = await finalH.createWritable();
            const partBuf = await (await tmpHandle.getFile()).arrayBuffer();
            await w.write(partBuf);
            await w.close();
            await dir.removeEntry(tmpKey).catch(() => {});
          }
        }
        const finalFile = await (await dir.getFileHandle(cacheKey)).getFile();
        const bytes = new Uint8Array(await finalFile.arrayBuffer());
        onProgress?.({
          phase: 'ready',
          loadedBytes: bytes.byteLength,
          totalBytes: bytes.byteLength,
        });
        return bytes;
      } catch {
        // Fallback: read from tmpHandle directly if move failed
        const partFile = await tmpHandle.getFile();
        const bytes = new Uint8Array(await partFile.arrayBuffer());
        await dir.removeEntry(tmpKey).catch(() => {});
        onProgress?.({
          phase: 'ready',
          loadedBytes: bytes.byteLength,
          totalBytes: bytes.byteLength,
        });
        return bytes;
      }
    }
  }

  // 4. Fallback streaming into memory (Safari / private browsing without OPFS createWritable)
  let bytes: Uint8Array;
  if (resp.body) {
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    const t0 = performance.now();
    let lastReport = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (signal?.aborted) {
        await reader.cancel();
        throw new DOMException('Separazione annullata', 'AbortError');
      }
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        const now = performance.now();
        if (now - lastReport > 140) {
          lastReport = now;
          const elapsed = Math.max(0.05, (now - t0) / 1000);
          const speedMbps = loaded / (1024 * 1024) / elapsed;
          const etaSec =
            totalBytes > loaded && loaded > 0
              ? (elapsed * (totalBytes - loaded)) / loaded
              : undefined;
          onProgress?.({
            phase: 'fetching',
            loadedBytes: loaded,
            totalBytes,
            speedMbps,
            etaSec,
          });
        }
      }
    }

    bytes = new Uint8Array(loaded);
    let offset = 0;
    for (const c of chunks) {
      bytes.set(c, offset);
      offset += c.byteLength;
    }
  } else {
    bytes = new Uint8Array(await resp.arrayBuffer());
  }

  onProgress?.({
    phase: 'ready',
    loadedBytes: bytes.byteLength,
    totalBytes: bytes.byteLength,
  });
  return bytes;
}
