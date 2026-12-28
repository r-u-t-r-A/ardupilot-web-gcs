import { expect, test, type Page } from '@playwright/test';
import { connect, otherGcsSetsParams, PLANE_BRIDGE } from './helpers.ts';

const engine = (mul: number) => otherGcsSetsParams({ SIM_ENGINE_MUL: mul }, PLANE_BRIDGE);

/** Short windows (their allowed minimum), and a speech engine that records what it is told. */
async function prepare(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('gcs.alerts.v1')) {
      localStorage.setItem('gcs.alerts.v1', JSON.stringify({ throttleAirspeed: { values: { window: 3, hold: 2, baseline: 20 } } }));
    }
    const spoken: string[] = [];
    Object.assign(window, { spoken });
    Object.defineProperty(window, 'speechSynthesis', { value: { speak: (u: SpeechSynthesisUtterance) => spoken.push(u.text), cancel: () => undefined } });
  });
}
const spoken = (page: Page) => page.evaluate(() => (window as unknown as { spoken: string[] }).spoken);
const go = (page: Page, name: string) => page.getByRole('link', { name, exact: true }).click();

test.afterEach(() => engine(1));

test('a loss of thrust raises an alert from any view; acknowledge and recovery', async ({ page }, info) => {
  test.setTimeout(90_000);
  await prepare(page);
  await connect(page, PLANE_BRIDGE);
  await go(page, 'Alerts');
  await expect(page.getByText('Monitoring this vehicle.')).toBeVisible();
  await page.screenshot({ path: `e2e/screenshots/alerts-settings-${info.project.name}.png`, fullPage: true });

  await page.waitForTimeout(12_000); // collect a baseline
  await expect(page.getByText('active alert')).toHaveCount(0);
  await engine(0.55);
  await expect(page.getByText('1 active alert')).toBeVisible({ timeout: 15_000 });
  expect(await spoken(page)).toEqual([expect.stringMatching(/^Power check, throttle up 4\d percent$/)]);

  await page.getByText('1 active alert').click();
  const banner = page.locator('.alert-banner');
  await expect(banner).toContainText('Throttle 91 % at 18 m/s, baseline 50 %');
  await page.getByRole('tab', { name: 'Alerts (1)' }).click();
  await page.screenshot({ path: `e2e/screenshots/alerts-${info.project.name}.png` });
  await banner.getByRole('button', { name: 'Acknowledge' }).click();
  await expect(banner).toHaveCount(0);
  await expect(page.locator('.alerts-panel')).toContainText('Acknowledged');

  await engine(1);
  await expect(page.locator('.alerts-panel')).toContainText('No active alerts.', { timeout: 20_000 });
  await expect(page.locator('.alerts-panel')).toContainText('Back to normal');
  expect(await spoken(page)).toHaveLength(1);
});

test('settings are kept, checked and explained; voice can be muted', async ({ page }) => {
  await prepare(page);
  await connect(page, PLANE_BRIDGE);
  await go(page, 'Alerts');
  const card = page.locator('[data-detector="throttleAirspeed"]');
  const rise = card.getByLabel('Throttle rise that alerts');
  await rise.fill('500');
  await rise.blur();
  await expect(rise).toHaveValue('80');
  await rise.fill('');
  await rise.blur();
  await expect(rise).toHaveValue('80');
  await card.getByLabel('Detector').selectOption('off');
  await expect(card).toContainText('Switched off.');
  await page.getByRole('button', { name: 'Test voice' }).click();
  expect(await spoken(page)).toEqual(['Voice alerts are working']);
  await page.getByRole('button', { name: 'Voice on' }).click();
  await expect(page.getByRole('button', { name: 'Test voice' })).toBeDisabled();

  await page.reload();
  await expect(rise).toHaveValue('80');
  await expect(card.getByLabel('Detector')).toHaveValue('off');
  await expect(page.getByRole('button', { name: 'Voice muted' })).toBeVisible();
  await card.getByRole('button', { name: 'Reset to defaults' }).click();
  await expect(rise).toHaveValue('25');
  await expect(card.getByLabel('Detector')).toHaveValue('auto');
});
