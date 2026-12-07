import { expect, test, type Page } from '@playwright/test';
import { connect } from './helpers.ts';

async function openCan(page: Page) {
  await connect(page);
  await page.getByRole('link', { name: 'DroneCAN' }).click();
  await page.getByRole('button', { name: 'Connect to CAN bus' }).click();
  await expect(page.locator('.nodes tbody tr')).toHaveCount(3, { timeout: 10_000 });
}
const nodeRow = (page: Page, id: number) => page.locator('.nodes tbody tr', { has: page.locator('td:first-child', { hasText: new RegExp(`^${id}$`) }) });

test('lists the DroneCAN devices on the autopilot bus', async ({ page }, info) => {
  await openCan(page);
  await expect(nodeRow(page, 124)).toContainText('org.ardupilot.mock_gps');
  await expect(nodeRow(page, 124)).toContainText('OK');
  await expect(nodeRow(page, 124)).toContainText('OPERATIONAL');
  await expect(nodeRow(page, 124).locator('td').nth(5)).toContainText(/^1\.\d+/);
  await expect(nodeRow(page, 125)).toContainText('org.ardupilot.mock_airspeed');
  await expect(nodeRow(page, 10)).toContainText('org.ardupilot.mock_autopilot');
  await expect(page.locator('.controls')).toContainText(/\d+ frames · 3 nodes · 0 CRC errors/);
  await page.screenshot({ path: `e2e/screenshots/dronecan-${info.project.name}.png` });
});

test('edits, saves and restarts a device', async ({ page }) => {
  await openCan(page);
  await nodeRow(page, 124).click();
  const params = page.locator('table.params tbody tr');
  await expect(params).toHaveCount(8);
  const rate = page.getByRole('textbox', { name: 'GPS_RATE_MS' });
  await expect(page.locator('table.params tr', { hasText: 'GPS_RATE_MS' })).toContainText('50 … 200');
  await rate.fill('10');
  await rate.press('Enter');
  await page.getByRole('button', { name: 'Write 1 change' }).click();
  await expect(page.getByText('GPS_RATE_MS: device kept 50')).toBeVisible(); // clamped to its minimum
  await expect(rate).toHaveValue('50');
  // Tests share one mock vehicle: flip whatever state DEBUG is in
  const debug = page.getByRole('checkbox', { name: 'DEBUG' });
  const wasOn = await debug.isChecked();
  await debug.setChecked(!wasOn);
  await page.getByRole('button', { name: 'Write 1 change' }).click();
  await expect(page.getByText('Written.')).toBeVisible();
  await page.getByRole('button', { name: 'Save to device' }).click();
  await expect(page.getByText("Saved to the device's flash.")).toBeVisible();
  await page.getByRole('button', { name: 'Restart node' }).click();
  await expect(page.getByText('Restart requested.')).toBeVisible();
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(debug).toBeChecked({ checked: !wasOn }); // saved: survives the restart
});

test('updates a device over the bus', async ({ page }, info) => {
  test.setTimeout(60_000);
  await openCan(page);
  await nodeRow(page, 125).click();
  const before = await nodeRow(page, 125).locator('td').nth(5).innerText();
  await page.getByRole('tab', { name: 'Firmware update' }).click();
  await page.locator('input[type=file]').setInputFiles({ name: 'AP_Periph.bin', mimeType: 'application/octet-stream', buffer: Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 11) & 0xff)) });
  await expect(page.getByText('AP_Periph.bin · 4.9 KB')).toBeVisible();
  await page.getByRole('button', { name: 'Update firmware' }).click();
  await expect(page.getByText(/Transferring [\d.]+ KB of 4.9 KB/)).toBeVisible();
  if (info.project.name === 'desktop') await page.screenshot({ path: 'e2e/screenshots/dronecan-update.png' });
  await expect(page.getByText('Update complete.')).toBeVisible({ timeout: 30_000 });
  await expect(nodeRow(page, 125).locator('td').nth(5)).not.toHaveText(before); // new software version
  await expect(page.locator('.log')).toContainText('updated to');
});

test('explains a disabled CAN port', async ({ page }) => {
  await connect(page);
  await page.getByRole('link', { name: 'DroneCAN' }).click();
  await page.getByLabel('Bus').selectOption('2');
  await expect(page.getByText('CAN port 2 is disabled on the autopilot')).toBeVisible();
  await expect(page.locator('.fix code', { hasText: 'CAN_P2_DRIVER' })).toBeVisible();
  await page.getByLabel('Bus').selectOption('1');
  await expect(page.getByText('CAN port 1 is disabled')).toHaveCount(0);
});
