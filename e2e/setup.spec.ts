import { expect, test, type Page } from '@playwright/test';
import { connect, otherGcsSetsParams } from './helpers.ts';

async function openSetup(page: Page, step: string) {
  await connect(page);
  await page.getByRole('link', { name: 'Setup' }).click();
  await expect(page.locator('.steps')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('docs:').or(page.locator('.steps'))).toBeVisible();
  await page.locator('.steps').getByRole('link', { name: step, exact: true }).click();
}
const pendingBar = (page: Page) => page.locator('.pending-bar');

// Tests share one mock vehicle: put back what these tests change.
test.afterEach(() => otherGcsSetsParams({ FRAME_CLASS: 1, INS_ACCOFFS_X: 0.0123, INS_ACCOFFS_Y: -0.081, INS_ACCOFFS_Z: 0.204, AHRS_TRIM_X: 0, AHRS_TRIM_Y: 0 }));

test('step list shows what needs doing; frame and orientation', async ({ page }, info) => {
  await openSetup(page, 'Frame');
  const steps = page.locator('.steps');
  await expect(steps.getByRole('link', { name: 'Frame' })).toHaveClass(/ok/);
  await expect(steps.getByRole('link', { name: 'Accelerometer' })).toHaveClass(/ok/);
  await expect(steps.getByRole('link', { name: 'Compass' })).toHaveClass(/ok/);

  // Frame class dropdown from the docs; a change is staged, then written with read-back
  const frameClass = page.locator('.prow', { hasText: 'FRAME_CLASS' }).locator('select');
  await expect(frameClass.locator('option', { hasText: '1: Quad' })).toHaveCount(1);
  // Motor diagram for quad X (FRAME_TYPE 1), numbered and lettered like the wiki
  const diagram = page.locator('.motor-diagram');
  await expect(diagram.locator('.motor')).toHaveCount(4);
  await expect(diagram.locator('[data-letter="A"]')).toHaveAttribute('data-motor', '1');
  await expect(diagram.locator('[data-letter="B"]')).toHaveAttribute('data-motor', '4');
  await expect(page.getByText('Preview of the change waiting in the pending bar.')).toHaveCount(0);
  await frameClass.selectOption('2'); // Hexa
  await expect(pendingBar(page)).toContainText('1 change not written yet');
  // The staged class is previewed before it is written
  await expect(diagram.locator('.motor')).toHaveCount(6);
  await expect(diagram.locator('[data-letter="A"]')).toHaveAttribute('data-motor', '5'); // hexa X: front right is motor 5
  await expect(page.getByText('Preview of the change waiting in the pending bar.')).toBeVisible();
  await page.screenshot({ path: `e2e/screenshots/setup-frame-${info.project.name}.png` });
  await pendingBar(page).getByRole('button', { name: 'Write 1 change' }).click();
  await expect(pendingBar(page)).toHaveCount(0);
  await expect(page.getByText('Some written parameters only take effect after a reboot.')).toBeVisible();
  await expect(page.getByText('Preview of the change waiting in the pending bar.')).toHaveCount(0);
  await expect(diagram.locator('.motor')).toHaveCount(6);
  await frameClass.selectOption('1');
  await pendingBar(page).getByRole('button', { name: 'Write 1 change' }).click();
  await expect(pendingBar(page)).toHaveCount(0);
  await expect(page.locator('.prow', { hasText: 'AHRS_ORIENTATION' }).locator('select')).toHaveValue('0');
});

test('accelerometer: six positions, then level', async ({ page }, info) => {
  await openSetup(page, 'Accelerometer');
  await page.getByRole('button', { name: 'Calibrate accelerometer' }).click();
  for (const pose of ['Level', 'On its LEFT side', 'On its RIGHT side', 'Nose DOWN', 'Nose UP', 'On its BACK (upside down)']) {
    await expect(page.locator('.pose')).toHaveText(pose);
    if (pose === 'Nose DOWN') await page.screenshot({ path: `e2e/screenshots/setup-accel-${info.project.name}.png` });
    await page.getByRole('button', { name: 'Done: vehicle is in position' }).click();
  }
  await expect(page.getByText('Calibration successful. Offsets saved.')).toBeVisible();
  await expect(page.locator('dt', { hasText: 'INS_ACCOFFS_X' }).locator('+ dd')).toHaveText('0.0731'); // read back
  await page.getByRole('button', { name: 'Calibrate level' }).click();
  await expect(page.getByText('Level calibrated.')).toBeVisible();
  await expect(page.locator('dt', { hasText: 'AHRS_TRIM_X' }).locator('+ dd')).toHaveText('0.0042');
});

test('compass: devices, calibration progress and reboot prompt', async ({ page }, info) => {
  await openSetup(page, 'Compass');
  const rows = page.locator('.card').first().locator('.row:not(.head)');
  await expect(rows).toHaveCount(2); // COMPASS_DEV_ID3 = 0
  await expect(rows.first().locator('.dev')).not.toBeEmpty();
  await page.getByRole('button', { name: 'Start calibration' }).click();
  await expect(page.locator('.progress .pct').first()).not.toHaveText('');
  await page.screenshot({ path: `e2e/screenshots/setup-compass-${info.project.name}.png` });
  await expect(page.getByText('Calibration successful. Reboot to apply the new offsets.')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.report').first()).toContainText('success · fitness 6.5');
  await expect(page.getByText('Some written parameters only take effect after a reboot.')).toBeVisible();
  await expect(rows.first().locator('.ofs')).toHaveText('42.5, -118.25, 23.75');
});

test('radio: record ranges, skip unconnected channels, stage min/trim/max', async ({ page }) => {
  await openSetup(page, 'Radio');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByText('Move every stick and switch to its limits')).toBeVisible();
  await page.waitForTimeout(2500); // the mock's sticks sweep
  await page.getByRole('button', { name: 'Finish' }).click();
  await page.locator('dialog[open]').getByRole('button', { name: 'OK' }).click();
  // RC1-4 move, RC5-8 are constant (switches never flipped): only 4 channels staged
  await expect(page.getByText('4 channels calibrated')).toBeVisible();
  await expect(pendingBar(page)).toContainText('12 changes not written yet');
  await pendingBar(page).getByRole('button', { name: 'Discard' }).click();
  await expect(pendingBar(page)).toHaveCount(0);
});

test('flight modes follow the mode switch', async ({ page }) => {
  await openSetup(page, 'Flight modes');
  await expect(page.locator('.slot.active .num')).toHaveText('Mode 1'); // ch5 = 1165 µs
  await expect(page.locator('.slot').first().locator('select option:checked')).toHaveText('0: Stabilize');
  await expect(page.locator('.modes-top')).toContainText('STABILIZE');
});

test('motor test needs the propellers-off confirmation and spins one motor', async ({ page }, info) => {
  await openSetup(page, 'Motor test');
  // Quad X: test order A-D is clockwise from front right = motors 1, 4, 2, 3 (wiki diagram)
  const buttons = page.getByRole('button', { name: /^Test [A-Z]: motor \d+$/ });
  await expect(buttons).toHaveCount(4);
  expect(await buttons.evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')))).toEqual([
    'Test A: motor 1', 'Test B: motor 4', 'Test C: motor 2', 'Test D: motor 3',
  ]);
  const motorC = page.getByRole('button', { name: 'Test C: motor 2' });
  await expect(motorC).toContainText('OUT 2'); // SERVO2_FUNCTION = Motor 2
  await expect(motorC).toBeDisabled();
  await page.getByLabel('I have removed the propellers').check();
  await motorC.click();
  await expect(page.getByText('Motor 2 (C): accepted')).toBeVisible();
  // ArduPilot spins motor 2 for step C, on output 2; the diagram shows which motor turns
  await expect(page.locator('.out').nth(2).locator('.us')).toHaveText('1050'); // 5 %
  await expect(page.locator('.out').nth(0).locator('.us')).toHaveText('1000');
  const diagram = page.locator('.motor-diagram');
  await expect(diagram.locator('[data-motor="2"]')).toHaveClass(/active/);
  await expect(diagram.locator('.motor.active')).toHaveCount(1);
  await page.screenshot({ path: `e2e/screenshots/setup-motors-${info.project.name}.png` });
  // Clicking a motor in the diagram tests it
  await diagram.locator('[data-letter="D"] .disc').click();
  await expect(page.getByText('Motor 3 (D): accepted')).toBeVisible();
  await page.getByRole('button', { name: 'Stop' }).click();
});

test('ESC calibration not offered for DShot; battery, serial and failsafe forms', async ({ page }) => {
  await openSetup(page, 'ESC calibration');
  await expect(page.getByText('DShot ESCs are digital and need no calibration.')).toBeVisible(); // MOT_PWM_TYPE = 6

  await page.locator('.steps').getByRole('link', { name: 'Battery monitor', exact: true }).click();
  await expect(page.getByText('Autopilot reads:')).toBeVisible();
  await page.getByLabel('Measured voltage (V)').fill('12.0');
  await page.getByRole('button', { name: /Stage BATT_VOLT_MULT = / }).click();
  await expect(pendingBar(page)).toContainText('1 change not written yet');
  await pendingBar(page).getByRole('button', { name: 'Discard' }).click();

  await page.locator('.steps').getByRole('link', { name: 'Serial ports', exact: true }).click();
  const serial1 = page.locator('.row', { has: page.locator('strong', { hasText: /^SERIAL1$/ }) });
  await expect(serial1).toContainText('Telem1');
  await expect(serial1.locator('select').first().locator('option:checked')).toHaveText('2: MAVLink2');

  await page.locator('.steps').getByRole('link', { name: 'Failsafes', exact: true }).click();
  await expect(page.locator('.prow', { hasText: 'FS_THR_ENABLE' })).toBeVisible();
  await expect(page.locator('.prow', { hasText: 'THR_FAILSAFE' })).toHaveCount(0); // Plane-only: not on a copter
});

test('accelerometer step turns red when uncalibrated', async ({ page }) => {
  await openSetup(page, 'Accelerometer');
  await otherGcsSetsParams({ INS_ACCOFFS_X: 0, INS_ACCOFFS_Y: 0, INS_ACCOFFS_Z: 0 });
  try {
    await expect(page.locator('.steps').getByRole('link', { name: 'Accelerometer' })).toHaveClass(/todo/);
  } finally {
    await otherGcsSetsParams({ INS_ACCOFFS_X: 0.0123, INS_ACCOFFS_Y: -0.081, INS_ACCOFFS_Z: 0.204 });
  }
  await expect(page.locator('.steps').getByRole('link', { name: 'Accelerometer' })).toHaveClass(/ok/);
});
