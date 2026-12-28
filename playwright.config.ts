import { defineConfig } from '@playwright/test';

/**
 * End-to-end: mock ArduCopter (TCP) -> ws-bridge -> app in Chrome.
 * Uses the system Chrome (channel: 'chrome'); no browser download needed.
 * Ports are deliberately not SITL's defaults so a running SITL is not disturbed.
 */
export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  workers: 1, // all tests share one mock vehicle through the bridge
  use: { channel: 'chrome', baseURL: 'http://127.0.0.1:5180' },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'hidpi', use: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 } },
  ],
  webServer: [
    { command: 'npm run mock -- 5799 --esp32 5797 --plane 5796', port: 5799, reuseExistingServer: false },
    { command: 'npm run bridge -- --tcp 127.0.0.1:5799 --ws 8799', port: 8799, reuseExistingServer: false },
    // a simulated ESP32 ROM loader for the ESP32 flashing tests
    { command: 'npm run bridge -- --tcp 127.0.0.1:5797 --ws 8797', port: 8797, reuseExistingServer: false },
    // a simulated plane in cruise, for the alerts
    { command: 'npm run bridge -- --tcp 127.0.0.1:5796 --ws 8796', port: 8796, reuseExistingServer: false },
    { command: 'npm run dev -w @gcs/web -- --host 127.0.0.1 --port 5180 --strictPort', url: 'http://127.0.0.1:5180', reuseExistingServer: false },
  ],
});
