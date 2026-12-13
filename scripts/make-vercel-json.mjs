// Writes vercel.json from dist/_headers, so Vercel serves the same headers as
// Cloudflare Pages and `npm run preview`: the CSP (with the script and style
// hashes integrations/csp-headers.ts adds at build time), cross-origin
// isolation and long caching.
//
// Vercel reads vercel.json from the repository before it builds, so the file
// has to be generated locally and committed:
//   npm run build && npm run vercel:config
// Every build then runs this script with --check, which fails the build if
// vercel.json no longer matches dist/_headers (for example after an Astro
// update changes its inline script and therefore its hash).
import { readFile, writeFile } from 'node:fs/promises';

const check = process.argv.includes('--check');

function parseHeaders(text) {
  const rules = [];
  let current = null;
  for (const raw of text.split('\n')) {
    if (raw.trim() === '' || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      current = { pattern: raw.trim(), headers: [] };
      rules.push(current);
      continue;
    }
    const i = raw.indexOf(':');
    if (current && i > 0) current.headers.push({ key: raw.slice(0, i).trim(), value: raw.slice(i + 1).trim() });
  }
  return rules;
}

// Cloudflare "/*" and "/_astro/*" become Vercel "/(.*)" and "/_astro/(.*)".
const toSource = (pattern) => pattern.replace(/\*$/, '(.*)');

const rules = parseHeaders(await readFile('dist/_headers', 'utf8'));
const config = {
  $schema: 'https://openapi.vercel.sh/vercel.json',
  framework: 'astro',
  buildCommand: 'npm run build',
  outputDirectory: 'dist',
  trailingSlash: true,
  headers: rules.map((r) => ({ source: toSource(r.pattern), headers: r.headers })),
};
const next = JSON.stringify(config, null, 2) + '\n';

if (check) {
  let current = '';
  try {
    current = await readFile('vercel.json', 'utf8');
  } catch {
    console.error('vercel.json is missing. Run: npm run build && npm run vercel:config');
    process.exit(1);
  }
  // Vercel rewrites vercel.json as compact JSON before it builds, so compare
  // the parsed content, not the text.
  let same = false;
  try {
    same = JSON.stringify(JSON.parse(current)) === JSON.stringify(JSON.parse(next));
  } catch {}
  if (!same) {
    console.error('vercel.json no longer matches dist/_headers (the CSP hashes changed).');
    console.error('Run: npm run build && npm run vercel:config, then commit vercel.json.');
    process.exit(1);
  }
  console.log('vercel.json matches dist/_headers');
} else {
  await writeFile('vercel.json', next);
  console.log(`wrote vercel.json with ${rules.length} header rule(s)`);
}
