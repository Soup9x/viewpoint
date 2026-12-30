import { defineConfig, devices } from '@playwright/test';

const PORT = 8123;

export default defineConfig({
  testDir: 'e2e',
  // One shared pretend bar, so tests take turns.
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: `http://localhost:${PORT}`,
    launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
  },
  projects: [
    { name: 'computer', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'tablet', use: { viewport: { width: 1180, height: 820 }, hasTouch: true } },
    { name: 'phone', use: { ...devices['iPhone 14'], defaultBrowserType: 'chromium' } },
  ],
  webServer: [
    { port: PORT, flags: '' },
    { port: PORT + 1, flags: ' --channels' },
  ].map(({ port, flags }) => ({
    command: `node src/server/main.ts --demo --port ${port}${flags}`,
    url: `http://localhost:${port}/api/session`,
    reuseExistingServer: false,
  })),
});
