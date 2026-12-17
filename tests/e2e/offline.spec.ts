import { expect, test } from '@playwright/test';
import { hydrated } from './helpers.ts';

const ARTICLE = `Solar power is growing faster than any other source of electricity. Solar panels turn sunlight into electricity, and the cost of solar panels has fallen by about ninety percent in ten years. Because solar power is now cheap, utilities build solar farms instead of new coal plants. Batteries are the missing piece for solar power. Solar panels only make electricity when the sun shines, so batteries store the extra solar electricity for the evening. Governments support solar power with tax credits and simple permits.`;

test('the site is installable and opens offline after one visit', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'offline emulation of service workers is checked in Chromium');
  await page.goto('/');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
  await page.evaluate(() => navigator.serviceWorker.ready);
  // Let the page hand its files to the service worker, then visit a tool page once.
  await page.goto('/summarise/');
  await hydrated(page);
  await page.waitForFunction(async () => (await caches.keys()).some((k) => k.startsWith('vk-site-')));
  await page.waitForTimeout(500);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Summarise' })).toBeVisible();
  await hydrated(page);
  await page.getByRole('textbox', { name: 'Text to summarise' }).fill(ARTICLE);
  await page.getByRole('button', { name: 'Summarise' }).click();
  await expect(page.getByRole('region', { name: 'Summary' })).toContainText(/solar/i);

  // A page not opened yet was saved when the service worker installed.
  await page.goto('/read-aloud/');
  await expect(page.getByRole('heading', { level: 1, name: 'Read Aloud' })).toBeVisible();
  await context.setOffline(false);
});

test('a transcript handed over from Transcribe is summarised straight away', async ({ page }) => {
  await page.goto('/privacy/');
  await page.evaluate((text) => sessionStorage.setItem('vk.handoff', JSON.stringify({ text, title: 'Interview.mp3' })), ARTICLE);
  await page.goto('/summarise/');
  await hydrated(page);
  await expect(page.getByRole('region', { name: 'Summary' })).toContainText(/solar/i);
  expect(await page.evaluate(() => sessionStorage.getItem('vk.handoff'))).toBeNull();
});

test('Summarise sends its summary to Read Aloud, ready to play', async ({ page }) => {
  await page.goto('/summarise/');
  await hydrated(page);
  await page.getByRole('textbox', { name: 'Text to summarise' }).fill(ARTICLE);
  await page.getByRole('button', { name: 'Summarise' }).click();
  await page.getByRole('region', { name: 'Summary' }).getByRole('button', { name: 'Read aloud' }).click();
  await page.waitForURL('**/read-aloud/');
  await hydrated(page);
  await expect(page.getByRole('textbox', { name: 'Text to read aloud' })).toHaveValue(/solar/i);
  await expect(page.getByText(/is ready\. Press Listen/)).toBeVisible();
});
