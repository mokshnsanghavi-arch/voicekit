import { db } from '../storage/db.ts';
import {
  CACHE_NAMES,
  MODELS,
  resolveUrl,
  variantBytes,
  type ModelEntry,
  type ModelFile,
  type ModelVariant,
} from './registry.ts';

/**
 * Downloads model files straight into the Cache Storage buckets that
 * transformers.js ("transformers-cache") and kokoro-js ("kokoro-voices") read
 * from, using the exact URLs they use as keys. When a worker later loads the
 * model, every file is a cache hit, so loading makes no network requests.
 *
 * Doing the download here (rather than letting the library do it) gives us
 * an exact byte count against a known total, and a real cancel button.
 */

export interface DownloadProgress {
  loaded: number;
  total: number;
  file: string;
}

export type FileState = 'cached' | 'missing';

export interface VariantStatus {
  state: 'downloaded' | 'partial' | 'missing';
  bytesCached: number;
  bytesTotal: number;
}

/** Thrown when a file's size doesn't match the registry. */
export class SizeMismatchError extends Error {
  constructor(
    readonly file: string,
    readonly expected: number,
    readonly actual: number,
  ) {
    super(`${file}: expected ${expected} bytes, got ${actual}`);
    this.name = 'SizeMismatchError';
  }
}

export interface ManagerDeps {
  caches: CacheStorage;
  fetch: typeof fetch;
  storage?: StorageManager | undefined;
  /** Persist the completed-download record (IndexedDB in the browser). */
  recordDownload?: (model: ModelEntry, variant: ModelVariant) => Promise<void>;
  forgetDownloads?: (modelId?: string) => Promise<void>;
}

function browserDeps(): ManagerDeps {
  return {
    caches: globalThis.caches,
    fetch: globalThis.fetch.bind(globalThis),
    storage: globalThis.navigator?.storage,
    async recordDownload(model, variant) {
      await (await db()).put('downloads', {
        key: `${model.id}:${variant.id}`,
        modelId: model.id,
        variantId: variant.id,
        bytes: variantBytes(variant),
        completedAt: Date.now(),
      });
    },
    async forgetDownloads(modelId) {
      const d = await db();
      if (!modelId) return d.clear('downloads');
      for (const key of await d.getAllKeys('downloads')) {
        if (key.startsWith(`${modelId}:`)) await d.delete('downloads', key);
      }
    },
  };
}

export function createModelManager(deps: ManagerDeps = browserDeps()) {
  const fileUrl = (model: ModelEntry, f: ModelFile) => resolveUrl(model.repo, f.path);

  async function isCached(model: ModelEntry, f: ModelFile): Promise<boolean> {
    const cache = await deps.caches.open(f.cache);
    return (await cache.match(fileUrl(model, f))) !== undefined;
  }

  async function status(model: ModelEntry, variant: ModelVariant): Promise<VariantStatus> {
    let bytesCached = 0;
    let missing = 0;
    for (const f of variant.files) {
      if (await isCached(model, f)) bytesCached += f.bytes;
      else missing++;
    }
    const bytesTotal = variantBytes(variant);
    const state = missing === 0 ? 'downloaded' : bytesCached > 0 ? 'partial' : 'missing';
    return { state, bytesCached, bytesTotal };
  }

  /**
   * Download every missing file of a variant. Files already cached are skipped,
   * so a cancelled or interrupted download resumes at the next file.
   */
  async function download(
    model: ModelEntry,
    variant: ModelVariant,
    opts: { signal?: AbortSignal; onProgress?: (p: DownloadProgress) => void } = {},
  ): Promise<void> {
    const total = variantBytes(variant);
    let done = 0;
    const report = (file: string, extra = 0) => opts.onProgress?.({ loaded: done + extra, total, file });

    for (const f of variant.files) {
      opts.signal?.throwIfAborted();
      if (await isCached(model, f)) {
        done += f.bytes;
        report(f.path);
        continue;
      }
      await downloadFile(model, f, (n) => report(f.path, n), opts.signal);
      done += f.bytes;
      report(f.path);
    }
    await deps.recordDownload?.(model, variant);
    await requestPersistence();
  }

  async function downloadFile(
    model: ModelEntry,
    f: ModelFile,
    onBytes: (n: number) => void,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const url = fileUrl(model, f);
    const res = await deps.fetch(url, { signal: signal ?? null, mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${f.path}`);

    let received = 0;
    const counter = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        onBytes(received);
        controller.enqueue(chunk);
      },
    });
    const headers = new Headers({
      'content-type': res.headers.get('content-type') ?? 'application/octet-stream',
      'content-length': String(f.bytes),
    });
    const cache = await deps.caches.open(f.cache);
    // cache.put consumes the stream; if the fetch is aborted, the stream errors
    // and put() rejects without storing a partial file.
    await cache.put(url, new Response(res.body.pipeThrough(counter), { headers }));
    if (received !== f.bytes) {
      await cache.delete(url);
      throw new SizeMismatchError(f.path, f.bytes, received);
    }
  }

  async function requestPersistence(): Promise<boolean> {
    try {
      if (!deps.storage?.persist) return false;
      if (await deps.storage.persisted()) return true;
      return await deps.storage.persist();
    } catch {
      return false;
    }
  }

  /** Remove every cached file belonging to a model (all variants). */
  async function remove(model: ModelEntry): Promise<void> {
    for (const v of model.variants) {
      for (const f of v.files) {
        // Shared config files (same URL across variants) are removed once; that's fine.
        await (await deps.caches.open(f.cache)).delete(fileUrl(model, f));
      }
    }
    if (model.task === 'text-to-speech') {
      // Extra voices the user previewed are cached under the same repo.
      const voices = await deps.caches.open('kokoro-voices');
      for (const req of await voices.keys()) {
        if (req.url.startsWith(`https://huggingface.co/${model.repo}/`)) await voices.delete(req);
      }
    }
    await deps.forgetDownloads?.(model.id);
  }

  async function removeAll(): Promise<void> {
    for (const name of CACHE_NAMES) await deps.caches.delete(name);
    await deps.forgetDownloads?.();
  }

  /** Models with at least one file on this device, with the bytes they use. */
  async function listOnDevice(): Promise<{ model: ModelEntry; bytes: number; complete: boolean; variants: string[] }[]> {
    const out = [];
    for (const model of MODELS) {
      const seen = new Set<string>();
      let bytes = 0;
      let complete = false;
      const variants: string[] = [];
      for (const v of model.variants) {
        const s = await status(model, v);
        if (s.state === 'downloaded') {
          complete = true;
          variants.push(v.id);
        }
        for (const f of v.files) {
          const url = fileUrl(model, f);
          if (seen.has(url)) continue;
          seen.add(url);
          if (await isCached(model, f)) bytes += f.bytes;
        }
      }
      if (model.task === 'text-to-speech') {
        const voices = await deps.caches.open('kokoro-voices');
        for (const req of await voices.keys()) {
          if (!seen.has(req.url) && req.url.startsWith(`https://huggingface.co/${model.repo}/`)) bytes += 522_240;
        }
      }
      if (bytes > 0) out.push({ model, bytes, complete, variants });
    }
    return out;
  }

  async function estimate(): Promise<{ usage: number; quota: number; persisted: boolean } | null> {
    if (!deps.storage?.estimate) return null;
    const { usage = 0, quota = 0 } = await deps.storage.estimate();
    const persisted = deps.storage.persisted ? await deps.storage.persisted() : false;
    return { usage, quota, persisted };
  }

  return { status, download, remove, removeAll, listOnDevice, estimate, requestPersistence, fileUrl };
}

export type ModelManager = ReturnType<typeof createModelManager>;

let shared: ModelManager | null = null;
export function modelManager(): ModelManager {
  shared ??= createModelManager();
  return shared;
}
