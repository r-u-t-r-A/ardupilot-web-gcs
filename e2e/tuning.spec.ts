import { expect, test, type Page } from '@playwright/test';
import { connect, otherGcsSetsParams } from './helpers.ts';

// Mock defaults of everything the calculator writes (tests share one mock vehicle)
const DEFAULTS = {
  ACRO_YAW_P: 4.5, ATC_ACCEL_P_MAX: 110000, ATC_ACCEL_R_MAX: 110000, ATC_ACCEL_Y_MAX: 27000, ATC_THR_MIX_MAN: 0.1,
  ATC_RAT_PIT_FLTD: 20, ATC_RAT_PIT_FLTE: 0, ATC_RAT_PIT_FLTT: 20, ATC_RAT_RLL_FLTD: 20, ATC_RAT_RLL_FLTE: 0, ATC_RAT_RLL_FLTT: 20,
  ATC_RAT_YAW_FLTD: 0, ATC_RAT_YAW_FLTE: 2.5, ATC_RAT_YAW_FLTT: 20, INS_ACCEL_FILTER: 20, INS_GYRO_FILTER: 20,
  MOT_THST_EXPO: 0.65, MOT_THST_HOVER: 0.35, BATT_ARM_VOLT: 0, BATT_CRT_VOLT: 0, BATT_LOW_VOLT: 10.5, MOT_BAT_VOLT_MAX: 0, MOT_BAT_VOLT_MIN: 0,
};
test.afterEach(() => otherGcsSetsParams(DEFAULTS));

async function openTuning(page: Page, tab: string) {
  await connect(page);
  await page.getByRole('link', { name: 'Tuning' }).click();
  await page.getByRole('link', { name: tab }).click();
}
const row = (page: Page, name: string) => page.locator('tr', { has: page.locator('td.mono', { hasText: new RegExp(`^${name}$`) }) });

test('initial parameter calculator, as Mission Planner computes it', async ({ page }, info) => {
  await openTuning(page, 'Initial parameters');
  await expect(page.getByLabel('Prop size (inches)')).toHaveValue('9');
  await expect(page.getByLabel('Battery cells')).toHaveValue('4');
  await page.getByRole('button', { name: 'Calculate' }).click();
  // 9" props, 4S LiPo: the values Mission Planner's ConfigInitialParams produces
  await expect(row(page, 'INS_GYRO_FILTER').locator('td.new')).toHaveText('46');
  await expect(row(page, 'ATC_ACCEL_P_MAX').locator('td.new')).toHaveText('125900');
  await expect(row(page, 'ATC_ACCEL_Y_MAX').locator('td.new')).toHaveText('27900');
  await expect(row(page, 'ATC_RAT_RLL_FLTT').locator('td.new')).toHaveText('23');
  await expect(row(page, 'MOT_THST_EXPO').locator('td.new')).toHaveText('0.58');
  await expect(row(page, 'BATT_ARM_VOLT').locator('td.new')).toHaveText('14.7');
  await expect(row(page, 'ACRO_YAW_P').locator('td.new')).toHaveText('3.1');
  await expect(row(page, 'INS_GYRO_FILTER').locator('td').nth(2)).toHaveText('20'); // current value
  if (info.project.name === 'desktop') await page.screenshot({ path: 'e2e/screenshots/tuning-initial.png', fullPage: true });

  // Li-ion changes the cell voltages, 6 cells changes the battery limits
  await page.getByLabel('Battery type').selectOption('LiIon');
  await expect(page.getByLabel('Cell empty (V)')).toHaveValue('2.8');
  await page.getByLabel('Battery cells').fill('6');
  await page.getByRole('button', { name: 'Calculate' }).click();
  await expect(row(page, 'BATT_LOW_VOLT').locator('td.new')).toHaveText('18.6'); // (2.8 + 0.3) × 6

  await page.getByRole('button', { name: /^Write \d+ changes to the autopilot$/ }).click();
  await expect(page.getByText(/\d+ parameters written and confirmed/)).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.result')).toContainText('ATC_THR_MIX_MAN = 0.5');
  await expect(page.locator('.result')).toContainText('PSC_ACCZ_I = 2 × MOT_THST_HOVER');
  await expect(row(page, 'INS_GYRO_FILTER').locator('td').nth(2)).toHaveText('46'); // now on the vehicle
});

test('basic tuning sliders move linked parameters', async ({ page }) => {
  await openTuning(page, 'Basic tuning');
  await page.getByRole('slider', { name: 'Roll/pitch sensitivity' }).fill('0.2');
  await expect(page.locator('.pending-bar')).toContainText('4 changes not written yet'); // RLL_P, RLL_I, PIT_P, PIT_I
  await expect(page.locator('.rel').first()).toContainText('ATC_RAT_PIT_I = 0.2');
  await page.getByRole('slider', { name: 'Climb sensitivity' }).fill('0.6');
  await expect(page.locator('.rel').nth(1)).toContainText('PSC_ACCZ_I (×2) = 1.2');
  await page.locator('.pending-bar').getByRole('button', { name: 'Discard' }).click();
  await expect(page.locator('.pending-bar')).toHaveCount(0);
});

test('extended tuning with pitch locked to roll', async ({ page }) => {
  await openTuning(page, 'Extended tuning');
  await expect(page.locator('.group h3')).toContainText(['Rate roll', 'Rate pitch', 'Rate yaw', 'Stabilize (angle)', 'Altitude hold', 'Position (loiter)']);
  const lock = page.getByLabel('Lock pitch to roll');
  await expect(lock).toBeChecked(); // roll and pitch rates are equal
  const field = (group: string, label: string) => page.locator('.group', { hasText: group }).locator('.field', { has: page.locator('.label', { hasText: new RegExp(`^${label}$`) }) }).locator('input');
  await field('Rate roll', 'P').fill('0.15');
  await field('Rate roll', 'P').press('Enter');
  await expect(field('Rate pitch', 'P')).toHaveValue('0.15');
  await expect(page.locator('.pending-bar')).toContainText('2 changes not written yet');
  await lock.uncheck();
  await field('Rate roll', 'D').fill('0.004');
  await field('Rate roll', 'D').press('Enter');
  await expect(field('Rate pitch', 'D')).toHaveValue('0.0036');
  await expect(page.locator('.pending-bar')).toContainText('3 changes not written yet');
  await page.locator('.pending-bar').getByRole('button', { name: 'Write 3 changes' }).click();
  await expect(page.locator('.pending-bar')).toHaveCount(0);
  await otherGcsSetsParams({ ATC_RAT_RLL_P: 0.135, ATC_RAT_PIT_P: 0.135, ATC_RAT_RLL_D: 0.0036 });
});
