import { defineConfig } from 'astro/config';
import preact from '@astrojs/preact';
import { cspHeaders } from './integrations/csp-headers.ts';
import { pruneUnusedOrt } from './integrations/prune-ort.ts';
import { SITE_URL } from './src/config/site.ts';

export default defineConfig({
  site: SITE_URL,
  output: 'static',
  trailingSlash: 'always',
  integrations: [preact(), cspHeaders(), pruneUnusedOrt()],
  build: {
    // Inline <style> tags would need CSP hashes; keep all CSS in files.
    inlineStylesheets: 'never',
    format: 'directory',
  },
  vite: {
    build: {
      // Never inline small scripts/assets as data: or inline <script>.
      assetsInlineLimit: 0,
      target: 'es2022',
    },
    worker: {
      format: 'es',
    },
    optimizeDeps: {
      // These ship their own WASM/worker loading logic; pre-bundling breaks it.
      exclude: ['@huggingface/transformers', 'kokoro-js', 'onnxruntime-web'],
    },
  },
});
