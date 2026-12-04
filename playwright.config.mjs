// End-to-end tests: a separate jdraw (ports 4790/4791, throwaway data in .e2e-data)
// whose "agents" are the scripted fake in tests/fixtures, so no tokens are spent.
import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.JDRAW_TEST_PORT || 4790);
export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: 'test-results/artifacts',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: 4,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'test-results/report' }]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    ...devices['Desktop Chrome'],
    viewport: { width: 1400, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'rm -rf .e2e-data && node server.mjs',
    url: `http://localhost:${PORT}/api/boards`,
    reuseExistingServer: false,
    env: {
      JDRAW_PORT: String(PORT),
      JDRAW_ARTIFACT_PORT: String(PORT + 1),
      JDRAW_DATA: '.e2e-data',
      JDRAW_CONFIG: 'tests/fixtures/jdraw.config.json',
      JDRAW_WORKDIR: process.cwd(),
    },
  },
});
