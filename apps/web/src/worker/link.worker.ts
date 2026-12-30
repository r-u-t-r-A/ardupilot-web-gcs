/// <reference lib="webworker" />
/**
 * All MAVLink parsing and vehicle logic runs here, off the UI thread. The UI gets one
 * state snapshot per frame at most, no matter how fast telemetry arrives.
 */
import { AlertEngine, Callouts, CanForwarder, GcsLink, JoystickSender, monitorAlerts, monitorCallouts, runAction, type JoystickCommand, type LogEntry, type Say } from '@gcs/vehicle';
import { DroneCanGcs } from '@gcs/dronecan';
import type { FromWorker, LinkMethod, ToWorker } from './protocol.ts';

const post = (m: FromWorker, transfer: Transferable[] = []) => self.postMessage(m, { transfer });

let logAbort: AbortController | undefined;

const SNAPSHOT_INTERVAL_MS = 16;
let snapshotTimer: ReturnType<typeof setTimeout> | undefined;
const scheduleSnapshot = () => {
  snapshotTimer ??= setTimeout(() => {
    snapshotTimer = undefined;
    post({ t: 'snap', snap: link.snapshot() });
  }, SNAPSHOT_INTERVAL_MS);
};

/** Outlives reconnects: it holds the settings and the history of alerts. */
const alerts = new AlertEngine();
const postAlerts = () => post({ t: 'alerts', snap: alerts.snapshot() });
const resetAlerts = () => {
  alerts.reset();
  postAlerts();
};

const callouts = new Callouts();
const say = (s: Say) => post({ t: 'say', say: s, time: Date.now() });
let stopCallouts: () => void = () => undefined;

let link = createLink();
let joystick = createJoystick(link);
let can = createCan(link);

function createJoystick(l: GcsLink) {
  return new JoystickSender(l, () => post({ t: 'joyLost' }));
}

/** DroneCAN tool: a GCS node on the autopilot's CAN bus, reached through MAVLink CAN forwarding. */
function createCan(l: GcsLink) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const c: { fwd: CanForwarder; gcs: DroneCanGcs } = {} as never;
  const snapshot = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      post({ t: 'can', snap: { bus: c.fwd.bus, frames: c.fwd.frames, nodes: [...c.gcs.nodes.values()], logs: c.gcs.logs.slice(-100), crcErrors: c.gcs.node.reassembler.stats.crcErrors } });
    }, 200);
  };
  c.fwd = new CanForwarder(l, (f) => c.gcs.receiveFrame(f));
  c.gcs = new DroneCanGcs({ send: (f) => c.fwd.send(f), onChange: snapshot });
  return { ...c, snapshot };
}

function createLink(): GcsLink {
  const l = new GcsLink({
    send: (bytes, droppable) => post({ t: 'tx', bytes, droppable }, [bytes.buffer]),
    onChange: scheduleSnapshot,
    onStatusText: (text) => {
      post({ t: 'text', text });
      callouts.status(Date.now(), text.severity, text.text).forEach(say);
    },
    onParams: (e) => post({ t: 'params', e }),
    onCal: (s) => post({ t: 'cal', s }),
  });
  monitorAlerts(l, alerts, postAlerts);
  stopCallouts();
  stopCallouts = monitorCallouts(l, callouts, say);
  return l;
}

const methods: Record<LinkMethod, (...args: never[]) => Promise<unknown>> = {
  arm: (arm: boolean, force?: boolean) => link.arm(arm, force),
  setMode: (mode: number) => link.setMode(mode),
  command: (cmd: number, params: number[]) => link.command(cmd, params),
  runAction: (id: string, value?: number | string) => runAction(link, id, value),
  setAlertSettings: async (s: unknown) => alerts.configure(s),
  ackAlert: async (id: number) => {
    alerts.ack(id);
    postAlerts();
  },
  setCalloutSettings: async (s: unknown) => callouts.configure(s),
  joystickStart: async (us: number[], rateHz: number) => joystick.start(us, rateHz),
  joystickStop: () => joystick.release(),
  joystickCommand: (c: JoystickCommand) => joystick.command(c),
  refreshParams: async () => void link.params.fetchAll(),
  setParam: (name: string, value: number) => link.params.set(name, value),
  reboot: () => link.reboot(),
  runPrearmChecks: () => link.runPrearmChecks(),
  startAccel: () => link.cal.startAccel(),
  confirmAccelPosition: () => link.cal.confirmAccelPosition(),
  resetAccel: async () => link.cal.resetAccel(),
  levelCal: () => link.cal.levelCal(),
  rebootToRomBootloader: () => link.rebootToRomBootloader(),
  baroAirspeedCal: () => link.cal.baroAirspeedCal(),
  startCompass: () => link.cal.startCompass(),
  acceptCompass: () => link.cal.acceptCompass(),
  cancelCompass: () => link.cal.cancelCompass(),
  motorTest: (motor: number, pct: number, s: number, count?: number) => link.cal.motorTest(motor, pct, s, count),
  readParams: async (names: string[]) => link.params.requestRead(names),
  rebootToBootloader: () => link.rebootToBootloader(),
  canStart: async (bus: number) => {
    const r = await can.fwd.start(bus);
    if (r === 0) can.gcs.start();
    can.snapshot();
    return r;
  },
  canStop: async () => {
    can.fwd.stop();
    can.gcs.stop();
    can.gcs.nodes.clear();
    can.snapshot();
  },
  canRefreshInfo: async (node: number) => void (await can.gcs.refreshInfo(node)),
  canFetchParams: (node: number) => can.gcs.fetchParams(node),
  canSetParam: (node: number, name: string, value: never) => can.gcs.setParam(node, name, value),
  canSave: (node: number) => can.gcs.saveParams(node),
  canRestart: (node: number) => can.gcs.restart(node),
  missionDownload: (type: number) => link.mission.download(type, (p) => post({ t: 'missionProgress', p: { ...p, dir: 'down' } })),
  missionUpload: (items: never, type: number) => link.mission.upload(items, type, (p) => post({ t: 'missionProgress', p: { ...p, dir: 'up' } })),
  missionClear: (type: number) => link.mission.clear(type),
  logList: () => link.logs.list(),
  logDownload: (entry: LogEntry) => {
    logAbort?.abort();
    logAbort = new AbortController();
    return link.logs.download(entry, (p) => post({ t: 'logProgress', p: { ...p, id: entry.id } }), logAbort.signal);
  },
  logCancel: async () => logAbort?.abort(),
  logErase: async () => link.logs.erase(),
  canUpdate: (node: number, image: Uint8Array) => can.gcs.updateFirmware(node, image, (p) => post({ t: 'canUpdate', p })),
  setStreamRate: async (stream: number, hz: number) => link.requestStreams({ [stream]: hz }),
};

self.onmessage = async (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  switch (m.t) {
    case 'start':
      joystick.stop();
      link.stop();
      can.fwd.stop(false);
      can.gcs.stop();
      resetAlerts();
      link = createLink();
      joystick = createJoystick(link);
      can = createCan(link);
      link.start();
      scheduleSnapshot();
      break;
    case 'stop':
      joystick.stop();
      can.fwd.stop(false);
      can.gcs.stop();
      link.stop();
      resetAlerts();
      callouts.disconnected(!!m.lost).forEach(say);
      break;
    case 'joy':
      joystick.update(m.us);
      break;
    case 'rx':
      link.receive(m.bytes);
      break;
    case 'call':
      try {
        const value = await (methods[m.method] as (...a: unknown[]) => Promise<unknown>)(...m.args);
        post({ t: 'ret', id: m.id, ok: true, value }, value instanceof Uint8Array ? [value.buffer] : []); // logs can be large: move, don't copy
      } catch (e) {
        post({ t: 'ret', id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
      break;
  }
};
