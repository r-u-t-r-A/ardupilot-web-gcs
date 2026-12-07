import { expect, test, type Page } from '@playwright/test';
import { connect, stubNetwork } from './helpers.ts';

const SITL_LOG = 'packages/dflog/test/fixtures/copter-sitl.bin';

async function openLogs(page: Page, connected: boolean) {
  if (connected) await connect(page);
  else {
    await stubNetwork(page);
    await page.goto('/');
  }
  await page.getByRole('link', { name: 'Logs' }).click();
}

test('lists the vehicle logs, downloads one (saved as a file) and reviews it', async ({ page }, info) => {
  test.setTimeout(45_000);
  await openLogs(page, true);
  const rows = page.locator('table.logs tbody tr');
  await expect(rows).toHaveCount(2, { timeout: 10_000 });
  await expect(rows.nth(0)).toContainText('2025-12-05');
  const download = page.waitForEvent('download');
  await rows.nth(0).getByRole('button', { name: 'Download and review' }).click();
  expect((await download).suggestedFilename()).toMatch(/^log_1_2025-12-05_\d\d-\d\d-\d\d\.bin$/);
  // the review tab opens with the log and a first graph
  await expect(page.getByRole('tab', { name: 'Review' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.summary')).toContainText('ArduCopter V4.6.0 (abcdef12)');
  await expect(page.locator('.summary')).toContainText('1:00');
  const legend = page.locator('.plots .u-legend');
  await expect(legend.first()).toContainText('ATT.DesRoll');
  await expect(legend.first()).toContainText('ATT.Roll');
  // presets: vibration is one panel of three lines; battery puts volts and amps on separate panels
  await page.getByLabel('Common graphs…').selectOption('vibration');
  await expect(page.locator('.plots .panel')).toHaveCount(1);
  await expect(legend.first()).toContainText('VIBE[0].VibeZ');
  await page.getByLabel('Common graphs…').selectOption('battery');
  await expect(page.locator('.plots .panel')).toHaveCount(2);
  if (info.project.name === 'desktop') await page.screenshot({ path: 'e2e/screenshots/logs-review.png', fullPage: true });
  await page.getByRole('tab', { name: 'Messages and events' }).click();
  await expect(page.locator('.items')).toContainText('Mode: ALT_HOLD');
  await expect(page.locator('.items')).toContainText('Armed');
  await expect(page.locator('.items')).toContainText('RTL: returning home');
  await page.getByRole('tab', { name: 'Parameters' }).click();
  await expect(page.locator('.params')).toContainText('ATC_RAT_RLL_P');
  const params = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save as .param file' }).click();
  expect((await params).suggestedFilename()).toMatch(/^log_1_.*\.param$/);
});

test('the erase dialog says what it deletes, and cancelling keeps the logs', async ({ page }) => {
  await openLogs(page, true);
  const rows = page.locator('table.logs tbody tr');
  await expect(rows).toHaveCount(2, { timeout: 10_000 });
  await page.getByRole('button', { name: 'Erase all logs' }).click();
  await expect(page.locator('dialog[open]')).toContainText('This deletes all 2 logs');
  await page.locator('dialog[open]').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Refresh list' }).click();
  await expect(rows).toHaveCount(2);
});

test('reviews a real ArduCopter log from a file: field tree, zoom, messages', async ({ page }, info) => {
  await openLogs(page, false);
  await page.getByRole('tab', { name: 'Review' }).click();
  await page.locator('input[type=file][accept*=".bin"]').setInputFiles(SITL_LOG);
  await expect(page.locator('.summary')).toContainText('ArduCopter V4.7.0-dev (0b96145f)');
  await page.getByRole('button', { name: 'Clear graphs' }).click();
  await expect(page.getByText('Pick fields on the left')).toBeVisible();
  await page.getByLabel('Search messages and fields').fill('press');
  await page.locator('.types details', { hasText: 'BARO' }).locator('.field', { hasText: 'Press' }).locator('input[type=checkbox]').first().check();
  await expect(page.locator('.plots .panel')).toHaveCount(1);
  await expect(page.locator('.plots .u-legend')).toContainText('BARO');
  await page.getByLabel('Search messages and fields').fill('');
  await page.locator('.types details', { hasText: 'GPS' }).locator('summary').click();
  await page.locator('.types details', { hasText: 'GPS' }).locator('.field', { hasText: 'NSats' }).locator('input[type=checkbox]').first().check();
  await expect(page.locator('.plots .panel')).toHaveCount(2); // different units: separate graphs
  // drag-zoom on the first graph: every graph follows, reset is offered
  const over = page.locator('.plots .panel').first().locator('.u-over');
  const box = (await over.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Reset zoom' })).toBeEnabled();
  await page.getByRole('tab', { name: 'Messages and events' }).click();
  await expect(page.locator('.items')).toContainText('ArduCopter V4.7.0-dev');
  await expect(page.locator('.items')).toContainText('EKF yaw reset');
  await expect(page.locator('.items')).toContainText('Compass: cleared');
  if (info.project.name === 'desktop') await page.screenshot({ path: 'e2e/screenshots/logs-sitl.png', fullPage: true });
});
