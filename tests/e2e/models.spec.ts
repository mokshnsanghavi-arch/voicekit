import { expect, test } from '@playwright/test';
import { hydrated, needsModelDownloads, watchNetwork } from './helpers.ts';

test.describe('model manager', () => {
  test.beforeEach(({ browserName }, testInfo) => {
    const reason = needsModelDownloads(browserName);
    if (reason && testInfo.title !== 'transcribe offers only the tiny model and shows its real size') test.skip(true, reason);
  });

  test('never downloads on page load; asks first, shows progress, then stores the model', async ({ page, context, baseURL }) => {
    const net = watchNetwork(context, page, new URL(baseURL!).origin);

    await page.goto('/read-aloud/');
    await hydrated(page);
    await page.waitForLoadState('networkidle');
    expect(net.requests.filter((r) => r.url.includes('huggingface.co'))).toEqual([]);

    await page.getByRole('textbox', { name: 'Text to read aloud' }).fill('Hello there. This is a test.');
    await page.getByRole('button', { name: 'Listen' }).click();

    const card = page.getByRole('region', { name: /Download Kokoro 82M/ });
    await expect(card).toBeVisible();
    await expect(card).toContainText('downloads once');
    await expect(card).toBeFocused().catch(() => {}); // focus moves to the card's heading
    await expect(page.getByRole('heading', { name: /Download Kokoro 82M/ })).toBeFocused();
    expect(net.requests.filter((r) => r.url.includes('huggingface.co'))).toEqual([]);

    await card.getByRole('button', { name: /^Download/ }).click();
    await expect(page.getByText(/MB of [\d.]+ MB/)).toBeVisible();
    await expect(page.getByText('Finished.')).toBeVisible({ timeout: 60_000 });

    // Persisted: after a reload the model loads from the device with no new downloads.
    const before = net.requests.length;
    await page.reload();
    await hydrated(page);
    await page.getByRole('textbox', { name: 'Text to read aloud' }).fill('Again.');
    await page.getByRole('button', { name: 'Listen' }).click();
    await expect(page.getByText('Finished.')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('button', { name: /^Download \d/ })).toHaveCount(0);
    expect(net.requests.slice(before).filter((r) => r.url.includes('huggingface.co'))).toEqual([]);

    net.assertClean();
  });

  test('cancel stops the download and offers to resume', async ({ page, context }) => {
    // Slow the big file down so there is time to cancel.
    await context.route('**/onnx/model_quantized.onnx', async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.fallback();
    });
    await page.goto('/read-aloud/');
    await hydrated(page);
    await page.getByRole('textbox', { name: 'Text to read aloud' }).fill('Hello.');
    await page.getByRole('button', { name: 'Listen' }).click();
    await page.getByRole('button', { name: /^Download \d/ }).click();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('button', { name: /Resume download|^Download \d/ })).toBeVisible();
  });

  test('settings lists downloaded models with sizes and deletes them', async ({ page }) => {
    await page.goto('/read-aloud/');
    await hydrated(page);
    await page.getByRole('textbox', { name: 'Text to read aloud' }).fill('Hello.');
    await page.getByRole('button', { name: 'Listen' }).click();
    await page.getByRole('button', { name: /^Download \d/ }).click();
    await expect(page.getByText('Finished.')).toBeVisible({ timeout: 60_000 });

    await page.goto('/settings/');
    const row = page.getByRole('listitem').filter({ hasText: 'Kokoro 82M' });
    await expect(row).toContainText(/\d+ MB/);
    page.once('dialog', (d) => d.accept());
    await row.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByText('No models are stored on this device yet.')).toBeVisible();
  });

  test('transcribe offers only the tiny model and shows its real size', async ({ page }) => {
    await page.goto('/transcribe/');
    const note = page.getByTestId('model-note');
    await expect(note).toContainText('Whisper Tiny');
    await expect(note).toContainText(/\d+ MB download/);
    await expect(page.getByRole('radio')).toHaveCount(0);
  });
});

