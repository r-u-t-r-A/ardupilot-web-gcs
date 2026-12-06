import { defineConfig } from '@playwright/test';

/**
 * Opt-in tests against a real autopilot (never run by `npm run e2e` or CI):
 *   HW_SERIAL=/dev/ttyACM0 npx playwright test -c playwright.hw.config.ts
 * The UI talks to the board through ws-bridge --serial (WebSerial's port prompt can't be scripted).
 * Non-destructive: never arms or reboots; the one parameter it writes is restored.
 */
const serial = process.env.HW_SERIAL ?? '/dev/ttyACM0';
const baud = process.env.HW_BAUD ?? '115200';

export default defineConfig({
  testDir: 'e2e-hw',
  timeout: 180_000,
  workers: 1,
  reporter: 'list',
  use: { channel: 'chrome', baseURL: 'http://127.0.0.1:5181', viewport: { width: 1280, height: 800 } },
  webServer: [
    { command: `npm run bridge -- --serial ${serial} --baud ${baud} --ws 8798`, port: 8798, reuseExistingServer: false },
    { command: 'npm run dev -w @gcs/web -- --host 127.0.0.1 --port 5181 --strictPort', url: 'http://127.0.0.1:5181', reuseExistingServer: false },
  ],
});
