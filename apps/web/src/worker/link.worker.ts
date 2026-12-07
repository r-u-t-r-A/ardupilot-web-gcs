/// <reference lib="webworker" />
/**
 * All MAVLink parsing and vehicle logic runs here, off the UI thread. The UI gets one
 * state snapshot per frame at most, no matter how fast telemetry arrives.
 */
import { GcsLink } from '@gcs/vehicle';
import type { FromWorker, LinkMethod, ToWorker } from './protocol.ts';

const post = (m: FromWorker, transfer: Transferable[] = []) => self.postMessage(m, { transfer });

const SNAPSHOT_INTERVAL_MS = 16;
let snapshotTimer: ReturnType<typeof setTimeout> | undefined;
const scheduleSnapshot = () => {
  snapshotTimer ??= setTimeout(() => {
    snapshotTimer = undefined;
    post({ t: 'snap', snap: link.snapshot() });
  }, SNAPSHOT_INTERVAL_MS);
};

let link = createLink();

function createLink(): GcsLink {
  return new GcsLink({
    send: (bytes) => post({ t: 'tx', bytes }, [bytes.buffer]),
    onChange: scheduleSnapshot,
    onStatusText: (text) => post({ t: 'text', text }),
    onParams: (e) => post({ t: 'params', e }),
    onCal: (s) => post({ t: 'cal', s }),
  });
}

const methods: Record<LinkMethod, (...args: never[]) => Promise<unknown>> = {
  arm: (arm: boolean, force?: boolean) => link.arm(arm, force),
  setMode: (mode: number) => link.setMode(mode),
  command: (cmd: number, params: number[]) => link.command(cmd, params),
  refreshParams: async () => void link.params.fetchAll(),
  setParam: (name: string, value: number) => link.params.set(name, value),
  reboot: () => link.reboot(),
  runPrearmChecks: () => link.runPrearmChecks(),
  startAccel: () => link.cal.startAccel(),
  confirmAccelPosition: () => link.cal.confirmAccelPosition(),
  resetAccel: async () => link.cal.resetAccel(),
  levelCal: () => link.cal.levelCal(),
  startCompass: () => link.cal.startCompass(),
  acceptCompass: () => link.cal.acceptCompass(),
  cancelCompass: () => link.cal.cancelCompass(),
  motorTest: (motor: number, pct: number, s: number, count?: number) => link.cal.motorTest(motor, pct, s, count),
  readParams: async (names: string[]) => link.params.requestRead(names),
  rebootToBootloader: () => link.rebootToBootloader(),
  setStreamRate: async (stream: number, hz: number) => link.requestStreams({ [stream]: hz }),
};

self.onmessage = async (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  switch (m.t) {
    case 'start':
      link.stop();
      link = createLink();
      link.start();
      scheduleSnapshot();
      break;
    case 'stop':
      link.stop();
      break;
    case 'rx':
      link.receive(m.bytes);
      break;
    case 'call':
      try {
        const value = await (methods[m.method] as (...a: unknown[]) => Promise<unknown>)(...m.args);
        post({ t: 'ret', id: m.id, ok: true, value });
      } catch (e) {
        post({ t: 'ret', id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
      break;
  }
};
