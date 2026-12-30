/**
 * Shared runtime health tracker for onnxruntime-web WebGPU sessions.
 * Prevents crashes caused by GPU VRAM exhaustion, Windows TDR watchdog timeouts,
 * or software fallback adapters ("Device was lost before MapAsync completed").
 */

let webgpuBroken = false;
let cachedWebGpuPromise: Promise<boolean> | null = null;

export function isWebGpuBroken(): boolean {
  return webgpuBroken;
}

export function markWebGpuBroken(): void {
  webgpuBroken = true;
  cachedWebGpuPromise = Promise.resolve(false);
}

export function isWebGpuDeviceLostError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    /device\s+was\s+lost/i.test(msg) ||
    /MapAsyncStatus/i.test(msg) ||
    /mapAsync/i.test(msg) ||
    /buffer_manager\.cc/i.test(msg) ||
    /GPUBuffer/i.test(msg) ||
    (/webgpu/i.test(msg) && /OrtRun|failed to execute|lost/i.test(msg))
  );
}

/**
 * Detects hardware WebGPU availability once per session, skipping software fallback adapters
 * (e.g. SwiftShader) and permanently avoiding WebGPU after a device-lost event.
 */
export async function detectSafeWebGpu(): Promise<boolean> {
  if (webgpuBroken) return false;
  if (cachedWebGpuPromise) return cachedWebGpuPromise;

  cachedWebGpuPromise = (async () => {
    try {
      const nav = navigator as Navigator & {
        gpu?: {
          requestAdapter: () => Promise<{ isFallbackAdapter?: boolean } | null>;
        };
      };
      if (!nav.gpu) return false;
      const adapter = await nav.gpu.requestAdapter();
      if (!adapter) return false;
      if ((adapter as { isFallbackAdapter?: boolean }).isFallbackAdapter === true) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  })();

  return cachedWebGpuPromise;
}
