import { expect, test, type Page } from '@playwright/test';
import { connect, otherGcsSetsParams, PLANE_BRIDGE } from './helpers.ts';

/** A scripted game controller: tests set window.pad, null = unplugged. */
async function prepare(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { pad: { axes: number[]; on: number[] } | null; hidden: boolean; spoken: string[] };
    Object.assign(w, { pad: { axes: [0, 0, -1, 0, 0, 0], on: [] }, hidden: false, spoken: [] });
    navigator.getGamepads = () =>
      w.pad
        ? [{
            index: 0, id: 'Test Radio Joystick', connected: true, mapping: '', axes: w.pad.axes,
            buttons: Array.from({ length: 8 }, (_, i) => ({ pressed: w.pad!.on.includes(i), value: 0 })),
          } as unknown as Gamepad]
        : [];
    Object.defineProperty(document, 'visibilityState', { get: () => (w.hidden ? 'hidden' : 'visible') });
    Object.defineProperty(window, 'speechSynthesis', {
      value: { speak: (u: SpeechSynthesisUtterance) => w.spoken.push(u.text), cancel: () => undefined, getVoices: () => [] },
    });
  });
}
const pad = (page: Page, p: { axes?: number[]; on?: number[] } | null) =>
  page.evaluate((x) => {
    const w = window as unknown as { pad: object | null };
    w.pad = x && { axes: [0, 0, -1, 0, 0, 0], on: [], ...w.pad, ...x };
  }, p);
const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((h) => {
    Object.assign(window, { hidden: h });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
const go = (page: Page, name: string) => page.getByRole('link', { name, exact: true }).click();
const row = (page: Page, ch: number) => page.locator(`[data-channel="${ch}"]`);
const takeButton = (page: Page) => page.getByRole('button', { name: 'Take control' });

async function take(page: Page) {
  await expect(takeButton(page)).toBeEnabled({ timeout: 10_000 });
  await takeButton(page).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('does not notice if its RC receiver loses signal')).toBeVisible(); // only some channels are mapped
  await expect(dialog.getByRole('button', { name: 'Take control' })).toBeDisabled();
  await dialog.getByLabel('I have checked').check();
  await dialog.getByRole('button', { name: 'Take control' }).click();
  await expect(page.getByText('The joystick controls the mapped channels.')).toBeVisible();
}
/** Maps roll to axis 1 and channel 9 to a switch, by moving them. */
async function mapByMoving(page: Page) {
  await row(page, 1).getByRole('button', { name: 'Detect' }).click();
  await pad(page, { axes: [1, 0, -1, 0, 0, 0] });
  await expect(row(page, 1).getByLabel('Source of channel 1')).toHaveValue('axis');
  await expect(row(page, 1).locator('[data-out]')).toHaveText('2006'); // RC1_MAX
  await row(page, 9).getByRole('button', { name: 'Detect' }).click();
  await pad(page, { on: [3] });
  await expect(row(page, 9).getByLabel('Button of channel 9')).toHaveValue('3');
  await expect(row(page, 9).locator('[data-out]')).toHaveText('2000');
}

test('map by moving, take control, release from another view', async ({ page }, info) => {
  await prepare(page);
  await connect(page);
  await go(page, 'Joystick');
  await expect(takeButton(page)).toBeDisabled(); // nothing mapped
  await mapByMoving(page);
  await expect(row(page, 9).locator('[data-vehicle]')).toHaveText('—');
  await take(page);
  await expect(row(page, 1).locator('[data-vehicle]')).toHaveText('2006');
  await expect(row(page, 9).locator('[data-vehicle]')).toHaveText('2000');
  await expect(row(page, 1).getByLabel('Source of channel 1')).toBeDisabled(); // no edits while in control
  await pad(page, { axes: [-1, 0, -1, 0, 0, 0], on: [] });
  await expect(row(page, 1).locator('[data-vehicle]')).toHaveText('982');
  await expect(row(page, 9).locator('[data-vehicle]')).toHaveText('1000');
  await page.waitForTimeout(3500);
  await expect(page.getByText('does not use the joystick')).toHaveCount(0);
  await page.screenshot({ path: `e2e/screenshots/joystick-${info.project.name}.png`, fullPage: true });

  await go(page, 'Parameters'); // control goes on in other views
  await page.waitForTimeout(1000);
  const status = page.locator('footer.status-bar');
  await expect(status).toContainText('Joystick active');
  await status.getByRole('button', { name: 'Release control' }).click();
  await expect(status).not.toContainText('Joystick');
  await go(page, 'Joystick');
  await expect(row(page, 9).locator('[data-vehicle]')).toHaveText('—');

  await page.reload();
  await expect(row(page, 9).getByLabel('Button of channel 9')).toHaveValue('3'); // kept for this device
});

test('unplugging or hiding the page releases control, and it does not come back by itself', async ({ page }) => {
  await prepare(page);
  await connect(page);
  await go(page, 'Joystick');
  await mapByMoving(page);
  await take(page);
  await expect(row(page, 9).locator('[data-vehicle]')).toHaveText('2000');
  await pad(page, null);
  await expect(page.getByText('Joystick control lost: the device was disconnected.')).toBeVisible();
  await pad(page, { on: [3] });
  await expect(row(page, 9).locator('[data-out]')).toHaveText('2000');
  await expect(row(page, 9).locator('[data-vehicle]')).toHaveText('—');
  await expect(takeButton(page)).toBeVisible();

  await take(page);
  await setHidden(page, true);
  await expect(page.getByText('Joystick control lost: the page was hidden.')).toBeVisible();
  await setHidden(page, false);
  await expect(row(page, 9).locator('[data-vehicle]')).toHaveText('—');
  await expect(takeButton(page)).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { spoken: string[] }).spoken)).toContain('Joystick control lost');
});

test('calibration: an off-centre stick rests in the middle, and stays so after a reload', async ({ page }, info) => {
  await prepare(page);
  await page.goto('/');
  await go(page, 'Joystick');
  await pad(page, { axes: [0.09, -0.16, 0, 0, 0, 0] });
  const panel = page.getByRole('group', { name: 'Calibration' });
  await panel.getByRole('button', { name: 'Calibrate' }).click();
  await panel.getByRole('button', { name: 'Next' }).click();
  await expect(panel.getByText('to all its ends')).toBeVisible();
  await pad(page, { axes: [-0.9, -0.9, -0.9, -0.9, 0, 0] });
  await page.waitForTimeout(150);
  await pad(page, { axes: [0.9, 0.9, 0.9, 0.9, 0, 0] });
  await expect(panel.getByText('moved', { exact: true })).toHaveCount(4);
  await page.screenshot({ path: `e2e/screenshots/joystick-calibration-${info.project.name}.png` });
  await panel.getByRole('button', { name: 'Next' }).click();
  await pad(page, { axes: [0.08, -0.15, 0, 0, 0, 0] });
  await panel.getByRole('button', { name: 'Next' }).click();
  await expect(panel.getByText('Calibration saved.')).toBeVisible();
  await expect(panel.getByText('left as before: axes 5, 6')).toBeVisible();
  await panel.getByRole('button', { name: 'Close' }).click();
  const second = page.locator('.live .mark').nth(1);
  await expect(second).toHaveAttribute('style', /left: 50%/);
  await page.reload();
  await pad(page, { axes: [0.09, -0.16, 0, 0, 0, 0] });
  await expect(page.getByText('This device is calibrated.')).toBeVisible();
  await expect(second).toHaveAttribute('style', /left: 50%/);
});

test.describe('vehicle settings', () => {
  test.afterEach(() => otherGcsSetsParams({ RC_OPTIONS: 32, FS_THR_ENABLE: 1 }));

  test('settings that prevent control are explained and block it', async ({ page }) => {
    await prepare(page);
    await connect(page);
    await go(page, 'Joystick');
    await mapByMoving(page);
    await expect(takeButton(page)).toBeEnabled({ timeout: 10_000 });
    await otherGcsSetsParams({ RC_OPTIONS: 34, FS_THR_ENABLE: 0 });
    await expect(page.getByText('so the joystick has no effect')).toBeVisible();
    await expect(page.getByText('FS_THR_ENABLE is 0')).toBeVisible();
    await expect(takeButton(page)).toBeDisabled();
  });
});

test.describe('armed plane', () => {
  test.afterEach(async ({ page }) => {
    await go(page, 'Flight Data');
    await page.getByRole('combobox', { name: 'Flight mode' }).selectOption({ label: 'CRUISE' });
    await expect(page.getByText('Mode change: accepted')).toBeVisible();
  });

  test('a throttle jump needs consent; a 3-position switch selects flight modes', async ({ page }) => {
    await prepare(page);
    await connect(page, PLANE_BRIDGE);
    await go(page, 'Joystick');
    await expect(page.getByText("The vehicle's settings are suitable")).toBeVisible({ timeout: 10_000 });
    await row(page, 3).getByLabel('Source of channel 3').selectOption('axis');
    await row(page, 3).getByLabel('Axis of channel 3').selectOption('2'); // fully down; the plane's throttle is not
    await row(page, 7).getByLabel('Source of channel 7').selectOption('switch2'); // arms and disarms this plane
    await row(page, 7).getByLabel('Button of channel 7').selectOption('5');
    await pad(page, { on: [5] });
    for (const [pos, mode] of [['0', 'FLY_BY_WIRE_A'], ['2', 'RTL']] as const) {
      await page.getByRole('button', { name: 'Add action' }).click();
      const a = page.locator('[data-action]').last();
      await a.getByLabel('Trigger type').selectOption('switch3');
      await a.getByLabel('Trigger position').selectOption(pos);
      await a.getByLabel('Action', { exact: true }).selectOption({ label: mode });
    }
    await expect(takeButton(page)).toBeEnabled();
    await takeButton(page).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('the throttle would jump')).toBeVisible();
    await dialog.getByLabel('I have checked').check();
    await expect(dialog.getByText('Channel 7 arms, disarms or stops the motors')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Take control' })).toBeDisabled(); // no consent for this one
    await pad(page, { on: [] });
    await dialog.getByRole('button', { name: 'Take control' }).click();
    await expect(page.getByText('The joystick controls the mapped channels.')).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page.getByRole('status')).toHaveCount(0); // the switch's position at the start is no command
    await pad(page, { on: [1] });
    await expect(page.getByRole('status')).toHaveText(/^RTL: accepted/);
    await pad(page, { on: [] });
    await expect(page.getByRole('status')).toHaveText(/^FLY_BY_WIRE_A: accepted/);
    await page.getByRole('button', { name: 'Release control' }).first().click();
  });
});
