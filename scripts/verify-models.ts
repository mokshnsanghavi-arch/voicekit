// Checks the model registry against Hugging Face. Run it on a machine with
// internet access: `npm run verify:models`.
//
// 1. Every file's size matches what the Hugging Face API reports.
// 2. Following each download URL's redirect lands on a host that is in the CSP
//    connect-src allowlist (src/config/csp.ts), and that host sends CORS headers
//    (required because the site is cross-origin isolated).
//
// Exits non-zero on any mismatch so it can run in CI.
import { MODEL_HOSTS } from '../src/config/csp.ts';
import { MODELS, resolveUrl } from '../src/lib/models/registry.ts';

interface TreeEntry {
  type: string;
  path: string;
  size: number;
}

let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`✗ ${msg}`);
};

const seenHosts = new Set<string>();

for (const model of MODELS) {
  console.log(`\n${model.name} (${model.repo})`);
  const tree: TreeEntry[] = await (await fetch(`https://huggingface.co/api/models/${model.repo}/tree/main?recursive=true`)).json();
  const sizes = new Map(tree.filter((e) => e.type === 'file').map((e) => [e.path, e.size]));

  const files = new Map(model.variants.flatMap((v) => v.files).map((f) => [f.path, f]));
  for (const f of files.values()) {
    const actual = sizes.get(f.path);
    if (actual === undefined) fail(`${f.path}: not found in repo`);
    else if (actual !== f.bytes) fail(`${f.path}: registry says ${f.bytes}, Hugging Face says ${actual}`);
    else console.log(`  ✓ ${f.path} ${f.bytes}`);

    // Follow redirects by hand to see every host involved.
    let url = resolveUrl(model.repo, f.path);
    for (let hop = 0; hop < 5; hop++) {
      const host = new URL(url).hostname;
      seenHosts.add(host);
      if (!(MODEL_HOSTS as readonly string[]).includes(host)) fail(`${f.path}: request goes to ${host}, which is not in MODEL_HOSTS`);
      const res = await fetch(url, { method: 'GET', redirect: 'manual', headers: { Range: 'bytes=0-0', Origin: 'https://example.com' } });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        await res.body?.cancel();
        if (!loc) break;
        url = new URL(loc, url).href;
        continue;
      }
      const acao = res.headers.get('access-control-allow-origin');
      if (acao !== '*' && acao !== 'https://example.com') fail(`${f.path}: ${host} sent no CORS header (got ${acao})`);
      await res.body?.cancel();
      break;
    }
  }
}

console.log(`\nHosts seen: ${[...seenHosts].sort().join(', ')}`);
if (failures) {
  console.error(`\n${failures} problem(s). Update src/lib/models/registry.ts or src/config/csp.ts.`);
  process.exit(1);
}
console.log('\nAll sizes and hosts match.');
