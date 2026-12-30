import { expect, test, type Locator } from '@playwright/test';
import { connect, PLANE_BRIDGE } from './helpers.ts';

/**
 * Number fields must survive typing at human speed while telemetry redraws the screen
 * (regression: every redraw put the old value back into the field).
 */
async function typeSlowly(field: Locator, text: string) {
  await field.click();
  await field.fill('');
  await field.pressSequentially(text, { delay: 250 });
  await expect(field).toHaveValue(text);
  await field.blur();
  await expect(field).toHaveValue(text);
}

test('alert threshold', async ({ page }) => {
  await connect(page, PLANE_BRIDGE);
  await page.getByRole('link', { name: 'Alerts', exact: true }).click();
  await expect(page.getByText('Monitoring this vehicle.')).toBeVisible();
  await typeSlowly(page.getByLabel('Throttle rise that alerts'), '42');
});

test('callout interval', async ({ page }) => {
  await connect(page, PLANE_BRIDGE);
  await page.getByRole('link', { name: 'Voice', exact: true }).click();
  await expect(page.getByText('Airspeed sensor in use and healthy.')).toBeVisible();
  await typeSlowly(page.getByLabel('Every (seconds)', { exact: true }), '12.5');
});

test('DroneCAN parameter', async ({ page }) => {
  await connect(page);
  await page.getByRole('link', { name: 'DroneCAN' }).click();
  await page.getByRole('button', { name: 'Connect to CAN bus' }).click();
  await page.locator('.nodes tbody tr', { hasText: 'mock_gps' }).click();
  await typeSlowly(page.getByRole('textbox', { name: 'GPS_RATE_MS' }), '150'); // staged only, not written
});

test('mission altitude', async ({ page }) => {
  await connect(page);
  await page.getByRole('link', { name: 'Plan' }).click();
  await expect(page.locator('.home-marker')).toBeVisible({ timeout: 10_000 }); // leg distances depend on home
  const box = (await page.locator('.plan-map').boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await typeSlowly(page.getByLabel('Alt 1'), '123');
});
