import { env } from '@huggingface/transformers';
import { MAX_ONNX_THREADS } from '../guard/limits.ts';

/**
 * Call once at the top of every model worker, before loading anything.
 *
 * - wasmPaths: transformers.js defaults to loading ONNX Runtime from
 *   cdn.jsdelivr.net. We serve the same files from /ort/ (copied there by
 *   scripts/copy-ort.mjs), so no third-party host is ever contacted.
 * - numThreads: multi-threaded WASM needs SharedArrayBuffer, which needs the
 *   page to be cross-origin isolated (COOP/COEP headers in public/_headers).
 *   Without it we fall back to one thread rather than failing.
 */
export function configureOnnx(): { threads: number } {
  env.allowLocalModels = false;
  env.allowRemoteModels = true;
  env.useBrowserCache = true;
  const wasm = env.backends.onnx.wasm;
  if (!wasm) throw new Error('ONNX Runtime WASM backend is missing');
  wasm.wasmPaths = `/ort/transformers-${env.version}/`;
  wasm.proxy = false;
  const isolated = (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;
  const cores = globalThis.navigator?.hardwareConcurrency ?? 1;
  const threads = isolated ? Math.max(1, Math.min(MAX_ONNX_THREADS, cores - 1)) : 1;
  wasm.numThreads = threads;
  return { threads };
}
