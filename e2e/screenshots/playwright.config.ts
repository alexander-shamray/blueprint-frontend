import { defineConfig, devices } from '@playwright/test';
import { APP } from './stub';

// A page drawn by a developer's own browser differs from CI's in every line of text, so without
// the pinned image nothing is compared and nothing is written.
if (!process.env['PW_TEST_CONNECT_WS_ENDPOINT']) {
  throw new Error("The screenshots are drawn in CI's browser image: run `bash e2e/screenshots/run.sh`.");
}

// The phone's own scale is a fraction, at which the same text lands on other pixels from one run to
// the next. An image is kept at CSS size whatever the scale, so a whole one loses nothing.
const VIEWPORTS = { desktop: devices['Desktop Chrome'], phone: { ...devices['Pixel 7'], deviceScaleFactor: 1 } };

/** One page per palette and viewport; README.md beside this file says who regenerates the images and how. */
export default defineConfig({
  testDir: '.',
  testMatch: '*.shots.ts',
  outputDir: '../../test-results/screenshots',
  snapshotPathTemplate: '{testDir}/baselines/{projectName}/{arg}{ext}',
  // Playwright's default writes a baseline that is missing, and a later run then passes on it.
  updateSnapshots: 'none',
  retries: 0,
  fullyParallel: true,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
    // Any pixel, by any amount: the default threshold passes a small move of a colour token.
    toHaveScreenshot: { threshold: 0, maxDiffPixels: 0 },
  },
  use: {
    baseURL: APP,
    locale: 'en-US',
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
  },
  projects: Object.entries(VIEWPORTS).flatMap(([viewport, device]) =>
    (['light', 'dark'] as const).map((colorScheme) => ({
      name: `${viewport}-${colorScheme}`,
      use: { ...device, colorScheme },
    })),
  ),
  webServer: {
    command: `npm run start -- --port ${new URL(APP).port}`,
    cwd: '../..',
    url: APP,
    // Never reused: a server another checkout left running would be photographed as this one.
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
