import { defineConfig, devices } from '@playwright/test';

const PORT = 4321;
// Optional: point at an already-installed Chromium/Chrome instead of Playwright's download.
const chromiumPath = process.env.PW_CHROMIUM_PATH;
// Unless E2E_REAL_MODELS=1, Chromium resolves huggingface.co to a local fake
// (scripts/fake-hf.mjs) that serves zero-filled files of the registry sizes.
const realModels = !!process.env.E2E_REAL_MODELS;
const FAKE_HF_PORT = 4443;
const chromiumLaunch = {
  ...(chromiumPath && { executablePath: chromiumPath }),
  ...(!realModels && {
    args: [`--host-resolver-rules=MAP huggingface.co 127.0.0.1:${FAKE_HF_PORT}`, '--ignore-certificate-errors', '--no-proxy-server'],
  }),
};

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 120_000,
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  // Serves the production build with the real _headers (CSP, COOP/COEP).
  webServer: [
    { command: `node scripts/serve.mjs ${PORT} dist`, port: PORT, reuseExistingServer: !process.env.CI },
    ...(realModels ? [] : [{ command: `node --experimental-strip-types scripts/fake-hf.mjs ${FAKE_HF_PORT}`, port: FAKE_HF_PORT, reuseExistingServer: !process.env.CI, ignoreHTTPSErrors: true }]),
  ],
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], launchOptions: chromiumLaunch },
    },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    {
      name: 'mobile-chromium',
      use: { ...devices['Pixel 7'], launchOptions: chromiumLaunch },
    },
    { name: 'mobile-webkit', use: { ...devices['iPhone 15'] } },
  ],
});
