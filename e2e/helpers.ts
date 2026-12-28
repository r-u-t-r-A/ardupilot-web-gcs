import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import { MavlinkSerializer } from '@gcs/mavlink';
import { WebSocket } from 'ws';

export const BRIDGE = 'ws://127.0.0.1:8799';
/** A second mock vehicle: a plane, armed and cruising. */
export const PLANE_BRIDGE = 'ws://127.0.0.1:8796';
const PDEF = readFileSync(new URL('./fixtures/copter-4.6.0-mock.pdef.xml', import.meta.url), 'utf8');
// 1x1 grey PNG: map tiles never touch the network in tests
const TILE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN4+P/ffwAJlgPm0Ul4nQAAAABJRU5ErkJggg==', 'base64');

/** Hermetic network: parameter docs from the fixture, blank map tiles. */
export async function stubNetwork(page: Page) {
  await page.context().route('https://autotest.ardupilot.org/**', (route) =>
    route.fulfill({ body: PDEF, contentType: 'application/xml', headers: { 'Access-Control-Allow-Origin': '*' } }),
  );
  await page.context().route(/^https:\/\/(server\.arcgisonline\.com|tile\.openstreetmap\.org)\//, (route) =>
    route.fulfill({ body: TILE, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*' } }),
  );
}

export async function connect(page: Page, bridge = BRIDGE) {
  await stubNetwork(page);
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Connection' }).selectOption('ws');
  await page.getByLabel('URL').fill(bridge);
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.locator('footer.status-bar')).toContainText('Connected');
}

/** Acts as a second ground station on the bridge and writes parameters on the vehicle. */
export async function otherGcsSetsParams(values: Record<string, number>, bridge = BRIDGE) {
  const ws = new WebSocket(bridge);
  await new Promise((r) => ws.once('open', r));
  const ser = new MavlinkSerializer(250, 190);
  for (const [name, value] of Object.entries(values)) {
    ws.send(ser.encode('PARAM_SET', { target_system: 1, target_component: 1, param_id: name, param_value: value, param_type: 9 }));
  }
  setTimeout(() => ws.close(), 500);
}
