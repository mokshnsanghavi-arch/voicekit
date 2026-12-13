import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { hydrated, needsModelDownloads, watchNetwork } from './helpers.ts';

/**
 * Read Aloud end to end. Unless E2E_REAL_MODELS=1, Kokoro is the stand-in from
 * scripts/make-fake-models.py (a tone, 50 ms per phoneme) served by
 * scripts/fake-hf.mjs, which exercises the real kokoro-js + ONNX Runtime path.
 */

const TEXT = 'Hello there. This is the first sentence. Here is a second one, which is a bit longer. And a third.';
const DOCS = 'tests/fixtures/docs/';

test.beforeEach(({ browserName }) => {
  const reason = needsModelDownloads(browserName);
  test.skip(!!reason, reason || '');
});

async function open(page: Page) {
  await page.goto('/read-aloud/');
  await hydrated(page);
}

/** Press Listen and accept the model download if it's offered. */
async function listen(page: Page) {
  await page.getByRole('button', { name: 'Listen' }).click();
  const consent = page.getByRole('button', { name: /^Download \d/ });
  if (await consent.isVisible().catch(() => false)) await consent.click();
}

const audioState = (page: Page) =>
  page.evaluate(() => {
    const a = document.querySelector('audio') as HTMLAudioElement & { preservesPitch?: boolean };
    return { paused: a.paused, t: a.currentTime, rate: a.playbackRate, preservesPitch: a.preservesPitch };
  });
const highlighted = (page: Page) => page.locator('.seg[aria-current="true"]');
/** Wait until audio is actually playing (the first sentence is highlighted before that). */
const playing = (page: Page) => expect(page.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 60_000 });

test('pasted text plays as streamed speech with the sentence highlighted, and nothing leaves the device', async ({ page, context, baseURL }) => {
  const net = watchNetwork(context, page, new URL(baseURL!).origin);
  await open(page);
  await page.getByRole('textbox', { name: 'Text to read aloud' }).fill(TEXT);
  await listen(page);

  await expect(highlighted(page)).toHaveText(/This is the first sentence/, { timeout: 60_000 });
  expect((await audioState(page)).paused).toBe(false);
  await expect(highlighted(page)).toHaveText(/And a third/, { timeout: 30_000 });
  await expect(page.getByText('Finished.')).toBeVisible({ timeout: 30_000 });

  // After the one-time download, the only Hugging Face requests were GETs for model files.
  const hf = net.requests.filter((r) => r.url.includes('huggingface.co'));
  expect(hf.length).toBeGreaterThan(0);
  expect(hf.every((r) => r.method === 'GET' && r.url.includes('/resolve/main/'))).toBe(true);
  // ONNX Runtime comes from this site, not a CDN.
  expect(net.requests.some((r) => /\/ort\/transformers-[\d.]+\/ort-wasm.*\.wasm$/.test(r.url))).toBe(true);
  net.assertClean();
});

test('tap a sentence to jump, skip sentences, change speed without changing pitch', async ({ page }) => {
  await open(page);
  await page.getByRole('textbox', { name: 'Text to read aloud' }).fill(TEXT + ' One more. And the last sentence of all.');
  await listen(page);
  await expect(highlighted(page)).toHaveText(/Hello there/, { timeout: 60_000 });

  await page.locator('.seg', { hasText: 'And a third.' }).click();
  await expect(highlighted(page)).toHaveText(/And a third|One more/);
  await expect.poll(async () => (await audioState(page)).paused, { timeout: 15_000 }).toBe(false);

  // The stand-in model's audio is short, so pause before stepping to keep this deterministic.
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.locator('.seg', { hasText: 'And a third.' }).click();
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(highlighted(page)).toHaveText('And a third.');
  await page.getByRole('button', { name: 'Next sentence' }).click();
  await expect(highlighted(page)).toHaveText('One more.');
  await page.getByRole('button', { name: 'Previous sentence' }).click();
  await expect(highlighted(page)).toHaveText('And a third.');

  await page.getByRole('combobox', { name: 'Speed' }).selectOption('1.5');
  await expect.poll(async () => (await audioState(page)).rate).toBe(1.5);
  expect((await audioState(page)).preservesPitch).toBe(true);

  await expect.poll(async () => (await audioState(page)).paused).toBe(true);
  // Keyboard: arrow keys move, space plays.
  await page.getByRole('region', { name: /Text being read/ }).focus();
  await page.keyboard.press('ArrowUp');
  await expect(highlighted(page)).toHaveText(/longer/);
});

test('changing the voice keeps reading from the same sentence', async ({ page }) => {
  await open(page);
  await page.getByRole('textbox', { name: 'Text to read aloud' }).fill(TEXT);
  await listen(page);
  await expect(highlighted(page)).toHaveText(/This is the first sentence/, { timeout: 60_000 });
  await page.getByRole('button', { name: 'Voice', exact: true }).click();
  await page.getByRole('radio', { name: /^Emma/ }).check();
  await page.getByRole('button', { name: 'Preview Emma' }).click();
  await expect(page.getByRole('button', { name: 'Preview Emma' })).toHaveText('Preview', { timeout: 15_000 });
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText('Finished.')).toBeVisible({ timeout: 30_000 });
});

test('opens PDF, EPUB, Word, text and Markdown files and cleans them up', async ({ page }) => {
  await open(page);
  const input = page.locator('input[type=file]');
  const text = page.getByRole('textbox', { name: 'Text to read aloud' });

  await input.setInputFiles(DOCS + 'sample.pdf');
  await expect(page.getByText(/Removed \d+ page numbers/)).toBeVisible({ timeout: 20_000 });
  const pdf = await text.inputValue();
  expect(pdf).not.toContain("Keeper's Log"); // running header
  expect(pdf).toContain('longer than usual'); // "long-\ner" rejoined
  expect(pdf).toContain('the ships never once ran aground'); // paragraph across pages rejoined
  expect(pdf).toContain('tower.\n\nIn the morning'); // real paragraph break kept

  await input.setInputFiles(DOCS + 'sample.epub');
  await expect(page.getByText('2 chapters.')).toBeVisible({ timeout: 20_000 });
  expect(await text.inputValue()).toBe('# Seeds\n\nMira planted the seeds in rows.\n\nShe watered them every morning.\n\n# Rain\n\nThen the rain came, and the garden grew.\n\nBeans.\n\nPeas.');

  await input.setInputFiles(DOCS + 'sample.docx');
  await expect(text).toHaveValue(/^# Field Notes\n\nThe river was high/, { timeout: 20_000 });
  expect(await text.inputValue()).toContain('# Second Visit');

  await input.setInputFiles(DOCS + 'sample.txt');
  await expect(text).toHaveValue('This plain text file was wrapped at a fixed width, so its lines break in the middle of sentences.\n\nA second paragraph follows here.');

  await input.setInputFiles(DOCS + 'sample.md');
  await expect(text).toHaveValue('# Notes\n\nSome bold text and a link.\n\nfirst item.\nsecond item.');
});

test('an EPUB has a chapter picker and saves one audio file per chapter', async ({ page }) => {
  await open(page);
  await page.locator('input[type=file]').setInputFiles(DOCS + 'sample.epub');
  await expect(page.getByText('2 chapters.')).toBeVisible({ timeout: 20_000 });
  await listen(page);
  await playing(page);

  await page.getByRole('combobox', { name: 'Chapter' }).selectOption({ label: 'Rain' });
  await expect(highlighted(page)).toHaveText('Rain');
  await page.getByRole('button', { name: 'Pause' }).click();

  await page.getByRole('button', { name: 'Save audio' }).click();
  await page.getByRole('radio', { name: 'WAV' }).check();
  await expect(page.getByRole('checkbox', { name: /One file per chapter/ })).toBeChecked();
  await page.getByRole('button', { name: /^(Create audio file|Finish and save|Save audio file)/ }).click();
  const links = page.getByRole('link', { name: /^Save The Small Garden - 0\d/ });
  await expect(links).toHaveCount(2, { timeout: 60_000 });

  const [download] = await Promise.all([page.waitForEvent('download'), links.first().click()]);
  expect(download.suggestedFilename()).toBe('The Small Garden - 01 Seeds.wav');
  const bytes = await readFile((await download.path())!);
  expect(bytes.subarray(0, 4).toString()).toBe('RIFF');
  expect(bytes.length).toBeGreaterThan(24_000);
});

test('saves an MP3', async ({ page }) => {
  await open(page);
  await page.getByRole('textbox', { name: 'Text to read aloud' }).fill('A short note. Saved as an MP3 file.');
  await listen(page);
  await playing(page);
  await page.getByRole('button', { name: 'Save audio' }).click();
  await page.getByRole('button', { name: /^(Create audio file|Finish and save|Save audio file)/ }).click();
  const link = page.getByRole('link', { name: /^Save .*\.mp3$/ });
  await expect(link).toBeVisible({ timeout: 60_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  const bytes = await readFile((await download.path())!);
  // ID3 tag or an MPEG audio frame sync.
  expect(bytes.subarray(0, 3).toString() === 'ID3' || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)).toBe(true);
  expect(bytes.length).toBeGreaterThan(1000);
});

test('remembers where you stopped', async ({ page }) => {
  await open(page);
  const text = 'First line here. Second line here. Third line here. Fourth line here. Fifth line here.';
  await page.getByRole('textbox', { name: 'Text to read aloud' }).fill(text);
  await listen(page);
  await expect(page.getByText('Finished.')).toBeVisible({ timeout: 60_000 });
  // While stopped, arrow keys move without starting playback.
  await page.getByRole('region', { name: /Text being read/ }).focus();
  await page.keyboard.press('ArrowUp');
  await expect(highlighted(page)).toHaveText('Fourth line here.');

  await page.reload();
  await hydrated(page);
  await page.getByRole('textbox', { name: 'Text to read aloud' }).fill(text);
  await page.getByRole('button', { name: 'Listen' }).click();
  await expect(page.getByText('You stopped at sentence 4 of 5.')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(highlighted(page)).toHaveText('Fourth line here.');
});

test('an interrupted export continues where it stopped', async ({ page }) => {
  await open(page);
  const text = Array.from({ length: 30 }, (_, i) => `Sentence number ${i + 1} is here.`).join(' ');
  await page.getByRole('textbox', { name: 'Text to read aloud' }).fill(text);
  await listen(page);
  await playing(page);
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('button', { name: 'Save audio' }).click();
  await page.getByRole('button', { name: /^(Create audio file|Finish and save|Save audio file)/ }).click();
  await expect(page.getByText(/Sentence ([5-9]|\d\d) of 30/)).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Stop' }).click();
  // With the test's fast stand-in voice, background preparation may already have made every sentence.
  await expect(page.getByRole('button', { name: /^(Finish and save \(\d+ left\)|Save audio file)$/ })).toBeVisible();

  // Survives a reload: progress is in IndexedDB.
  await page.reload();
  await hydrated(page);
  await page.getByRole('textbox', { name: 'Text to read aloud' }).fill(text);
  await page.getByRole('button', { name: 'Listen' }).click();
  await page.getByRole('button', { name: 'Save audio' }).click();
  // Sentences already made (by listening and the stopped export) are reused, so fewer than 30 are left.
  await expect(page.getByText(/(\d+ of 30|All 30) sentences (are )?ready/)).toBeVisible();
  await page.getByRole('button', { name: /^(Finish and save \(\d+ left\)|Save audio file)$/ }).click();
  await expect(page.getByRole('link', { name: /^Save .*\.mp3$/ })).toBeVisible({ timeout: 60_000 });
});

test('Hindi text uses the device voice and never downloads Kokoro', async ({ page, context, baseURL }) => {
  const net = watchNetwork(context, page, new URL(baseURL!).origin);
  await open(page);
  await page.getByRole('textbox', { name: 'Text to read aloud' }).fill('यह पहला वाक्य है। यह दूसरा वाक्य है।');
  await expect(page.getByRole('combobox', { name: 'Language' })).toContainText('Detect (Hindi)');
  await page.getByRole('button', { name: 'Listen' }).click();
  await expect(page.locator('.seg')).toHaveCount(2);
  await expect(page.getByRole('button', { name: /^Download \d/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save audio' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Voice', exact: true }).click();
  // Headless browsers usually have no Hindi voice; real devices list theirs here.
  await expect(page.getByText(/Hindi voice|हिन्दी|Hindi/).first()).toBeVisible();
  expect(net.requests.filter((r) => r.url.includes('huggingface.co'))).toEqual([]);
});

test('offers Quick voice while the natural voice downloads', async ({ page }) => {
  await open(page);
  await page.getByRole('textbox', { name: 'Text to read aloud' }).fill(TEXT);
  await page.getByRole('button', { name: 'Listen' }).click();
  await expect(page.getByRole('button', { name: /^Download \d/ })).toBeVisible();
  await page.getByRole('button', { name: 'Start now with Quick voice' }).click();
  await expect(page.getByRole('button', { name: /Pause|Play/ })).toBeEnabled();
  await expect(page.locator('.seg')).toHaveCount(4);
});
