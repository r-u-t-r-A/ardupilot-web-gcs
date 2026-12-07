import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { connect } from './helpers.ts';

async function openPlan(page: Page) {
  await connect(page);
  await page.getByRole('link', { name: 'Plan' }).click();
  await expect(page.locator('.plan-map .maplibregl-canvas')).toBeVisible();
  await expect(page.locator('.home-marker')).toBeVisible({ timeout: 10_000 }); // vehicle home (after GPS fix)
  await expect(page.locator('.vehicle-dot')).toBeVisible();
}
async function clickMap(page: Page, fx: number, fy: number) {
  const box = (await page.locator('.plan-map').boundingBox())!;
  await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
}
const rows = (page: Page) => page.locator('.mission tbody tr:not(:has(td.empty))');

test('plan a mission on the map, write it, read it back', async ({ page }, info) => {
  await openPlan(page);
  await clickMap(page, 0.3, 0.3);
  await clickMap(page, 0.7, 0.3);
  await clickMap(page, 0.7, 0.7);
  await expect(rows(page)).toHaveCount(3);
  await expect(page.locator('.wp-marker')).toHaveText(['1', '2', '3']);
  await expect(rows(page).nth(1).locator('td').nth(10)).toHaveText(/\d+ m/); // leg distance
  await expect(page.locator('.stats')).toContainText('3 items');

  // Second waypoint becomes a timed loiter; headers follow the selected command
  await rows(page).nth(1).click();
  await page.getByLabel('Command 2').selectOption({ label: 'LOITER_TIME' });
  await expect(page.locator('.mission thead th').nth(2)).toHaveText(/Time|Seconds/i);
  await page.getByLabel(/Command 3/).click();
  await page.getByLabel('Insert command…').selectOption({ label: 'RETURN_TO_LAUNCH' });
  await expect(rows(page)).toHaveCount(4);
  await expect(page.getByLabel('Lat 4')).toBeDisabled(); // RTL has no position
  await page.getByLabel('Default alt').fill('50');
  await page.getByRole('button', { name: 'Set all altitudes' }).click();
  await expect(page.getByLabel('Alt 1')).toHaveValue('50');

  // Drag waypoint 1 on the map: its position changes
  const before = await page.getByLabel('Lat 1').inputValue();
  const m1 = page.locator('.wp-marker', { hasText: /^1$/ });
  const b = (await m1.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 60, b.y + 80, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByLabel('Lat 1')).not.toHaveValue(before);
  await expect(page.getByLabel('Lat 1')).toHaveValue(/^-?\d+\.\d{1,7}$/); // shown to 7 decimals
  await page.waitForTimeout(300); // let the map draw the moved route
  if (info.project.name === 'desktop') await page.screenshot({ path: 'e2e/screenshots/plan.png' });

  await page.getByRole('button', { name: 'Write to vehicle' }).click();
  await expect(page.getByText('Wrote 4 items to the vehicle (confirmed).')).toBeVisible({ timeout: 15_000 });
  const lat2 = await page.getByLabel('Lat 2').inputValue();

  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(rows(page)).toHaveCount(0);
  page.once('dialog', (d) => d.accept()); // "discard unsaved changes?"
  await page.getByRole('button', { name: 'Read from vehicle' }).click();
  await expect(page.getByText('Read 4 items from the vehicle.')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel('Command 2')).toHaveValue('19'); // LOITER_TIME
  await expect(page.getByLabel('Command 4')).toHaveValue('20'); // RETURN_TO_LAUNCH
  await expect(page.getByLabel('Alt 3')).toHaveValue('50');
  expect(Number(await page.getByLabel('Lat 2').inputValue())).toBeCloseTo(Number(lat2), 6);
});

test('save and open mission files', async ({ page }) => {
  await openPlan(page);
  const mpFile = ['QGC WPL 110', '0\t1\t0\t16\t0\t0\t0\t0\t-35.3632621\t149.1652374\t584.090000\t1',
    '1\t0\t3\t22\t0.00000000\t0.00000000\t0.00000000\t0.00000000\t0.00000000\t0.00000000\t20.000000\t1',
    '2\t0\t3\t16\t0.00000000\t0.00000000\t0.00000000\t0.00000000\t-35.36178640\t149.16477740\t30.000000\t1',
    '3\t0\t3\t21\t0.00000000\t0.00000000\t0.00000000\t0.00000000\t-35.36250000\t149.16400000\t0.000000\t1', ''].join('\r\n');
  await page.locator('.mission input[type=file]').setInputFiles({ name: 'test.waypoints', mimeType: 'text/plain', buffer: Buffer.from(mpFile) });
  await expect(page.getByText('Loaded 3 items from test.waypoints.')).toBeVisible();
  await expect(page.getByLabel('Command 1')).toHaveValue('22'); // TAKEOFF
  await expect(page.locator('.wp-marker')).toHaveCount(2); // takeoff has no position
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save file' }).click()]);
  const saved = readFileSync((await download.path())!, 'utf8');
  expect(saved.split('\r\n').slice(2)).toEqual(mpFile.split('\r\n').slice(2)); // items byte-identical (home = vehicle's)
  await page.locator('.mission input[type=file]').setInputFiles({ name: 'bad.plan', mimeType: 'application/json', buffer: Buffer.from('{"fileType":"Plan","mission":{"items":[{"type":"ComplexItem","complexItemType":"survey"}]}}') });
  await expect(page.getByText('"survey" items (surveys, corridors...) are not supported yet')).toBeVisible();
});
