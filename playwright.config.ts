import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:5422';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 45000,
  expect: { timeout: 10000 },
  workers: 1,
  forbidOnly: !!process.env.CI,
  use: {
    baseURL,
    locale: 'zh-CN',
    timezoneId: 'Asia/Singapore',
    reducedMotion: 'reduce',
    screenshot: 'off',
    trace: 'off',
    video: 'off',
    serviceWorkers: 'block',
  },
  webServer: {
    url: baseURL + '/v1/ping',
    command: 'npm run preview:worker -- --host 127.0.0.1 --port 5422 --strictPort',
    reuseExistingServer: false,
    timeout: 90000,
  },
  projects: [
    { name: 'firefox', use: { browserName: 'firefox', viewport: { width: 1180, height: 830 } } },
    { name: 'chromium', use: { browserName: 'chromium', viewport: { width: 1360, height: 840 } } },
    {
      name: 'mobile-webkit',
      use: {
        browserName: 'webkit',
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        colorScheme: 'dark',
      },
    },
  ],
});
