import type { AstroIntegration } from 'astro';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Vite copies ONNX Runtime's 21 MB .wasm into /_astro/ because the library
 * mentions it as a fallback. We always set `wasmPaths` to /ort/ (see
 * src/lib/workers/onnx-env.ts), so that copy is never loaded. Delete it so it
 * isn't deployed twice; if wasmPaths were ever missing, loading would fail
 * here rather than silently falling back to a CDN.
 */
export function pruneUnusedOrt(): AstroIntegration {
  return {
    name: 'prune-unused-ort',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        const assets = join(fileURLToPath(dir), '_astro');
        for (const f of await readdir(assets)) {
          if (/^ort-wasm.*\.wasm$/.test(f)) {
            await rm(join(assets, f));
            logger.info(`removed unused ${f}`);
          }
        }
      },
    },
  };
}
