// Serves dist/ the way Cloudflare Pages will: same headers (from dist/_headers,
// including the CSP and cross-origin isolation), directory index files and 404.html.
// Used by `npm run preview` and by the Playwright tests.
// Usage: node scripts/serve.mjs [port] [dir]
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';

const port = Number(process.argv[2] ?? process.env.PORT ?? 4321);
const root = resolve(process.argv[3] ?? 'dist');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
};

/** Parse Cloudflare's _headers format: a path pattern, then indented "Name: value" lines. */
function parseHeaders(text) {
  const rules = [];
  let current = null;
  for (const raw of text.split('\n')) {
    if (raw.trim() === '' || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      current = { pattern: raw.trim(), headers: {} };
      rules.push(current);
    } else if (current) {
      const i = raw.indexOf(':');
      current.headers[raw.slice(0, i).trim()] = raw.slice(i + 1).trim();
    }
  }
  return rules.map((r) => ({
    ...r,
    regex: new RegExp(`^${r.pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`),
  }));
}

const rules = parseHeaders(await readFile(join(root, '_headers'), 'utf8').catch(() => ''));

async function resolveFile(pathname) {
  const safe = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  let p = join(root, safe);
  try {
    const s = await stat(p);
    if (s.isDirectory()) p = join(p, 'index.html');
    await stat(p);
    return { path: p, status: 200 };
  } catch {
    return { path: join(root, '404.html'), status: 404 };
  }
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${port}`);
  // Mirror Cloudflare's trailing-slash redirect for directory pages.
  if (!extname(url.pathname) && !url.pathname.endsWith('/')) {
    res.writeHead(308, { Location: `${url.pathname}/${url.search}` });
    return res.end();
  }
  const { path, status } = await resolveFile(url.pathname);
  const headers = { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream' };
  for (const r of rules) if (r.regex.test(url.pathname)) Object.assign(headers, r.headers);
  try {
    const { size } = await stat(path);
    headers['Content-Length'] = String(size);
    res.writeHead(status, headers);
    if (req.method === 'HEAD') return res.end();
    createReadStream(path).pipe(res);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).listen(port, () => console.log(`Serving ${root} with _headers at http://localhost:${port}`));
