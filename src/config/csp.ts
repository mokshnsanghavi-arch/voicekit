/**
 * The Content-Security-Policy and the network allowlist, in one place.
 *
 * - public/_headers must contain exactly `buildCsp()` (a unit test checks this).
 * - At build time, integrations/csp-headers.ts copies that policy into
 *   dist/_headers and adds sha256 hashes for the few inline scripts Astro emits
 *   (the island hydration bootstrap). Nothing else is added.
 * - The Playwright "no leaks" test uses MODEL_HOSTS as the only allowed
 *   non-same-origin destinations.
 */

/**
 * Hosts that model files are downloaded from. `huggingface.co/<repo>/resolve/...`
 * answers small files itself and redirects large ones to a storage CDN.
 * Sources: Hugging Face's Xet migration post (cas-bridge.xethub.hf.co), HF staff
 * posts on the forum (cdn-lfs*.hf.co), and reported regional CDN names
 * (us.*.cdn.hf.co). `npm run verify:models` follows the real redirects and
 * reports any host that is missing here.
 */
export const MODEL_HOSTS = [
  'huggingface.co',
  'cas-bridge.xethub.hf.co',
  'cdn-lfs.hf.co',
  'cdn-lfs-us-1.hf.co',
  'cdn-lfs-eu-1.hf.co',
  'us.gcp.cdn.hf.co',
  'us.aws.cdn.hf.co',
] as const;

export type CspDirectives = Record<string, string[]>;

export const CSP_DIRECTIVES: CspDirectives = {
  'default-src': ["'self'"],
  'script-src': ["'self'", "'wasm-unsafe-eval'"],
  'worker-src': ["'self'", 'blob:'],
  'connect-src': ["'self'", ...MODEL_HOSTS.map((h) => `https://${h}`)],
  'img-src': ["'self'", 'data:', 'blob:'],
  'media-src': ["'self'", 'blob:'],
  'font-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'none'"],
  'frame-ancestors': ["'none'"],
};

export function buildCsp(
  directives: CspDirectives = CSP_DIRECTIVES,
  extra: Partial<Record<string, string[]>> = {},
): string {
  return Object.entries(directives)
    .map(([name, values]) => [name, ...values, ...(extra[name] ?? [])].join(' '))
    .join('; ');
}

export function isAllowedHost(url: string, siteOrigin: string): boolean {
  const u = new URL(url);
  if (u.origin === siteOrigin) return true;
  if (u.protocol === 'data:' || u.protocol === 'blob:') return true;
  return u.protocol === 'https:' && (MODEL_HOSTS as readonly string[]).includes(u.hostname);
}
