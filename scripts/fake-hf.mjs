// A stand-in for huggingface.co used by the end-to-end tests, so models can
// be downloaded and run without the network and without large fixtures.
// Every file is served at exactly the size in the model registry, as a real
// streamed HTTPS response with CORS headers:
// - files in tests/fixtures/fake-hf/<repo>/ (small working stand-in models,
//   made by scripts/make-fake-models.py) are padded to the registry size:
//   JSON with trailing spaces, ONNX with an unknown protobuf field that ONNX
//   Runtime skips. Any onnx/*.onnx of a repo uses that repo's onnx/model.onnx.
// - Kokoro voice files (voices/*.bin) are zero-filled, 522,240 bytes.
// - anything else in the registry is zero-filled.
//
// Chromium is pointed at it with --host-resolver-rules (see playwright.config.ts),
// so the app's real code path (fetch -> stream -> Cache Storage) is exercised.
// Usage: node --experimental-strip-types scripts/fake-hf.mjs [port]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MODELS } from '../src/lib/models/registry.ts';

const port = Number(process.argv[2] ?? 4443);
const dir = mkdtempSync(join(tmpdir(), 'fake-hf-'));
execFileSync('openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
  '-subj', '/CN=huggingface.co', '-addext', 'subjectAltName=DNS:huggingface.co',
  '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'),
], { stdio: 'ignore' });

const sizes = new Map();
for (const m of MODELS) for (const v of m.variants) for (const f of v.files) sizes.set(`/${m.repo}/resolve/main/${f.path}`, f.bytes);

const CHUNK = Buffer.alloc(1 << 20);
const FIXTURES = new URL('../tests/fixtures/fake-hf/', import.meta.url);

const varint = (n) => {
  const out = [];
  do {
    let b = n & 0x7f;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return Buffer.from(out);
};

/** Pad a fixture to exactly `size` bytes without changing what it means. */
function pad(buf, size, path) {
  const extra = size - buf.length;
  if (extra < 0) throw new Error(`fixture ${path} is larger than its registry size`);
  if (extra === 0) return buf;
  if (path.endsWith('.json')) return Buffer.concat([buf, Buffer.alloc(extra, 0x20)]);
  if (path.endsWith('.onnx')) {
    // Unknown length-delimited field 1000: parsers skip it.
    const tag = varint((1000 << 3) | 2);
    for (let lenBytes = 1; lenBytes <= 5; lenBytes++) {
      const len = extra - tag.length - lenBytes;
      if (len >= 0 && varint(len).length === lenBytes) return Buffer.concat([buf, tag, varint(len), Buffer.alloc(len)]);
    }
    throw new Error(`cannot pad ${path} by ${extra} bytes`);
  }
  return Buffer.concat([buf, Buffer.alloc(extra)]);
}

/** The fixture for a request, if there is one: exact path, or the repo's stand-in ONNX model. */
function fixtureFor(path) {
  const m = /^\/(.+?)\/resolve\/main\/(.+)$/.exec(path);
  if (!m) return null;
  const [, repo, file] = m;
  const exact = new URL(`${repo}/${file}`, FIXTURES);
  if (existsSync(exact)) return readFileSync(exact);
  if (/^onnx\/.+\.onnx$/.test(file)) {
    const model = new URL(`${repo}/onnx/model.onnx`, FIXTURES);
    if (existsSync(model)) return readFileSync(model);
  }
  return null;
}

createServer({ key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) }, (req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' };
  if (req.method === 'OPTIONS') return res.writeHead(204, { ...cors, 'Access-Control-Allow-Headers': '*' }).end();
  const path = decodeURIComponent(new URL(req.url ?? '/', 'https://huggingface.co').pathname);
  const size = sizes.get(path) ?? (/\/Kokoro-82M-v1\.0-ONNX\/resolve\/main\/voices\/[a-z]{2}_[a-z]+\.bin$/.test(path) ? 522_240 : undefined);
  if (size === undefined) return res.writeHead(404, cors).end('not found');
  const fixture = fixtureFor(path);
  if (fixture) {
    const body = pad(fixture, size, path);
    res.writeHead(200, { ...cors, 'Content-Type': path.endsWith('.json') ? 'application/json' : 'application/octet-stream', 'Content-Length': String(body.length) });
    return res.end(req.method === 'HEAD' ? undefined : body);
  }
  res.writeHead(200, { ...cors, 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) });
  let left = size;
  const pump = () => {
    while (left > 0) {
      const n = Math.min(left, CHUNK.length);
      left -= n;
      if (!res.write(n === CHUNK.length ? CHUNK : CHUNK.subarray(0, n))) return res.once('drain', pump);
    }
    res.end();
  };
  pump();
}).listen(port, () => console.log(`fake huggingface.co on https://127.0.0.1:${port}`));
