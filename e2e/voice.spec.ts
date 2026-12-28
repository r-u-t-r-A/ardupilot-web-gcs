import { expect, test, type Page } from '@playwright/test';
import { connect, otherGcsSetsParams, PLANE_BRIDGE } from './helpers.ts';

const plane = (values: Record<string, number>) => otherGcsSetsParams(values, PLANE_BRIDGE);
const go = (page: Page, name: string) => page.getByRole('link', { name, exact: true }).click();

/** A speech engine that records what it says and finishes quickly. */
async function prepare(page: Page) {
  await page.addInitScript(() => {
    const spoken: { text: string; t: number }[] = [];
    Object.assign(window, { spoken });
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        speak: (u: SpeechSynthesisUtterance) => {
          spoken.push({ text: u.text, t: performance.now() });
          setTimeout(() => u.onend?.(new Event('end') as SpeechSynthesisEvent), 200);
        },
        cancel: () => undefined,
        getVoices: () => [],
      },
    });
  });
}
const spoken = (page: Page) => page.evaluate(() => (window as unknown as { spoken: { text: string; t: number }[] }).spoken);
const texts = async (page: Page) => (await spoken(page)).map((s) => s.text);
/** Texts spoken from now on, for this long. */
async function listen(page: Page, ms: number) {
  const n = (await spoken(page)).length;
  await page.waitForTimeout(ms);
  return (await spoken(page)).slice(n);
}
async function setMode(page: Page, label: string) {
  await go(page, 'Flight Data');
  await page.getByRole('combobox', { name: 'Flight mode' }).selectOption({ label });
  await expect(page.getByText('Mode change: accepted')).toBeVisible();
}

test.afterEach(async ({ page }) => {
  await plane({ MOCK_SILENT: 0, MOCK_AIRSPEED: 18 });
  await page.waitForTimeout(1500);
  await setMode(page, 'CRUISE');
});

test('airspeed is spoken in the chosen mode, faster when low, and lost telemetry is announced', async ({ page }) => {
  test.setTimeout(60_000);
  await prepare(page);
  await connect(page, PLANE_BRIDGE);
  await go(page, 'Voice');
  await expect(page.getByText('Airspeed sensor in use and healthy.')).toBeVisible();
  await expect(page.getByText('Warns below 12.0 m/s.')).toBeVisible();
  expect(await listen(page, 3000)).toEqual([]); // CRUISE is not on the list

  await setMode(page, 'FLY_BY_WIRE_A');
  await go(page, 'Parameters'); // works from any view
  const normal = await listen(page, 9500);
  expect(normal.length).toBeGreaterThanOrEqual(2);
  expect(new Set(normal.map((s) => s.text))).toEqual(new Set(['18']));

  await plane({ MOCK_AIRSPEED: 9 });
  await expect.poll(() => texts(page)).toContain('Low speed, 9');
  const low = await listen(page, 5000);
  expect(low.length).toBeGreaterThanOrEqual(2);
  expect(new Set(low.map((s) => s.text))).toEqual(new Set(['Low speed, 9']));

  await plane({ MOCK_AIRSPEED: 15, MOCK_SILENT: 1 });
  await expect.poll(() => texts(page), { timeout: 8000 }).toContain('Telemetry lost');
  expect(await listen(page, 5000)).toEqual([]);
  await plane({ MOCK_SILENT: 0 });
  await expect.poll(async () => (await texts(page)).slice(-1), { timeout: 8000 }).toEqual(['15']);
  expect((await texts(page)).filter((t) => t.startsWith('Telemetry'))).toEqual(['Telemetry lost', 'Telemetry restored']);

  await page.getByRole('button', { name: 'Voice on' }).click();
  expect(await listen(page, 5000)).toEqual([]);
});

test('voice settings are kept', async ({ page }, info) => {
  await prepare(page);
  await connect(page, PLANE_BRIDGE);
  await go(page, 'Voice');
  await page.getByLabel('Altitude above home').check();
  await page.getByLabel('CRUISE', { exact: true }).check();
  await page.getByLabel('Speed unit').selectOption('kmh');
  await expect.poll(() => texts(page)).toContain('Airspeed 65, altitude 100');
  await expect(page.getByLabel('Volume')).toHaveValue('1');
  await expect(page.getByLabel('Speed', { exact: true })).toHaveValue('1.1');
  const interval = page.getByLabel('Every (seconds)', { exact: true });
  await interval.fill('0');
  await interval.blur();
  await expect(interval).toHaveValue('1');
  await page.screenshot({ path: `e2e/screenshots/voice-${info.project.name}.png`, fullPage: true });
  await page.reload();
  await expect(interval).toHaveValue('1');
  await expect(page.getByLabel('CRUISE', { exact: true })).toBeChecked();
  await page.getByRole('button', { name: 'Reset callouts to defaults' }).click();
  await expect(interval).toHaveValue('4');
  await expect(page.getByLabel('CRUISE', { exact: true })).not.toBeChecked();
  await connect(page, PLANE_BRIDGE);
});
