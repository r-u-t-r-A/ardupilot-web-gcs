import { expect, test, type Page } from '@playwright/test';
import { connect, otherGcsSetsParams } from './helpers.ts';

// Tests share one mock vehicle: sensors back off afterwards
test.afterEach(() => otherGcsSetsParams({ RNGFND1_TYPE: 0, ARSPD_ENABLE: 1, ARSPD_TYPE: 0, ARSPD_OFFSET: 0, FLOW_TYPE: 0 }));

async function openStep(page: Page, step: string) {
  await connect(page);
  await page.getByRole('link', { name: 'Setup' }).click();
  await expect(page.locator('.steps')).toBeVisible({ timeout: 15_000 });
  await page.locator('.steps').getByRole('link', { name: step, exact: true }).click();
}

test('rangefinder: instances, live distance once configured', async ({ page }, info) => {
  await openStep(page, 'Rangefinder');
  await expect(page.locator('.tabs button')).toHaveText(['Rangefinder 1', 'Rangefinder 2', 'Rangefinder 3']);
  await expect(page.getByText(/Choose the sensor type, write, reboot/)).toBeVisible();
  await expect(page.locator('.prow', { hasText: 'RNGFND1_ORIENT' }).locator('select')).toHaveValue('25');
  await otherGcsSetsParams({ RNGFND1_TYPE: 8 }); // as if configured and rebooted
  await expect(page.locator('.live .big')).toHaveText(/^\d+\.\d{2} m$/, { timeout: 5000 });
  await expect(page.locator('.live')).toContainText('0.20 – 7.00 m');
  await expect(page.locator('.live')).toContainText('Down');
  await expect(page.locator('.steps').getByRole('link', { name: 'Rangefinder' })).toHaveClass(/ok/);
  if (info.project.name === 'desktop') await page.screenshot({ path: 'e2e/screenshots/setup-rangefinder.png' });
});

test('airspeed: live pressure and offset calibration', async ({ page }) => {
  await openStep(page, 'Airspeed');
  await expect(page.getByRole('button', { name: 'Calibrate airspeed' })).toHaveCount(0); // sensor disabled
  await otherGcsSetsParams({ ARSPD_TYPE: 1 });
  await expect(page.locator('.live')).toContainText(/Differential pressure\s*-?\d+\.\d Pa/, { timeout: 5000 });
  await expect(page.locator('.live')).toContainText('23.1 °C');
  await page.getByRole('button', { name: 'Calibrate airspeed' }).click();
  await expect(page.getByText('Calibrated: ARSPD_OFFSET is now 200.')).toBeVisible({ timeout: 5000 });
});

test('airspeed switched off with ARSPD_ENABLE explains how to turn it on', async ({ page }) => {
  await openStep(page, 'Airspeed');
  await otherGcsSetsParams({ ARSPD_ENABLE: 0 }); // as on a real ArduCopter 4.7.1
  await expect(page.getByText('Airspeed support is turned off (ARSPD_ENABLE = 0).')).toBeVisible({ timeout: 5000 });
  await expect(page.locator('.prow', { hasText: 'ARSPD_ENABLE' })).toBeVisible();
  await expect(page.locator('.steps').getByRole('link', { name: 'Airspeed' })).not.toHaveClass(/na/);
});

test('optical flow: live quality and EKF sources', async ({ page }) => {
  await openStep(page, 'Optical flow');
  await otherGcsSetsParams({ FLOW_TYPE: 6 });
  await expect(page.locator('.live')).toContainText('180/255', { timeout: 5000 });
  await expect(page.locator('.live')).toContainText('1.50 m');
  await expect(page.locator('.prow', { hasText: 'EK3_SRC1_VELXY' })).toBeVisible();
});
