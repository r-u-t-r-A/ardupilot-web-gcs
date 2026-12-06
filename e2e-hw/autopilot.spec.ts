import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const row = (page: Page, name: string) => page.locator('.scroller .row', { has: page.locator('.name', { hasText: new RegExp(`^${name}$`) }) });
const search = (page: Page, q: string) => page.getByPlaceholder('Search parameters').fill(q);

test('real autopilot: connect, parameters, write+restore, save', async ({ page }, info) => {
  const t0 = Date.now();
  const log = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);

  await page.goto('/');
  await page.getByRole('combobox', { name: 'Connection' }).selectOption('ws');
  await page.getByLabel('URL').fill('ws://127.0.0.1:8798');
  await page.getByRole('button', { name: 'Connect' }).click();

  const vehicleCard = page.locator('section.card', { hasText: 'Vehicle' }).first();
  await expect(vehicleCard).toBeVisible({ timeout: 20_000 });
  log('heartbeat received');
  await page.waitForTimeout(3000); // let AUTOPILOT_VERSION, streams and the rate counter settle
  log(`vehicle:\n${(await vehicleCard.innerText()).replace(/\n(?!\n)/g, ' ').trim()}`);
  log(`state: ${(await page.locator('section.card', { hasText: 'State' }).innerText()).replace(/\n/g, ' ')}`);
  log(`status bar: ${(await page.locator('footer.status-bar').innerText()).replace(/\n/g, ' | ')}`);
  log(`messages:\n${await page.locator('.messages .list').innerText()}`);
  await page.screenshot({ path: 'e2e/screenshots/hw-overview.png', fullPage: true });

  await page.getByRole('link', { name: 'Parameters' }).click();
  const status = page.locator('.status');
  await expect(status).toContainText(/parameters via/, { timeout: 150_000 });
  await expect(status).toContainText(/docs: |no docs/, { timeout: 30_000 });
  log(`parameters: ${await status.innerText()}`);
  const count = Number((await status.innerText()).match(/(\d+) parameters via/)![1]);

  // Write path: DISARM_DELAY (auto-disarm delay, only used while armed) + 1, confirm via a
  // full refresh, then restore.
  await search(page, 'DISARM_DELAY');
  const input = row(page, 'DISARM_DELAY').locator('input');
  const original = await input.inputValue();
  const changed = String(Number(original) + 1);
  log(`DISARM_DELAY = ${original}; writing ${changed}`);
  await input.fill(changed);
  await input.press('Enter');
  await page.getByRole('button', { name: 'Write 1 change' }).click();
  await expect(page.getByRole('button', { name: 'No changes to write' })).toBeVisible({ timeout: 15_000 });
  await expect(row(page, 'DISARM_DELAY')).not.toHaveClass(/error/);

  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(status).toContainText(/parameters via/, { timeout: 150_000 });
  await search(page, '');
  await search(page, 'DISARM_DELAY');
  await expect(input).toHaveValue(changed);
  log(`after refresh: DISARM_DELAY = ${await input.inputValue()} (confirmed on the vehicle)`);

  await input.fill(original);
  await input.press('Enter');
  await page.getByRole('button', { name: 'Write 1 change' }).click();
  await expect(page.getByRole('button', { name: 'No changes to write' })).toBeVisible({ timeout: 15_000 });
  await expect(input).toHaveValue(original);
  log(`restored DISARM_DELAY = ${original}`);
  await search(page, '');

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save file' }).click()]);
  const saved = readFileSync((await download.path())!, 'utf8');
  const lines = saved.split('\n').filter((l) => l && !l.startsWith('#'));
  expect(lines.length).toBe(count);
  log(`saved .param file: ${lines.length} parameters`);
  await download.saveAs(`e2e/screenshots/hw-${info.project.name || 'vehicle'}.param`);
  await page.screenshot({ path: 'e2e/screenshots/hw-params.png' });
  log(`status bar: ${(await page.locator('footer.status-bar').innerText()).replace(/\n/g, ' | ')}`);
});
