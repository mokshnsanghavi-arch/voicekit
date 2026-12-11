import { describe, expect, it, vi } from 'vitest';
import { createModelManager, SizeMismatchError, type ManagerDeps } from '../../src/lib/models/manager.ts';
import { getModel, getVariant, resolveUrl, variantBytes, type ModelEntry, type ModelVariant } from '../../src/lib/models/registry.ts';
import { FakeCacheStorage } from './fake-cache.ts';

/** A small fake model so tests don't allocate hundreds of MB. */
const tiny: ModelEntry = {
  id: 'tiny-test',
  repo: 'test/tiny',
  name: 'Tiny test model',
  task: 'automatic-speech-recognition',
  summary: '',
  license: { id: 'MIT', url: '' },
  languages: ['en'],
  variants: [
    {
      id: 'wasm',
      device: 'wasm',
      dtype: 'q8',
      files: [
        { path: 'config.json', bytes: 10, cache: 'transformers-cache' },
        { path: 'onnx/model_quantized.onnx', bytes: 3000, cache: 'transformers-cache' },
        { path: 'voices/v.bin', bytes: 500, cache: 'kokoro-voices' },
      ],
    },
  ],
};
const variant = tiny.variants[0] as ModelVariant;

/** Fake fetch serving each file in 1000-byte chunks, with optional per-chunk delay. */
function fakeFetch(opts: { sizeOverride?: Record<string, number>; chunkDelayMs?: number } = {}) {
  const calls: string[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const file = variant.files.find((f) => url.endsWith(f.path));
    if (!file) return new Response('not found', { status: 404 });
    const size = opts.sizeOverride?.[file.path] ?? file.bytes;
    const signal = init?.signal ?? undefined;
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (signal?.aborted) {
          controller.error(new DOMException('Aborted', 'AbortError'));
          return;
        }
        if (opts.chunkDelayMs) await new Promise((r) => setTimeout(r, opts.chunkDelayMs));
        if (signal?.aborted) {
          controller.error(new DOMException('Aborted', 'AbortError'));
          return;
        }
        const n = Math.min(1000, size - sent);
        if (n <= 0) return controller.close();
        controller.enqueue(new Uint8Array(n));
        sent += n;
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

function setup(fetchImpl = fakeFetch()) {
  const caches = new FakeCacheStorage();
  const recorded: string[] = [];
  const deps: ManagerDeps = {
    caches: caches as unknown as CacheStorage,
    fetch: fetchImpl.fn,
    storage: {
      persisted: vi.fn(async () => false),
      persist: vi.fn(async () => true),
      estimate: vi.fn(async () => ({ usage: 123, quota: 1000 })),
    } as unknown as StorageManager,
    recordDownload: async (m, v) => {
      recorded.push(`${m.id}:${v.id}`);
    },
    forgetDownloads: async () => {},
  };
  return { mm: createModelManager(deps), caches, deps, recorded, calls: fetchImpl.calls };
}

describe('model manager', () => {
  it('downloads every file into the cache and URL the libraries read from', async () => {
    const { mm, caches, recorded } = setup();
    const progress: number[] = [];
    await mm.download(tiny, variant, { onProgress: (p) => progress.push(p.loaded) });

    const tc = await caches.open('transformers-cache');
    expect(await tc.match(resolveUrl('test/tiny', 'onnx/model_quantized.onnx'))).toBeDefined();
    expect(await tc.match('https://huggingface.co/test/tiny/resolve/main/config.json')).toBeDefined();
    const kv = await caches.open('kokoro-voices');
    expect(await kv.match(resolveUrl('test/tiny', 'voices/v.bin'))).toBeDefined();

    expect(progress.at(-1)).toBe(variantBytes(variant));
    expect(progress).toEqual([...progress].sort((a, b) => a - b)); // never goes backwards
    expect(recorded).toEqual(['tiny-test:wasm']);
    expect((await mm.status(tiny, variant)).state).toBe('downloaded');
  });

  it('asks the browser to persist storage after a download', async () => {
    const { mm, deps } = setup();
    await mm.download(tiny, variant);
    expect(deps.storage?.persist).toHaveBeenCalledTimes(1);
  });

  it('cancels mid-file without storing a partial file, then resumes', async () => {
    const f = fakeFetch({ chunkDelayMs: 5 });
    const { mm, caches, calls } = setup(f);
    const controller = new AbortController();
    const run = mm.download(tiny, variant, {
      signal: controller.signal,
      onProgress: (p) => {
        if (p.file === 'onnx/model_quantized.onnx' && p.loaded > 10 + 1000) controller.abort();
      },
    });
    await expect(run).rejects.toThrow();

    const tc = await caches.open('transformers-cache');
    expect(await tc.match(resolveUrl('test/tiny', 'onnx/model_quantized.onnx'))).toBeUndefined();
    const s = await mm.status(tiny, variant);
    expect(s.state).toBe('partial');
    expect(s.bytesCached).toBe(10); // config.json finished before the cancel

    calls.length = 0;
    await mm.download(tiny, variant);
    expect(calls.some((u) => u.endsWith('config.json'))).toBe(false); // skipped, already cached
    expect((await mm.status(tiny, variant)).state).toBe('downloaded');
  });

  it('rejects and discards a file whose size does not match the registry', async () => {
    const { mm, caches } = setup(fakeFetch({ sizeOverride: { 'onnx/model_quantized.onnx': 2500 } }));
    await expect(mm.download(tiny, variant)).rejects.toBeInstanceOf(SizeMismatchError);
    const tc = await caches.open('transformers-cache');
    expect(await tc.match(resolveUrl('test/tiny', 'onnx/model_quantized.onnx'))).toBeUndefined();
  });

  it('fails clearly on an HTTP error', async () => {
    const bad = { fn: (async () => new Response('', { status: 503 })) as unknown as typeof fetch, calls: [] };
    const { mm } = setup(bad);
    await expect(mm.download(tiny, variant)).rejects.toThrow(/503/);
  });

  it('deletes one model, or everything', async () => {
    const { mm, caches } = setup();
    await mm.download(tiny, variant);
    expect((await mm.status(tiny, variant)).state).toBe('downloaded');
    await mm.remove(tiny);
    expect((await mm.status(tiny, variant)).state).toBe('missing');

    await mm.download(tiny, variant);
    await mm.removeAll();
    expect(await caches.keys()).toEqual([]);
  });

  it('reports storage estimate and persistence', async () => {
    const { mm } = setup();
    expect(await mm.estimate()).toEqual({ usage: 123, quota: 1000, persisted: false });
  });

  it('builds the same cache keys transformers.js uses for real models', () => {
    const { mm } = setup();
    const m = getModel('whisper-tiny');
    const v = getVariant(m, 'wasm');
    const enc = v.files.find((f) => f.path.startsWith('onnx/encoder'));
    expect(enc && mm.fileUrl(m, enc)).toBe(
      'https://huggingface.co/onnx-community/whisper-tiny_timestamped/resolve/main/onnx/encoder_model_quantized.onnx',
    );
  });
});
