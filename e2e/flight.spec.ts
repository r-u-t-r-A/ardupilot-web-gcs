import { expect, test, type Page } from '@playwright/test';
import { connect, otherGcsSetsParams } from './helpers.ts';

async function openFlightData(page: Page) {
  await connect(page);
  await page.getByRole('link', { name: 'Flight Data' }).click();
  await expect(page.locator('canvas.hud')).toHaveAttribute('aria-label', /Attitude: roll/);
}

/** Average colour of a canvas region, read back from the HUD itself. */
const hudPixel = (page: Page, fx: number, fy: number) =>
  page.locator('canvas.hud').evaluate((c: HTMLCanvasElement, [x, y]) => {
    const d = c.getContext('2d')!.getImageData(Math.round(c.width * x), Math.round(c.height * y), 1, 1).data;
    return [d[0], d[1], d[2]];
  }, [fx, fy]);

test('HUD, map, quick values, RC and servo bars', async ({ page }, info) => {
  await openFlightData(page);

  // HUD drew sky at the top and ground at the bottom. Sampled at x = 15%: clear of the pitch
  // ladder, roll arc and speed box for any attitude the mock reaches (roll ±14°, pitch ±9°).
  const sky = await hudPixel(page, 0.15, 0.2);
  const ground = await hudPixel(page, 0.15, 0.85);
  expect(sky[2]).toBeGreaterThan(sky[0]); // blue
  expect(ground[0]).toBeGreaterThan(ground[2]); // brown
  // Drawn at device resolution (sharp on HiDPI)
  const ratio = await page.locator('canvas.hud').evaluate((c: HTMLCanvasElement) => c.width / c.clientWidth);
  expect(ratio).toBeCloseTo(info.project.use.deviceScaleFactor ?? 1, 1);

  // Map with vehicle and home markers (home is requested once there is a fix)
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await expect(page.locator('.vehicle-marker')).toBeVisible();
  await expect(page.locator('.home-marker')).toBeVisible({ timeout: 10_000 });

  const quick = page.locator('.quick');
  await expect(quick.locator('.item', { hasText: 'Satellites' })).toContainText('14');
  await expect(quick.locator('.item', { hasText: 'To home' })).toContainText(/\d+\s*m$/);
  await expect(quick.locator('.item', { hasText: 'EKF' }).locator('.value')).toHaveClass(/good/);

  await expect(page.getByText('Pre-arm checks pass')).toBeVisible();

  await page.getByRole('tab', { name: 'RC input' }).click();
  await expect(page.locator('.bar-row', { hasText: 'RC5' })).toContainText('Flight mode');
  await expect(page.locator('.bar-row', { hasText: 'RC3' })).toContainText('Throttle');
  await expect(page.locator('.bar-row', { hasText: 'RC5' })).toContainText('1165');
  await page.screenshot({ path: `e2e/screenshots/flight-${info.project.name}.png` });

  await page.getByRole('tab', { name: 'Servo output' }).click();
  await expect(page.locator('.bar-row', { hasText: 'S1' }).first()).toContainText('1000');
});

test('arm, change mode, disarm', async ({ page }) => {
  await openFlightData(page);
  await page.getByRole('button', { name: 'Arm', exact: true }).click();
  const dialog = page.locator('dialog[open]');
  await expect(dialog).toContainText('Motors will spin');
  await dialog.getByRole('button', { name: 'Arm', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Disarm' })).toBeVisible();
  await expect(page.locator('canvas.hud')).toBeVisible();

  await page.getByRole('tab', { name: 'Servo output' }).click();
  await expect.poll(async () => Number((await page.locator('.bar-row', { hasText: 'S1' }).first().locator('.us').innerText()))).toBeGreaterThan(1100);

  await page.getByRole('combobox', { name: 'Flight mode' }).selectOption({ label: 'LOITER' });
  await expect(page.getByText('Mode change: accepted')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Flight mode' })).toHaveValue('5');

  await page.getByRole('button', { name: 'Disarm' }).click();
  await expect(page.getByRole('button', { name: 'Arm', exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'Flight mode' }).selectOption({ label: 'STABILIZE' });
});

test('pre-arm failure is shown and arming is refused', async ({ page }, info) => {
  await openFlightData(page);
  // Uncalibrated accelerometers, as the vehicle sees it (restored at the end)
  await otherGcsSetsParams({ INS_ACCOFFS_X: 0, INS_ACCOFFS_Y: 0, INS_ACCOFFS_Z: 0 });
  try {
    await expect(page.getByText('Pre-arm checks failing')).toBeVisible({ timeout: 5000 });
    await page.getByRole('button', { name: 'Check now' }).click();
    await expect(page.locator('.prearm li', { hasText: 'Accels not calibrated' })).toBeVisible();

    await page.getByRole('button', { name: 'Arm', exact: true }).click();
    const dialog = page.locator('dialog[open]');
    await expect(dialog).toContainText('Accels not calibrated');
    await dialog.getByLabel('Force arm (skip pre-arm checks)').check();
    await expect(dialog).toContainText('never to get a vehicle into the air');
    await dialog.getByLabel('Force arm (skip pre-arm checks)').uncheck();
    await page.screenshot({ path: `e2e/screenshots/flight-arm-dialog-${info.project.name}.png` });
    await dialog.getByRole('button', { name: 'Arm', exact: true }).click();
    await expect(page.getByText('Arm refused (FAILED)')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Arm', exact: true })).toBeVisible();

    // Overview lists the failing check by name (regression: names were blank or "CHECK")
    await page.getByRole('link', { name: 'Overview' }).click();
    const sensors = page.locator('section.card', { hasText: 'Sensors' });
    await expect(sensors.locator('li')).toHaveText(['Pre-arm checks']);
    await page.getByRole('link', { name: 'Flight Data' }).click();
  } finally {
    await otherGcsSetsParams({ INS_ACCOFFS_X: 0.0123, INS_ACCOFFS_Y: -0.081, INS_ACCOFFS_Z: 0.204 });
  }
  await expect(page.getByText('Pre-arm checks pass')).toBeVisible({ timeout: 5000 });
});
