import { deflateSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { connect } from './helpers.ts';

/** A small .apj built like ArduPilot builds them. */
const apj = (boardId: number, size = 20_000) =>
  Buffer.from(JSON.stringify({
    board_id: boardId, magic: 'APJFWv1', summary: boardId === 1043 ? 'Here4FC' : 'OtherBoard', git_identity: 'e2e0beef',
    image_size: size, image: deflateSync(Buffer.from(Array.from({ length: size }, (_, i) => (i * 13) & 0xff))).toString('base64'),
  }));

async function openFirmware(page: Page) {
  await connect(page);
  await page.getByRole('link', { name: 'Firmware' }).click();
  await expect(page.getByText('Connected board: id 1043')).toBeVisible({ timeout: 10_000 });
}

test('detects the board and offers the matching download', async ({ page }) => {
  await openFirmware(page);
  await expect(page.locator('.detected strong')).toContainText('Here4FC');
  await expect(page.getByLabel('Board')).toHaveValue('Here4FC'); // banner disambiguates Here4FC / Here4AP
  await expect(page.getByLabel('Vehicle')).toHaveValue('Copter');
  await expect(page.locator('.download a')).toHaveAttribute('href', 'https://firmware.ardupilot.org/Copter/stable/Here4FC/arducopter.apj');
  await page.getByLabel('Release').selectOption('stable-4.6.0');
  await expect(page.locator('.download a')).toHaveAttribute('href', 'https://firmware.ardupilot.org/Copter/stable-4.6.0/Here4FC/arducopter.apj');
  await page.getByLabel('Vehicle').selectOption('Copter-heli');
  await expect(page.locator('.download a')).toHaveAttribute('href', /Here4FC-heli\/arducopter-heli\.apj$/);
});

test('blocks firmware for a different board and switches to DFU for .hex files', async ({ page }) => {
  await openFirmware(page);
  const file = page.locator('input[type=file]');
  await file.setInputFiles({ name: 'other.apj', mimeType: 'application/json', buffer: apj(140) });
  await expect(page.getByText('the detected board is different')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Flash firmware' })).toBeDisabled();
  await file.setInputFiles({ name: 'fw.hex', mimeType: 'text/plain', buffer: Buffer.from(':00000001FF\n') });
  await expect(page.getByText('This .hex file contains no data.')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'First install / recovery (STM32 DFU)' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'ArduPilot firmware (.apj)' }).click();
  await file.setInputFiles({ name: 'broken.apj', mimeType: 'application/json', buffer: Buffer.from('{"nope":1}') });
  await expect(page.getByText('Not an .apj file')).toBeVisible();
});

test('flashes the connected autopilot through its bootloader and reconnects', async ({ page }, info) => {
  test.setTimeout(60_000);
  await openFirmware(page);
  await page.locator('input[type=file]').setInputFiles({ name: 'arducopter.apj', mimeType: 'application/json', buffer: apj(1043) });
  await expect(page.getByText('✓ matches the detected board')).toBeVisible();
  await page.getByRole('button', { name: 'Flash firmware' }).click();
  const dialog = page.locator('dialog[open]');
  await expect(dialog).toContainText('Here4FC e2e0beef');
  await dialog.getByRole('button', { name: 'Flash firmware' }).click();

  await expect(page.locator('.steps li', { hasText: 'Program' })).toHaveClass(/active|done/, { timeout: 15_000 });
  if (info.project.name === 'desktop') await page.screenshot({ path: 'e2e/screenshots/firmware-flashing.png' });
  await expect(page.getByText('Firmware flashed and verified.')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.log')).toContainText('Found board id 1043');
  await expect(page.locator('.log')).toContainText(/CRC expected 0x([0-9a-f]+), board 0x\1/);
  for (const s of ['Identify', 'Erase', 'Program', 'Verify', 'Reboot']) await expect(page.locator('.steps li', { hasText: s })).toHaveClass(/done/);
  await page.screenshot({ path: `e2e/screenshots/firmware-done-${info.project.name}.png` });

  await page.getByRole('button', { name: 'Reconnect' }).click();
  await expect(page.getByText('Connected board: id 1043')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('footer.status-bar')).toContainText('Connected');
});
