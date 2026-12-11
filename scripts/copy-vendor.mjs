// Copies third-party runtime files into public/ so they're served from this
// site, never from a CDN. Runs automatically before `dev` and `build`.
// - ONNX Runtime Web (used by transformers.js, whose default is cdn.jsdelivr.net)
//   -> public/ort/transformers-<version>/
// - pdf.js character maps and standard fonts -> public/pdfjs/
import { copyFile, cp, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

const pkgDir = 'node_modules/@huggingface/transformers';
const { version } = JSON.parse(await readFile(join(pkgDir, 'package.json'), 'utf8'));
const src = join(pkgDir, 'dist');
const destRoot = 'public/ort';
const dest = join(destRoot, `transformers-${version}`);
const CF_PAGES_FILE_LIMIT = 25 * 1024 * 1024;

await rm(destRoot, { recursive: true, force: true });
await mkdir(dest, { recursive: true });

const files = (await readdir(src)).filter((f) => /^ort-wasm.*\.(wasm|mjs)$/.test(f));
if (files.length === 0) throw new Error(`No ORT files found in ${src}`);
for (const f of files) {
  const { size } = await stat(join(src, f));
  if (size > CF_PAGES_FILE_LIMIT) throw new Error(`${f} is ${size} bytes, over Cloudflare Pages' 25 MiB limit`);
  await copyFile(join(src, f), join(dest, f));
  console.log(`ort: ${f} (${(size / 1048576).toFixed(1)} MiB) -> ${dest}`);
}

const pdfjsSrc = 'node_modules/pdfjs-dist';
await rm('public/pdfjs', { recursive: true, force: true });
for (const dir of ['cmaps', 'standard_fonts']) {
  await cp(join(pdfjsSrc, dir), join('public/pdfjs', dir), { recursive: true });
}
console.log('pdfjs: cmaps and standard_fonts -> public/pdfjs');
