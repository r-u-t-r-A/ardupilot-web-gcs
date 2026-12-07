import { expect, test, type Page } from '@playwright/test';
import { SimDfuDevice } from '../tools/mock-vehicle/src/dfu.ts';
import { connect, stubNetwork } from './helpers.ts';

// ---------- STM32 DFU ----------

/** Intel HEX the way ArduPilot's build emits it (16-byte records, an 04 record per 64 KB). */
function toHex(address: number, data: Uint8Array): string {
  const lines: string[] = [];
  const rec = (type: number, a16: number, bytes: number[]) => {
    const all = [bytes.length, a16 >> 8, a16 & 0xff, type, ...bytes];
    lines.push(':' + [...all, (0x100 - (all.reduce((x, y) => x + y, 0) & 0xff)) & 0xff].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(''));
  };
  let upper = -1;
  for (let o = 0; o < data.length; o += 16) {
    const a = address + o;
    if (a >>> 16 !== upper) rec(0x04, 0, [(upper = a >>> 16) >> 8, upper & 0xff]);
    rec(0x00, a & 0xffff, [...data.subarray(o, o + 16)]);
  }
  rec(0x01, 0, []);
  return lines.join('\n') + '\n';
}
/** "_with_bl.hex": a 32 KB "bootloader", 0xFF padding, then an app carrying ArduPilot's app_descriptor. */
function withBl(boardId: number, appSize = 200_000) {
  const img = new Uint8Array(0x20000 + appSize).fill(0xff);
  for (let i = 0; i < 0x8000; i++) img[i] = (i * 7) & 0xff;
  for (let i = 0x20000; i < img.length; i++) img[i] = (i * 13) & 0xff;
  const at = 0x20000 + 0x370;
  img.set([0x40, 0xa2, 0xe4, 0xf1, 0x64, 0x68, 0x91, 0x06], at);
  const dv = new DataView(img.buffer);
  dv.setUint32(at + 16, appSize, true);
  dv.setUint16(at + 26, boardId, true);
  return img;
}
const hexFile = (name: string, address: number, data: Uint8Array) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(toHex(address, data)) });

/**
 * Playwright can't drive WebUSB, so the page gets a stand-in navigator.usb whose control
 * transfers go to a simulated STM32 ROM bootloader in this process. Everything above the
 * transfers (WebUsbDfu, DfuseDevice, the UI) is the real code.
 */
async function fakeDfuDevice(page: Page, sim: SimDfuDevice) {
  const config = [9, 2, 27, 0, 1, 1, 0, 0xc0, 50, 9, 4, 0, 0, 0, 0xfe, 1, 2, 4, 9, 0x21, 0x0b, 0xff, 0, 0x00, 0x08, 0x1a, 0x01];
  const name = [...sim.layout].flatMap((c) => [c.charCodeAt(0), 0]);
  await page.exposeFunction('__dfuIn', async (setup: { requestType: string; request: number; value: number }, length: number) => {
    if (setup.requestType === 'standard') {
      if (setup.value >> 8 === 2) return { status: 'ok', data: config };
      if (setup.value === 0x0304) return { status: 'ok', data: [name.length + 2, 3, ...name] };
      return { status: 'stall' };
    }
    try {
      return { status: 'ok', data: [...(await sim.in(setup.request, setup.value, length))] };
    } catch {
      return { status: 'stall' };
    }
  });
  await page.exposeFunction('__dfuOut', async (setup: { request: number; value: number }, data: number[]) => {
    await sim.out(setup.request, setup.value, Uint8Array.from(data));
    return 'ok';
  });
  await page.addInitScript(() => {
    type Setup = { requestType: string; request: number; value: number };
    const w = window as unknown as { __dfuIn(s: Setup, l: number): Promise<{ status: string; data?: number[] }>; __dfuOut(s: Setup, d: number[]): Promise<string> };
    const dev = {
      vendorId: 0x0483, productId: 0xdf11, productName: 'STM32  BOOTLOADER', serialNumber: '3574364C3034', opened: false,
      configuration: null as unknown,
      async open() { this.opened = true; },
      async close() { this.opened = false; },
      async selectConfiguration() { this.configuration = { interfaces: [{ interfaceNumber: 0, alternates: [{ alternateSetting: 0, interfaceName: null }] }] }; },
      async claimInterface() {},
      async selectAlternateInterface() {},
      async controlTransferIn(setup: Setup, length: number) {
        const r = await w.__dfuIn(setup, length);
        return { status: r.status, data: r.data ? new DataView(Uint8Array.from(r.data).buffer) : undefined };
      },
      async controlTransferOut(setup: Setup, data: ArrayBufferView) {
        const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        return { status: await w.__dfuOut(setup, [...bytes]), bytesWritten: bytes.length };
      },
    };
    Object.defineProperty(navigator, 'usb', { value: { requestDevice: async () => dev, getDevices: async () => [dev] } });
  });
}

async function firmwarePage(page: Page, connected: boolean) {
  if (connected) await connect(page);
  else {
    await stubNetwork(page);
    await page.goto('/');
  }
  await page.getByRole('link', { name: 'Firmware' }).click();
}

test('DFU: installs bootloader + firmware on a board in DFU mode, verified', async ({ page }, info) => {
  test.setTimeout(60_000);
  const sim = new SimDfuDevice({ layout: '@Internal Flash   /0x08000000/16*128Kg' });
  await fakeDfuDevice(page, sim);
  await firmwarePage(page, false);
  const image = withBl(1043);
  await page.locator('input[type=file]').setInputFiles(hexFile('arducopter_with_bl.hex', 0x08000000, image));
  await expect(page.getByRole('tab', { name: 'First install / recovery (STM32 DFU)' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.summary')).toContainText('Here4FC');
  await expect(page.locator('.summary')).toContainText('(id 1043)');
  await expect(page.locator('.summary')).toContainText('0x8000000 – 0x8050d40');
  await expect(page.getByText('Hold the board\'s BOOT button')).toBeVisible();
  await page.getByRole('button', { name: 'Install (DFU)' }).click();
  const dialog = page.locator('dialog[open]');
  await expect(dialog).toContainText('Install bootloader and firmware?');
  await dialog.getByRole('button', { name: 'Install (DFU)' }).click();
  await expect(page.getByText('Bootloader and firmware installed and verified.')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.progress .steps li.done')).toHaveCount(5);
  await expect(page.locator('.log')).toContainText('STM32  BOOTLOADER (3574364C3034): @Internal Flash');
  expect(sim.erased).toEqual([0x08000000, 0x08020000, 0x08040000]);
  expect(Buffer.from(sim.read(0x08000000, image.length)).equals(Buffer.from(image))).toBe(true);
  expect(sim.left).toBe(true);
  if (info.project.name === 'desktop') await page.screenshot({ path: 'e2e/screenshots/firmware-dfu.png', fullPage: true });
});

test('DFU: refuses a file for another board, and an image without a bootloader', async ({ page }) => {
  await firmwarePage(page, true);
  await expect(page.getByText('Connected board: id 1043')).toBeVisible({ timeout: 10_000 });
  const file = page.locator('input[type=file]');
  await file.setInputFiles(hexFile('other_with_bl.hex', 0x08000000, withBl(140)));
  await expect(page.getByText('the detected board is different')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Install (DFU)' })).toBeDisabled();
  await file.setInputFiles(hexFile('arducopter.hex', 0x08020000, withBl(1043).subarray(0x20000)));
  await expect(page.getByText('This image starts at 0x8020000, not at the start of flash')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Install (DFU)' })).toBeDisabled();
});

test('DFU: reboots the connected autopilot into its ROM bootloader, then installs', async ({ page }) => {
  test.setTimeout(60_000);
  const sim = new SimDfuDevice({ layout: '@Internal Flash   /0x08000000/16*128Kg' });
  await fakeDfuDevice(page, sim);
  await firmwarePage(page, true);
  await expect(page.getByText('Connected board: id 1043')).toBeVisible({ timeout: 10_000 });
  await page.locator('input[type=file]').setInputFiles(hexFile('arducopter_with_bl.hex', 0x08000000, withBl(1043, 50_000)));
  await expect(page.getByText('✓ matches the detected board')).toBeVisible();
  await expect(page.getByText('will be rebooted into its ROM (DFU) bootloader')).toBeVisible();
  await page.getByRole('button', { name: 'Install (DFU)' }).click();
  await page.locator('dialog[open]').getByRole('button', { name: 'Install (DFU)' }).click();
  await expect(page.locator('.log')).toContainText('Rebooting the autopilot into its ROM (DFU) bootloader');
  await expect(page.getByText('Bootloader and firmware installed and verified.')).toBeVisible({ timeout: 30_000 });
  expect(sim.left).toBe(true);
  await expect(page.locator('footer.status-bar')).not.toContainText('Connected');
});

// ---------- ESP32 ----------

const ESP_BRIDGE = 'ws://127.0.0.1:8797';
function espImage(n: number, chipId: number) {
  const d = Buffer.alloc(n);
  for (let i = 0; i < n; i++) d[i] = ((i * 2654435761) >>> 13) & 0xff;
  d[0] = 0xe9;
  d[12] = chipId;
  d[13] = 0;
  return d;
}
const partitionTable = () => {
  const d = Buffer.alloc(0xc00, 0xff);
  d.set([0xaa, 0x50, 0x01, 0x02], 0);
  return d;
};
const bin = (name: string, buffer: Buffer) => ({ name, mimeType: 'application/octet-stream', buffer });

async function espFlash(page: Page, files: ReturnType<typeof bin>[]) {
  await firmwarePage(page, false);
  await page.getByRole('tab', { name: 'ESP32' }).click();
  await expect(page.getByText("ArduPilot doesn't publish ESP32 builds")).toBeVisible();
  await page.locator('input[type=file]').setInputFiles(files);
  await page.getByLabel('WebSocket bridge (ws-bridge --serial)').check();
  await page.locator('input.ws').fill(ESP_BRIDGE);
  await page.getByRole('button', { name: 'Flash firmware' }).click();
  await page.locator('dialog[open]').getByRole('button', { name: 'Flash firmware' }).click();
}

test('ESP32: bootloader, partition table and firmware through the ROM loader, MD5-verified', async ({ page }, info) => {
  test.setTimeout(60_000);
  await stubNetwork(page);
  await page.goto('/');
  await page.getByRole('link', { name: 'Firmware' }).click();
  await page.getByRole('tab', { name: 'ESP32' }).click();
  await page.locator('input[type=file]').setInputFiles([bin('arducopter.bin', espImage(180_000, 0)), bin('bootloader.bin', espImage(26_000, 0)), bin('partition-table.bin', partitionTable())]);
  const rows = page.locator('.esp-images tbody tr');
  await expect(rows).toHaveCount(3);
  // in flash order; the bootloader's offset depends on the chip (0x1000 on ESP32, 0 on S3)
  await expect(rows.nth(0)).toContainText('Bootloader');
  await expect(rows.nth(0).locator('input')).toHaveAttribute('placeholder', 'auto');
  await expect(rows.nth(0)).toContainText('ESP32');
  await expect(rows.nth(1)).toContainText('Partition table');
  await expect(rows.nth(1).locator('input')).toHaveValue('0x8000');
  await expect(rows.nth(2)).toContainText('Firmware');
  await expect(rows.nth(2).locator('input')).toHaveValue('0x10000');
  if (info.project.name === 'desktop') await page.screenshot({ path: 'e2e/screenshots/firmware-esp32.png', fullPage: true });
  await page.getByLabel('WebSocket bridge (ws-bridge --serial)').check();
  await page.locator('input.ws').fill(ESP_BRIDGE);
  await page.getByRole('button', { name: 'Flash firmware' }).click();
  await expect(page.locator('dialog[open]')).toContainText("This writes 3 image(s) to the ESP32's flash.");
  await page.locator('dialog[open]').getByRole('button', { name: 'Flash firmware' }).click();
  await expect(page.getByText('ESP32 flashed and verified.')).toBeVisible({ timeout: 30_000 });
  const log = page.locator('.log');
  await expect(log).toContainText('Connected to ESP32 ROM loader');
  await expect(log).toContainText('Writing bootloader.bin at 0x1000');
  await expect(log).toContainText('Writing partition-table.bin at 0x8000');
  await expect(log).toContainText('Writing arducopter.bin at 0x10000');
  await expect(page.locator('.progress .steps li.done')).toHaveCount(5);
});

test('ESP32: refuses an ESP32-S3 build before erasing anything', async ({ page }) => {
  await espFlash(page, [bin('arducopter.bin', espImage(50_000, 9))]);
  await expect(page.locator('.progress p.err')).toContainText('arducopter.bin is built for ESP32-S3, but the board is an ESP32', { timeout: 15_000 });
  await expect(page.getByText('Part of the flash was already erased')).toHaveCount(0);
});
