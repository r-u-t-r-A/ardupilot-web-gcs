import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { nextTick, reactive } from 'vue';
import { newAxis, newSwitch, sanitizeJoystickMapping } from '@gcs/vehicle';

/** The store's races: taking control while the link, the page or the device changes. */
const h = vi.hoisted(() => ({ link: {} as Record<string, unknown>, params: {} as Record<string, unknown> }));
vi.mock('../src/stores/link.ts', () => ({ useLinkStore: () => h.link }));
vi.mock('../src/stores/params.ts', () => ({ useParamsStore: () => h.params }));
vi.mock('../src/speech.ts', () => ({ speak: () => undefined, spoken: (k: string) => k }));

const ID = 'Radio';
type Pad = { index: number; id: string; connected: boolean; mapping: string; axes: number[]; buttons: { pressed: boolean; value: number }[] };
let pads: Pad[];
let calls: string[];
let answer: { start?: () => void; hold: boolean };
const page = { visibilityState: 'visible', listeners: [] as (() => void)[] };
const makePad = (id = ID, axes = 4): Pad => ({ index: 0, id, connected: true, mapping: '', axes: Array(axes).fill(0), buttons: Array.from({ length: 4 }, () => ({ pressed: false, value: 0 })) });

beforeEach(() => {
  vi.useFakeTimers();
  pads = [makePad()];
  calls = [];
  answer = { hold: false };
  Object.assign(page, { visibilityState: 'visible', listeners: [] });
  const mapping = { ...sanitizeJoystickMapping(), actions: [{ when: { type: 'switch', buttons: [0], pos: 1 }, do: { type: 'arm' } }] };
  for (let i = 0; i < 4; i++) mapping.channels[i] = newAxis(i);
  mapping.channels[8] = newSwitch(1);
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ devices: { [ID]: mapping } }), setItem: () => undefined });
  vi.stubGlobal('navigator', { getGamepads: () => pads });
  vi.stubGlobal('document', { get visibilityState() { return page.visibilityState; }, addEventListener: (_: string, f: () => void) => page.listeners.push(f) });
  vi.stubGlobal('window', { addEventListener: () => undefined, performance });
  h.link = reactive({
    connection: 'connected', snapshot: { status: 'connected' }, vehicle: { firmware: 'copter', armed: false, rc: { channels: [] } },
    sendJoystick: () => calls.push('data'),
    call: (m: string) => {
      calls.push(m);
      return m === 'joystickStart' && answer.hold ? new Promise<void>((r) => (answer.start = r)) : Promise.resolve(0);
    },
  });
  h.params = reactive({ params: new Map(), state: 'ready' });
  setActivePinia(createPinia());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open() {
  const { useJoystickStore } = await import('../src/stores/joystick.ts');
  const joy = useJoystickStore();
  joy.view();
  await vi.advanceTimersByTimeAsync(200);
  joy.prepare();
  return joy;
}
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);

it('takes control, and an arm button must be held for a second', async () => {
  const joy = await open();
  await joy.take(false); // all sticks mapped and nothing would change: no risk to accept
  expect(joy.active).toBe(true);
  await run(200);
  pads[0].buttons[0].pressed = true;
  await run(900);
  expect(calls).not.toContain('joystickCommand');
  await run(300);
  expect(calls.filter((c) => c === 'joystickCommand')).toHaveLength(1);
});

it('a connection lost while taking control ends it, also after reconnecting', async () => {
  const joy = await open();
  answer.hold = true;
  const taking = joy.take(true);
  h.link.connection = 'disconnected';
  await nextTick();
  answer.start!();
  await taking;
  expect([joy.active, joy.lost]).toEqual([false, 'disconnected']);
  h.link.connection = 'connected';
  calls.length = 0;
  pads[0].buttons[0].pressed = true;
  await run(3000);
  expect(calls).toEqual([]);
  expect(joy.canTake).toBe(true);
});

it('hiding the page while taking control tells the worker to stop', async () => {
  const joy = await open();
  answer.hold = true;
  const taking = joy.take(true);
  page.visibilityState = 'hidden';
  page.listeners.forEach((f) => f());
  answer.start!();
  await taking;
  expect([joy.active, joy.lost, calls.at(-1)]).toEqual([false, 'hidden', 'joystickStop']);
});

it('a stopped page (sleep) loses control and does not complete an arm hold', async () => {
  const joy = await open();
  await joy.take(true);
  await run(100);
  pads[0].buttons[0].pressed = true;
  await run(40);
  vi.setSystemTime(Date.now() + 60_000);
  await run(100);
  expect([joy.active, joy.lost]).toEqual([false, 'stale']);
  expect(calls).not.toContain('joystickCommand');
});

it('never uses another device, or one that lacks a mapped input', async () => {
  const joy = await open();
  pads = [makePad('Other')]; // swapped behind the open dialog
  await joy.take(true);
  expect(joy.active).toBe(false);
  pads = [makePad(ID, 3)];
  await run(100);
  expect(joy.missing).toEqual([{ type: 'axis', index: 3 }]);
  await joy.take(true);
  expect(joy.active).toBe(false);
  pads = [makePad()];
  await run(100);
  await joy.take(true);
  expect(joy.active).toBe(true);
  pads = [makePad(ID, 3)];
  await run(100);
  expect([joy.active, joy.lost]).toEqual([false, 'inputs']);
});

/** The only controller: strict before the flight, never in the way during it. */
it('only controller: no start without a failsafe or over a slow link, but control can be taken again in the air', async () => {
  const joy = await open();
  const ps = h.params as { params: Map<string, { value: number }> };
  joy.only = true;
  ps.params = new Map([['FS_THR_ENABLE', { value: 0 }]]);
  expect([joy.grounded, joy.canTake]).toEqual(['failsafe', false]);
  ps.params = new Map([['FS_THR_ENABLE', { value: 1 }]]);
  expect([joy.grounded, joy.canTake]).toEqual([undefined, true]);
  h.link.snapshot = { status: 'connected', delayMs: 2000 };
  expect([joy.grounded, joy.slow, joy.canTake]).toEqual(['delay', true, false]);
  h.link.vehicle = { firmware: 'copter', armed: true, rc: { channels: [] } };
  expect([joy.grounded, joy.canTake]).toEqual([undefined, true]);
});

it('only controller: RC from elsewhere is pointed out on the ground, and needs consent', async () => {
  const joy = await open();
  await run(100);
  const rc = { channels: Array(16).fill(1500) };
  h.link.vehicle = { firmware: 'copter', armed: false, rc };
  expect(joy.risks.some((r) => r.kind === 'foreign')).toBe(false); // there may be a transmitter
  joy.only = true;
  expect(joy.risks.filter((r) => r.kind === 'foreign')).toEqual([{ kind: 'foreign', channel: 0, block: false }]);
  await joy.take(false);
  expect(joy.active).toBe(false);
  h.link.vehicle = { firmware: 'copter', armed: true, rc };
  expect(joy.risks.some((r) => r.kind === 'foreign')).toBe(false);
});

it('notices two sources taking turns on a channel', async () => {
  const joy = await open();
  const report = (roll: number) => (h.link.vehicle = { firmware: 'copter', armed: false, rc: { channels: [roll, 1500, 1000, 1500, 0, 0, 0, 0, 1000] } });
  report(1500);
  await joy.take(true);
  await run(1600);
  for (let i = 0; i < 12; i++) {
    report(1500);
    await run(250);
  }
  expect(joy.notFollowed).not.toContain(1);
  for (let i = 0; i < 12; i++) {
    report(i % 2 ? 1500 : 988);
    await run(250);
  }
  expect(joy.notFollowed).toContain(1);
});

it('calibration: measures the device, is saved with it, and blocks taking control meanwhile', async () => {
  const joy = await open();
  joy.cancelPrepare();
  const at = (...a: number[]) => (pads[0].axes = a);
  at(0.09, -0.16, 0, 0);
  await run(100);
  expect(joy.input.axes[1]).toBe(-0.16);
  joy.calibrate();
  expect([joy.calibrating, joy.canTake]).toEqual([true, false]);
  joy.calibrateNext();
  await run(1200);
  for (const v of [-1, 1]) {
    at(v, v, v, v);
    await run(100);
  }
  joy.calibrateNext();
  at(0.07, -0.14, 0, 0);
  await run(100);
  joy.calibrateNext();
  await run(1200);
  expect(joy.calibration!.result).toBeTruthy();
  expect([joy.calibrating, joy.canTake]).toEqual([false, true]);
  await run(100);
  expect(joy.input.axes).toEqual([0, 0, 0, 0]);
  expect(joy.output.slice(0, 4)).toEqual([1500, 1500, 1500, 1500]);
  joy.prepare();
  joy.calibrate(); // the take-over dialog is open
  expect(joy.calibrating).toBe(false);
  await joy.take(true);
  joy.calibrate();
  expect([joy.active, joy.calibrating]).toEqual([true, false]);
});

it('a device that is unplugged ends its calibration', async () => {
  const joy = await open();
  joy.cancelPrepare();
  joy.calibrate();
  joy.calibrateNext();
  pads = [];
  await run(1500);
  expect(joy.calibration).toBeUndefined();
});
