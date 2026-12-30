import { expect, test } from '@playwright/test';
import { connect, stubNetwork } from './helpers.ts';

test.use({ locale: 'pl-PL' });

const VIEWS = ['', 'setup', 'tuning', 'parameters', 'flight', 'alerts', 'voice', 'joystick', 'plan', 'logs', 'firmware', 'dronecan'];

test('follows the browser language; the choice is kept, and nothing is reset by switching', async ({ page }) => {
  await stubNetwork(page);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'pl');
  await expect(page.getByRole('button', { name: 'Połącz', exact: true })).toBeVisible();
  await page.getByLabel('Język').selectOption('en');
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
  await page.reload();
  await connect(page); // in English, although the browser is Polish
  await page.getByLabel('Language').selectOption('pl');
  await expect(page.locator('footer.status-bar')).toContainText('Połączono'); // still connected
});

test('every view renders in Polish without missing texts or sideways scrolling', async ({ page }, info) => {
  const problems: string[] = [];
  page.on('console', (m) => /intlify|Not found '/i.test(m.text()) && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(e.message));
  await page.addInitScript(() => sessionStorage.getItem('en') || (localStorage.setItem('gcs.language', 'en'), sessionStorage.setItem('en', '1')));
  await connect(page);
  await page.getByLabel('Language').selectOption('pl');
  for (const v of VIEWS) {
    const link = page.locator(`nav a[href="#/${v}"]`);
    await link.click();
    await expect(link).toHaveClass(/router-link-exact-active/); // set once the lazy view has loaded
    await page.waitForTimeout(400); // telemetry, maps
    const extra = await page.locator('main').evaluate((m) => m.scrollWidth - m.clientWidth);
    if (extra > 1) problems.push(`${v || 'overview'}: ${extra}px too wide`);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${info.project.name}-${v || 'overview'}.png` });
  }
  expect(problems).toEqual([]);
});

test('speaks Polish only with a Polish voice', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { spoken: [string, string][]; langs: string[] };
    w.spoken = [];
    w.langs = ['en-US'];
    const listeners: (() => void)[] = [];
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        getVoices: () => w.langs.map((lang) => ({ lang, name: lang, voiceURI: lang })),
        addEventListener: (_: string, f: () => void) => listeners.push(f),
        cancel: () => undefined,
        speak: (u: SpeechSynthesisUtterance) => w.spoken.push([u.lang, u.text]),
      },
    });
    (window as unknown as { voicesChanged: () => void }).voicesChanged = () => listeners.forEach((f) => f());
  });
  await stubNetwork(page);
  await page.goto('/#/voice');
  const last = () => page.evaluate(() => (window as unknown as { spoken: [string, string][] }).spoken.at(-1));
  const button = page.getByRole('main').getByRole('button').first();
  await expect(page.getByText('nie ma polskiego głosu')).toBeVisible();
  await button.click();
  expect((await last())?.[0]).toBe('en-US');
  const english = (await last())?.[1];
  await page.evaluate(() => {
    const w = window as unknown as { langs: string[]; voicesChanged: () => void };
    w.langs = ['en-US', 'pl-PL'];
    w.voicesChanged();
  });
  await expect(page.getByText('nie ma polskiego głosu')).toHaveCount(0);
  await button.click();
  expect((await last())?.[0]).toBe('pl-PL');
  expect((await last())?.[1]).not.toBe(english);
});
