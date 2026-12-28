import { expect, test, type Page } from '@playwright/test';
import { connect } from './helpers.ts';

async function openActions(page: Page) {
  await page.getByRole('link', { name: 'Flight Data' }).click();
  await expect(page.locator('.actions-panel')).toBeVisible();
}
const action = (page: Page, id: string) => page.locator(`[data-action="${id}"]`);
const mode = (page: Page) => page.getByRole('combobox', { name: 'Flight mode' });

test.afterEach(async ({ page }) => {
  const disarm = page.getByRole('button', { name: 'Disarm' });
  if (await disarm.count()) await disarm.click();
  await expect(page.getByRole('button', { name: 'Arm', exact: true })).toBeVisible();
  await mode(page).selectOption({ label: 'STABILIZE' });
  await expect(page.getByText('Mode change: accepted')).toBeVisible();
});

test('the user chooses which actions are shown, and the choice is kept', async ({ page }, info) => {
  await connect(page);
  await openActions(page);
  await expect(action(page, 'rtl')).toBeVisible();
  await expect(action(page, 'abortLanding')).toHaveCount(0); // plane only
  await expect(action(page, 'terminate')).toHaveCount(0); // not shown by default
  await page.locator('.actions-panel').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `e2e/screenshots/actions-${info.project.name}.png` });

  await page.getByRole('button', { name: 'Choose actions…' }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByLabel('RTL').uncheck();
  await dialog.getByLabel('Trigger camera').check();
  await page.screenshot({ path: `e2e/screenshots/actions-choose-${info.project.name}.png` });
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(action(page, 'rtl')).toHaveCount(0);
  await action(page, 'triggerCamera').getByRole('button').click();
  await expect(page.getByText('Trigger camera: accepted')).toBeVisible();

  await page.reload();
  await connect(page);
  await openActions(page);
  await expect(action(page, 'triggerCamera')).toBeVisible();
  await expect(action(page, 'rtl')).toHaveCount(0);

  await page.getByRole('button', { name: 'Choose actions…' }).click();
  await dialog.getByRole('button', { name: 'Reset to defaults' }).click();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(action(page, 'rtl')).toBeVisible();
  await expect(action(page, 'triggerCamera')).toHaveCount(0);
});

test('actions reach the vehicle, with confirmation where needed', async ({ page }) => {
  await connect(page);
  await openActions(page);
  await action(page, 'rtl').getByRole('button').click();
  await expect(page.getByText('RTL: accepted')).toBeVisible();
  await expect(mode(page)).toHaveValue('6');

  const speed = action(page, 'changeSpeed');
  await speed.getByRole('spinbutton').fill('');
  await expect(speed.getByRole('button')).toBeDisabled();
  await speed.getByRole('spinbutton').fill('7.5');
  await speed.getByRole('button').click();
  await expect(page.getByText('Change speed: accepted')).toBeVisible();

  // Changing altitude needs an armed vehicle, and says that it switches to Guided
  const alt = action(page, 'changeAlt');
  await expect(alt.getByRole('button')).toBeDisabled();
  await page.getByRole('button', { name: 'Arm', exact: true }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('button', { name: 'Arm', exact: true }).click();
  await expect(action(page, 'reboot').getByRole('button')).toBeDisabled();
  await alt.getByRole('button').click();
  await expect(dialog).toContainText('Switches to Guided');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(mode(page)).toHaveValue('6');
  await alt.getByRole('button').click();
  await dialog.getByRole('button', { name: 'Change altitude' }).click();
  await expect(page.getByText('Change altitude: accepted')).toBeVisible();
  await expect(mode(page)).toHaveValue('4');
});
