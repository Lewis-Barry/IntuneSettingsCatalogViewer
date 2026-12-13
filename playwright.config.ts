import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  timeout: 60_000,
  use: {
    baseURL: 'http://127.0.0.1:4173', browserName: 'chromium',
    launchOptions: { args: ['--host-resolver-rules=MAP stats.conditionalaccess.uk ~NOTFOUND'] },
  },
  webServer: {
    command: 'node tests/serve-export.mjs',
    url: 'http://127.0.0.1:4173/',
    reuseExistingServer: false,
  },
});
