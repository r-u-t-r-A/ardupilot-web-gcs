import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { MavlinkSerializer } from '@gcs/mavlink';
import { WebSocket } from 'ws';

const PDEF = readFileSync(new URL('../packages/param-meta/test/copter-excerpt.pdef.xml', import.meta.url), 'utf8');

async function connect(page: Page) {
  // Hermetic: serve parameter docs from the fixture instead of autotest.ardupilot.org
  await page.context().route('https://autotest.ardupilot.org/**', (route) =>
    route.fulfill({ body: PDEF, contentType: 'application/xml', headers: { 'Access-Control-Allow-Origin': '*' } }),
  );
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Connection' }).selectOption('ws');
  await page.getByLabel('URL').fill('ws://127.0.0.1:8799');
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.getByRole('link', { name: 'Parameters' }).click();
  await expect(page.getByText(/1000 parameters via MAVFTP/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('docs: stable 4.6.0')).toBeVisible();
}

/** Acts as a second ground station on the bridge and writes a parameter on the vehicle. */
async function otherGcsSetsParam(name: string, value: number): Promise<number> {
  const ws = new WebSocket('ws://127.0.0.1:8799');
  await new Promise((r) => ws.once('open', r));
  ws.send(new MavlinkSerializer(250, 190).encode('PARAM_SET', { target_system: 1, target_component: 1, param_id: name, param_value: value, param_type: 6 }));
  setTimeout(() => ws.close(), 500);
  return value;
}

const row = (page: Page, name: string) => page.locator('.scroller .row', { has: page.locator('.name', { hasText: new RegExp(`^${name}$`) }) });

test('loads, edits, writes and reboots', async ({ page }, info) => {
  await connect(page);

  // Enum editor with documentation; pick a value different from the current one
  await page.getByPlaceholder('Search parameters').fill('frame_class');
  const frame = row(page, 'FRAME_CLASS');
  const select = frame.locator('select');
  const target = (await select.inputValue()) === '2' ? '3' : '2';
  await select.selectOption(target);
  await expect(frame).toHaveClass(/pending/);
  await frame.click();
  await expect(page.locator('.detail')).toContainText('Controls major frame class');

  // Numeric editor
  await page.getByPlaceholder('Search parameters').fill('ATC_RAT_RLL_P');
  const p = row(page, 'ATC_RAT_RLL_P').locator('input');
  const newP = (await p.inputValue()) === '0.2' ? '0.21' : '0.2';
  await p.fill(newP);
  await p.press('Enter');

  // Documented values that are only suggestions (there is a range): free entry + datalist
  await page.getByPlaceholder('Search parameters').fill('ATC_ACCEL_P_MAX');
  const accel = row(page, 'ATC_ACCEL_P_MAX').locator('input');
  await expect(accel).toHaveAttribute('list', 'pv-ATC_ACCEL_P_MAX');
  await expect(page.locator('datalist#pv-ATC_ACCEL_P_MAX option')).not.toHaveCount(0);

  // Regression: focusing a field selects its row (re-rendering the table); typed text must
  // survive re-renders until committed, and Escape abandons the edit.
  await page.getByPlaceholder('Search parameters').fill('DISARM_DELAY');
  const disarm = row(page, 'DISARM_DELAY').locator('input');
  const disarmBefore = await disarm.inputValue();
  await disarm.fill('42');
  // Another GCS changes a parameter meanwhile: the vehicle broadcasts it and the table re-renders.
  const angle = await otherGcsSetsParam('ANGLE_MAX', 3000 + Math.floor(Math.random() * 1000));
  await expect.poll(() => page.evaluate(() => document.body.dataset.lastParamChange)).toBe(`ANGLE_MAX=${angle}`);
  await expect(disarm).toHaveValue('42');
  await disarm.press('Escape');
  await expect(disarm).toHaveValue(disarmBefore);
  await expect(row(page, 'DISARM_DELAY')).not.toHaveClass(/pending/);

  // Invalid input is rejected and not staged
  await page.getByPlaceholder('Search parameters').fill('RTL_ALT');
  const rtl = row(page, 'RTL_ALT').locator('input');
  await rtl.fill('abc');
  await rtl.press('Enter');
  await expect(rtl).toHaveClass(/invalid/);

  await page.getByRole('button', { name: 'Write 2 changes' }).click();
  await expect(page.getByRole('button', { name: 'No changes to write' })).toBeDisabled();
  await expect(page.getByText('Some written parameters only take effect after a reboot.')).toBeVisible();

  // Values survive a full refresh from the vehicle
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByText(/1000 parameters via MAVFTP/)).toBeVisible({ timeout: 15_000 });
  await page.getByPlaceholder('Search parameters').fill('');
  await page.getByPlaceholder('Search parameters').fill('FRAME_CLASS');
  await expect(row(page, 'FRAME_CLASS').locator('select')).toHaveValue(target);
  await page.getByPlaceholder('Search parameters').fill('ATC_RAT_RLL_P');
  await expect(row(page, 'ATC_RAT_RLL_P').locator('input')).toHaveValue(newP);

  await page.getByPlaceholder('Search parameters').fill('');
  await page.screenshot({ path: `e2e/screenshots/params-${info.project.name}.png` });
});

test('bitmask editor', async ({ page }) => {
  await connect(page);
  await page.getByPlaceholder('Search parameters').fill('PILOT_THR_BHV');
  const r = row(page, 'PILOT_THR_BHV');
  const before = Number(await r.locator('input').inputValue());
  await r.getByTitle('Edit bits').click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByLabel(/High throttle cancels landing/).click(); // bit 1 toggles
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect(r.locator('input')).toHaveValue(String(before ^ 2));
  await expect(r).toHaveClass(/pending/);
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(r.locator('input')).toHaveValue(String(before));
});

test('save to file, then load a file and stage its differences', async ({ page }, info) => {
  await connect(page);

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save file' }).click()]);
  const saved = readFileSync((await download.path())!, 'utf8');
  expect(saved).toMatch(/^# Saved by ArduPilot Web GCS/);
  expect(saved).toMatch(/\nBATT_CAPACITY,5200\n/);
  expect(saved.split('\n').filter((l) => l && !l.startsWith('#'))).toHaveLength(1000);

  const current = Number(saved.match(/\nRTL_ALT,(\d+)/)![1]);
  const file = [`RTL_ALT,${current + 100}`, 'FORMAT_VERSION,1', 'BATT_CAPACITY,5200', 'NO_SUCH_PARAM,3'].join('\n');
  await page.locator('input[type=file]').setInputFiles({ name: 'test.param', mimeType: 'text/plain', buffer: Buffer.from(file) });

  const dialog = page.locator('dialog[open]');
  await expect(dialog).toContainText('Compare with test.param');
  await expect(dialog).toContainText('Skipped 1 volatile parameters');
  await expect(dialog).toContainText('not on this vehicle');
  await expect(dialog.locator('.row').filter({ hasText: 'BATT_CAPACITY' })).toHaveCount(0); // unchanged: not listed
  await page.screenshot({ path: `e2e/screenshots/params-compare-${info.project.name}.png` });
  await dialog.getByRole('button', { name: 'Stage 1 change' }).click();

  await expect(page.getByText('Changes are staged')).toBeVisible();
  await expect(row(page, 'RTL_ALT').locator('input')).toHaveValue(String(current + 100));
  await page.getByRole('button', { name: 'Write 1 change' }).click();
  await expect(page.getByRole('button', { name: 'No changes to write' })).toBeDisabled();
  await expect(row(page, 'RTL_ALT')).toHaveCount(0); // "pending only" filter: nothing left
});
