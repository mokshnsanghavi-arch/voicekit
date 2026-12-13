import { expect, test } from '@playwright/test';
import { watchNetwork } from './helpers.ts';

const PAGES = [
  { path: '/', h1: 'Voice tools that stay on your device' },
  { path: '/read-aloud/', h1: 'Read Aloud' },
  { path: '/transcribe/', h1: 'Transcribe' },
  { path: '/summarise/', h1: 'Summarise' },
  { path: '/privacy/', h1: 'Privacy' },
  { path: '/credits/', h1: 'Credits and licenses' },
  { path: '/settings/', h1: 'Settings and storage' },
];

for (const p of PAGES) {
  test(`${p.path} loads cleanly under the CSP`, async ({ page, context, baseURL }) => {
    const net = watchNetwork(context, page, new URL(baseURL!).origin);
    await page.goto(p.path);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(p.h1);
    await page.waitForLoadState('networkidle');
    // Islands hydrate (their inline bootstrap script is allowed by hash).
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    net.assertClean();
  });
}

test('tool pages are useful without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  for (const path of ['/read-aloud/', '/transcribe/', '/summarise/']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('link', { name: /Runs on your device/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /How to use/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Questions' })).toBeVisible();
    await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(2);
  }
  await context.close();
});

test('the main input is visible without scrolling on a phone', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.goto('/read-aloud/');
  await expect(page.getByRole('textbox', { name: 'Text to read aloud' })).toBeInViewport();
  await page.goto('/transcribe/');
  await expect(page.getByText('Drop an audio or video file here')).toBeInViewport();
  await page.goto('/summarise/');
  await expect(page.getByRole('textbox', { name: 'Text to summarise' })).toBeInViewport();
  await context.close();
});

test('every page has a unique title, description and canonical URL', async ({ page }) => {
  const seen = { title: new Set<string>(), desc: new Set<string>(), canon: new Set<string>() };
  for (const p of PAGES) {
    await page.goto(p.path);
    seen.title.add(await page.title());
    seen.desc.add((await page.locator('meta[name="description"]').getAttribute('content')) ?? '');
    seen.canon.add((await page.locator('link[rel="canonical"]').getAttribute('href')) ?? '');
    await expect(page.locator('meta[property="og:image"]')).toHaveCount(1);
  }
  expect(seen.title.size).toBe(PAGES.length);
  expect(seen.desc.size).toBe(PAGES.length);
  expect(seen.canon.size).toBe(PAGES.length);
});
