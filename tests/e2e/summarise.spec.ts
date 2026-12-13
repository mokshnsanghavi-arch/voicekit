import { expect, test } from '@playwright/test';
import { hydrated, watchNetwork } from './helpers.ts';

const ARTICLE = `Solar power is growing faster than any other source of electricity. Solar panels turn sunlight into electricity, and the cost of solar panels has fallen by about ninety percent in ten years. Because solar power is now cheap, utilities build solar farms instead of new coal plants.

My neighbour has a very friendly dog called Biscuit. He barks at the postman every morning.

Batteries are the missing piece for solar power. Solar panels only make electricity when the sun shines, so batteries store the extra solar electricity for the evening. Falling battery prices make solar power with storage cheaper each year.

The weather was lovely last Thursday. We had lunch outside.

Governments support solar power with tax credits and simple permits. Solar installers say demand for solar panels keeps rising as electricity bills go up.`;

test.describe('Summarise', () => {
  test('summarises pasted text with no download and no network use', async ({ page, context, baseURL }) => {
    const net = watchNetwork(context, page, new URL(baseURL!).origin);
    await page.goto('/summarise/');
    await hydrated(page);
    const box = page.getByRole('textbox', { name: 'Text to summarise' });
    await box.fill(ARTICLE);
    await expect(page.getByText(/\d+ words/).first()).toBeVisible();

    await page.getByRole('button', { name: 'Summarise' }).click();
    const summary = page.getByRole('region', { name: 'Summary' });
    await expect(summary).toBeVisible();
    await expect(summary).toContainText(/solar/i);
    await expect(summary).not.toContainText('Biscuit');
    await expect(summary.getByRole('list', { name: 'Key terms' })).toContainText(/solar/i);
    const short = await summary.locator('.summary__list li').count();

    // A longer setting re-summarises straight away.
    await page.getByLabel(/Long/).check();
    await expect.poll(async () => summary.locator('.summary__list li').count()).toBeGreaterThan(short);

    // Paragraph view drops the bullets.
    await summary.getByLabel('Bullet points').uncheck();
    await expect(summary.locator('.summary__para')).toBeVisible();

    expect(net.requests.filter((r) => r.url.includes('huggingface.co'))).toEqual([]);
    net.assertClean();
  });

  test('says so when the text is too short, and opens a file', async ({ page }) => {
    await page.goto('/summarise/');
    await hydrated(page);
    await page.getByRole('textbox', { name: 'Text to summarise' }).fill('Only one sentence.');
    await page.getByRole('button', { name: 'Summarise' }).click();
    await expect(page.getByRole('alert')).toContainText('too short');

    await page.locator('input[type=file]').setInputFiles('tests/fixtures/docs/sample.md');
    await expect(page.getByText(/^From/)).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Text to summarise' })).not.toHaveValue('');
  });
});
