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
  await expect(page.locator('section.card', { hasText: 'Sensors' })).not.toContainText('Waiting for the sensor status', { timeout: 15_000 });
  log(`sensors: ${(await page.locator('section.card', { hasText: 'Sensors' }).innerText()).replace(/\n+/g, ' | ')}`);
  for (const li of await page.locator('section.card', { hasText: 'Sensors' }).locator('li').allInnerTexts()) expect(li.trim().length).toBeGreaterThan(3);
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

test('real autopilot: flight data screen (read-only: never arms or changes mode)', async ({ page }) => {
  const t0 = Date.now();
  const log = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Connection' }).selectOption('ws');
  await page.getByLabel('URL').fill('ws://127.0.0.1:8798');
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.getByRole('link', { name: 'Flight Data' }).click();
  await expect(page.locator('canvas.hud')).toHaveAttribute('aria-label', /Attitude: roll/, { timeout: 20_000 });
  await page.waitForTimeout(4000); // streams, EKF/vibration, home request
  log(`HUD: ${await page.locator('canvas.hud').getAttribute('aria-label')}`);
  log(`quick values: ${(await page.locator('.quick').innerText()).replace(/\n(?=[A-Z])/g, ' | ').replace(/\n/g, ' ')}`);
  log(`mode selector shows: ${await page.getByRole('combobox', { name: 'Flight mode' }).locator('option:checked').innerText()}`);
  log(`pre-arm: ${await page.locator('.prearm-head strong').innerText()}`);

  // RUN_PREARM_CHECKS only makes the autopilot report; it changes nothing
  await page.getByRole('button', { name: 'Check now' }).click();
  await page.waitForTimeout(3000);
  log(`check now: ${await page.locator('.result').innerText().catch(() => '(no result)')}`);
  const failures = await page.locator('.prearm li').allInnerTexts();
  log(`pre-arm failures (${failures.length}):\n  ${failures.join('\n  ')}`);

  await page.getByRole('tab', { name: 'RC input' }).click();
  log(`RC input:\n  ${(await page.locator('.bars').innerText()).replace(/\n/g, ' ').replace(/(RC\d+)/g, '\n  $1').trim()}`);
  await page.getByRole('tab', { name: 'Servo output' }).click();
  log(`servo output:\n  ${(await page.locator('.bars').innerText()).replace(/\n/g, ' ').replace(/(S\d+)/g, '\n  $1').trim()}`);
  const fix = await page.locator('.quick .item', { hasText: 'Satellites' }).getAttribute('title');
  log(`GPS ${fix}; map markers: vehicle ${await page.locator('.vehicle-marker').count()}, home ${await page.locator('.home-marker').count()}`);
  await page.getByRole('tab', { name: 'Messages' }).click();
  await page.screenshot({ path: 'e2e/screenshots/hw-flight.png' });
  // Read-only guarantee
  await expect(page.getByRole('button', { name: 'Arm', exact: true })).toBeVisible();
});

test('real autopilot: setup pages (read-only: no calibration, no writes, no motors)', async ({ page }) => {
  const log = (s: string) => console.log(s);
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Connection' }).selectOption('ws');
  await page.getByLabel('URL').fill('ws://127.0.0.1:8798');
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.getByRole('link', { name: 'Setup' }).click();
  await expect(page.locator('.steps')).toBeVisible({ timeout: 150_000 }); // waits for the parameter load
  await expect(page.getByText(/docs: /).or(page.locator('.steps'))).toBeVisible();
  await page.waitForTimeout(2000); // docs
  for (const a of await page.locator('.steps a').all()) {
    log(`step ${(await a.innerText()).replace(/\n/g, ' ').trim().padEnd(18)} ${(await a.getAttribute('class'))?.replace(/step|router-link\S*/g, '').trim() || '-'}`);
  }
  const pf = await page.locator('.prearm').innerText().catch(() => '');
  if (pf) log(`pre-arm banner: ${pf.replace(/\n/g, ' ')}`);

  const visit = async (name: string) => {
    await page.locator('.steps').getByRole('link', { name, exact: true }).click();
    await page.waitForTimeout(800);
  };
  await visit('Frame');
  for (const r of await page.locator('.prow').all()) {
    log(`frame: ${(await r.locator('code').innerText())} = ${await r.locator('select option:checked, input').first().evaluate((e) => (e as HTMLSelectElement).selectedOptions?.[0]?.text ?? (e as HTMLInputElement).value)}`);
  }
  await visit('Compass');
  for (const r of await page.locator('.card').first().locator('.row:not(.head)').all()) {
    log(`compass: ${(await r.innerText()).replace(/\s*\n\s*/g, ' | ')}`);
  }
  await visit('Serial ports');
  for (const r of await page.locator('.row:not(.head)').all()) {
    const port = await r.locator('span').first().innerText();
    const proto = await r.locator('select').first().evaluate((e) => (e as HTMLSelectElement).selectedOptions[0]?.text).catch(() => '?');
    log(`serial: ${port.padEnd(22)} ${proto}`);
  }
  await visit('Flight modes');
  log(`modes: ${(await page.locator('.modes-top').innerText()).replace(/\n/g, ' ')}`);
  await visit('Radio');
  log(`radio: ${(await page.locator('.card').first().innerText()).split('\n').slice(0, 3).join(' | ')}`);
  await visit('Battery monitor');
  log(`battery: ${(await page.locator('.prow').first().innerText()).split('\n').slice(0, 2).join(' ')} = ${await page.locator('.prow').first().locator('select option:checked').innerText()}`);
  await visit('Motor test');
  const motorButtons = page.getByRole('button', { name: /^Test [A-Z]: / });
  log(`motor test buttons: ${(await motorButtons.evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')))).join(', ')}`);
  log(`motor diagram: ${(await page.locator('.motor-diagram svg').count()) ? await page.locator('.motor-diagram svg').getAttribute('aria-label') : 'none'}`);
  await visit('Accelerometer');
  log(`accel: ${(await page.locator('dl').innerText()).replace(/\n/g, ' ')}`);
  await page.screenshot({ path: 'e2e/screenshots/hw-setup.png' });
  // Read-only guarantee: nothing staged or written
  await expect(page.locator('.pending-bar')).toHaveCount(0);
});

test('real autopilot: board name, firmware detection, DroneCAN, tuning calculator (read-only)', async ({ page }) => {
  const log = (s: string) => console.log(s);
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Connection' }).selectOption('ws');
  await page.getByLabel('URL').fill('ws://127.0.0.1:8798');
  await page.getByRole('button', { name: 'Connect' }).click();
  const vehicleCard = page.locator('section.card', { hasText: 'Vehicle' }).first();
  await expect(vehicleCard).toContainText(/Board\s*\S+ \(id \d+\)/, { timeout: 20_000 });
  log(`overview: ${(await vehicleCard.innerText()).replace(/\n+/g, ' | ')}`);

  await page.getByRole('link', { name: 'Firmware' }).click();
  await expect(page.locator('.detected')).toContainText('Connected board', { timeout: 15_000 });
  await expect(page.locator('.download a')).toBeVisible({ timeout: 15_000 });
  log(`firmware: ${await page.locator('.detected').innerText()}`);
  log(`firmware: board field = ${await page.getByLabel('Board').inputValue()}, download = ${await page.locator('.download a').getAttribute('href')}`);

  await page.getByRole('link', { name: 'DroneCAN' }).click();
  await page.getByRole('button', { name: 'Connect to CAN bus' }).click();
  await page.waitForTimeout(6000);
  log(`dronecan: ${(await page.locator('.controls').innerText()).replace(/\n+/g, ' ')}`);
  const err = await page.locator('.dronecan .err').allInnerTexts();
  if (err.length) log(`dronecan error: ${err.join(' ')}`);
  if (await page.locator('.setup-problem').count()) log(`dronecan setup: ${(await page.locator('.setup-problem').innerText()).split('\n')[0]}`);
  for (const r of await page.locator('.nodes tbody tr').all()) log(`dronecan node: ${(await r.innerText()).replace(/\s*\n\s*|\t/g, ' | ')}`);
  if (await page.getByRole('button', { name: 'Disconnect' }).count()) await page.locator('.controls').getByRole('button', { name: 'Disconnect' }).click();

  // Wait for the parameters (over the slow link) before using the calculator
  await page.getByRole('link', { name: 'Tuning' }).click();
  await expect(page.getByRole('button', { name: 'Calculate' })).toBeVisible({ timeout: 150_000 });
  await page.getByRole('button', { name: 'Calculate' }).click();
  // Names differ between firmware versions (4.7: ATC_ACC_*_MAX): log whatever the calculator chose
  for (const r of await page.locator('table tbody tr').all()) {
    const cells = await r.locator('td').allInnerTexts();
    log(`tuning 9"/4S: ${cells[1].padEnd(18)} vehicle ${cells[2].padEnd(22)} -> ${cells[3]}`);
  }
  await page.screenshot({ path: 'e2e/screenshots/hw-tuning.png', fullPage: true });
  // Read-only: nothing written
  await expect(page.locator('.result')).toHaveCount(0);
});

test('real autopilot: read the mission (read-only: never writes)', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Connection' }).selectOption('ws');
  await page.getByLabel('URL').fill('ws://127.0.0.1:8798');
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.locator('section.card', { hasText: 'Vehicle' }).first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('link', { name: 'Plan' }).click();
  page.on('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Read from vehicle' }).click();
  await expect(page.getByText(/Read \d+ items from the vehicle/)).toBeVisible({ timeout: 60_000 });
  console.log(`plan: ${await page.locator('.status').innerText()} · ${await page.locator('.stats').innerText()}`);
  for (const r of await page.locator('.mission tbody tr:not(:has(td.empty))').all()) {
    const cmd = await r.locator('select.cmd option:checked').innerText();
    const vals = await r.locator('input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    console.log(`plan item: ${cmd.padEnd(18)} p=${vals.slice(0, 4).join(',')} lat=${vals[4]} lon=${vals[5]} alt=${vals[6]}`);
  }
  await expect(page.getByRole('button', { name: 'Write to vehicle' })).toBeVisible(); // never pressed
  await page.screenshot({ path: 'e2e/screenshots/hw-plan.png' });
});

test('real autopilot: sensor setup pages (read-only)', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Connection' }).selectOption('ws');
  await page.getByLabel('URL').fill('ws://127.0.0.1:8798');
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.getByRole('link', { name: 'Setup' }).click();
  await expect(page.locator('.steps')).toBeVisible({ timeout: 150_000 });
  await page.waitForTimeout(1500);
  for (const step of ['Rangefinder', 'Airspeed', 'Optical flow']) {
    const link = page.locator('.steps').getByRole('link', { name: step, exact: true });
    console.log(`${step}: step status "${(await link.getAttribute('class'))?.replace(/step|router-link\S*/g, '').trim() || '-'}"`);
    await link.click();
    await page.waitForTimeout(800);
    if (await page.locator('.tabs button').count()) console.log(`  instances: ${(await page.locator('.tabs button').allInnerTexts()).join(', ')}`);
    console.log(`  live: ${(await page.locator('.live').first().innerText()).replace(/\n+/g, ' | ')}`);
    const rows = await page.locator('.prow').evaluateAll((els) => els.map((e) => `${e.querySelector('code')?.textContent}=${(e.querySelector('select') as HTMLSelectElement | null)?.selectedOptions[0]?.text ?? (e.querySelector('input') as HTMLInputElement | null)?.value}`));
    console.log(`  params: ${rows.join(' ')}`);
  }
  await expect(page.locator('.pending-bar')).toHaveCount(0); // read-only
});

test('real autopilot: DFU mode recognises its _with_bl.hex (read-only, nothing is flashed)', async ({ page }) => {
  const hexPath = process.env.HW_DFU_HEX;
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Connection' }).selectOption('ws');
  await page.getByLabel('URL').fill('ws://127.0.0.1:8798');
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.locator('footer.status-bar')).toContainText('Connected', { timeout: 60_000 });
  await page.getByRole('link', { name: 'Firmware' }).click();
  await expect(page.getByText(/Connected board: id \d+/)).toBeVisible({ timeout: 60_000 });
  await page.getByRole('tab', { name: 'First install / recovery (STM32 DFU)' }).click();
  const href = await page.locator('.download a').getAttribute('href');
  console.log(`DFU download: ${href}`);
  if (hexPath) {
    await page.locator('input[type=file]').setInputFiles(hexPath);
    console.log(`summary: ${(await page.locator('.summary').innerText()).replace(/\n+/g, ' | ')}`);
    await expect(page.getByText('✓ matches the detected board')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Install (DFU)' })).toBeEnabled();
  }
  // never clicked: flashing the real board needs the user's explicit go-ahead
});

test('real autopilot: lists its logs; downloads and reviews the smallest if small (read-only)', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Connection' }).selectOption('ws');
  await page.getByLabel('URL').fill('ws://127.0.0.1:8798');
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.locator('footer.status-bar')).toContainText('Connected', { timeout: 60_000 });
  await page.getByRole('link', { name: 'Logs' }).click();
  await page.getByRole('button', { name: 'Refresh list' }).click();
  await expect(page.locator('table.logs, p.muted:has-text("There are no logs")').first()).toBeVisible({ timeout: 30_000 });
  const rows = page.locator('table.logs tbody tr');
  const n = await rows.count();
  console.log(`${n} log(s): ${(await rows.allInnerTexts()).map((r) => r.replace(/\s+/g, ' ').trim()).join(' / ')}`);
  if (!n) return;
  // over a ~2 KB/s radio link only fetch a small one
  const sizes = await rows.evaluateAll((trs) => trs.map((tr) => tr.children[2].textContent ?? ''));
  const kb = sizes.map((s) => (s.includes('MB') ? parseFloat(s) * 1024 : parseFloat(s)));
  const i = kb.indexOf(Math.min(...kb));
  if (kb[i] > 150) return console.log('smallest log is over 150 KB: not downloading over the radio link');
  await rows.nth(i).getByRole('button', { name: 'Download and review' }).click();
  await expect(page.locator('.summary')).toContainText('ArduCopter', { timeout: 200_000 });
  console.log(`review: ${(await page.locator('.summary').innerText()).replace(/\n+/g, ' | ')}`);
});
