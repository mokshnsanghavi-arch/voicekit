import { expect, type BrowserContext, type Page, type Request } from '@playwright/test';
import { isAllowedHost } from '../../src/config/csp.ts';

/**
 * Records every request the page (and its workers) makes, and every console
 * error, so a test can assert that nothing left the allowlist and nothing was
 * sent out.
 */
export function watchNetwork(context: BrowserContext, page: Page, siteOrigin: string) {
  const requests: { url: string; method: string; hasBody: boolean }[] = [];
  const consoleErrors: string[] = [];
  const onRequest = (req: Request) => {
    requests.push({ url: req.url(), method: req.method(), hasBody: (req.postDataBuffer()?.byteLength ?? 0) > 0 });
  };
  context.on('request', onRequest);
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));

  return {
    requests,
    consoleErrors,
    assertClean() {
      const outside = requests.filter((r) => !isAllowedHost(r.url, siteOrigin));
      expect(outside, `requests outside the allowlist:\n${outside.map((r) => r.url).join('\n')}`).toEqual([]);
      const sending = requests.filter((r) => !['GET', 'HEAD'].includes(r.method) || r.hasBody);
      expect(sending, `requests that send data:\n${sending.map((r) => `${r.method} ${r.url}`).join('\n')}`).toEqual([]);
      expect(consoleErrors, 'console errors (including CSP violations)').toEqual([]);
    },
  };
}

/**
 * Model downloads in tests go to scripts/fake-hf.mjs (Chromium only, via
 * --host-resolver-rules). WebKit has no equivalent switch, so download tests
 * there need E2E_REAL_MODELS=1 and a network connection.
 */
export function needsModelDownloads(browserName: string): string | false {
  if (process.env.E2E_REAL_MODELS) return false;
  return browserName === 'webkit' ? 'WebKit: set E2E_REAL_MODELS=1 to run download tests against Hugging Face' : false;
}

/** Wait until every Astro island on the page has hydrated (client:visible islands need to be scrolled into view). */
export async function hydrated(page: Page): Promise<void> {
  await page.evaluate(() => document.querySelector('astro-island[ssr] > *')?.scrollIntoView({ block: 'center' }));
  await page.waitForFunction(() => document.querySelectorAll('astro-island[ssr]').length === 0);
}
