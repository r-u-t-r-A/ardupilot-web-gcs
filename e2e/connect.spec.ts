import { expect, test } from '@playwright/test';

test('connects over WebSocket and shows live vehicle state', async ({ page }, info) => {
  await page.goto('/');
  await expect(page.getByText('Connect a flight controller')).toBeVisible();

  await page.getByRole('combobox', { name: 'Connection' }).selectOption('ws');
  await page.getByLabel('URL').fill('ws://127.0.0.1:8799');
  await page.getByRole('button', { name: 'Connect' }).click();

  await expect(page.getByText('STABILIZE')).toBeVisible();
  await expect(page.getByText('4.6.0 (abcdef12)').first()).toBeVisible();
  await expect(page.getByText('QUADROTOR')).toBeVisible();
  await expect(page.locator('section.card', { hasText: 'Vehicle' }).first()).toContainText('Here4FC (id 1043)');
  await expect(page.getByText('ArduCopter V4.6.0 (mock)').first()).toBeVisible(); // sent again on DO_SEND_BANNER
  await expect(page.getByText('14', { exact: true })).toBeVisible(); // satellites, from streamed GPS_RAW_INT
  await expect(page.getByText(/[1-9]\d* msg\/s/)).toBeVisible();
  await expect(page.getByText('All enabled sensors healthy')).toBeVisible(); // after the first SYS_STATUS

  // Telemetry keeps flowing: roll changes over time
  const roll = page.locator('dt:text("Roll") + dd');
  const first = await roll.textContent();
  await expect.poll(() => roll.textContent(), { timeout: 3000 }).not.toBe(first);

  await page.screenshot({ path: `e2e/screenshots/overview-${info.project.name}.png`, fullPage: true });

  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByText('Connect a flight controller')).toBeVisible();
});
