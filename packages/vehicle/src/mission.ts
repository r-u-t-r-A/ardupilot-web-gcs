import { MAV_MISSION_RESULT, MAV_MISSION_TYPE, type MavMessage } from '@gcs/mavlink';
import type { GcsLink } from './link.ts';

/** A mission item on the wire, positions in degrees (sent as MISSION_ITEM_INT, ×1e7). */
export interface WireMissionItem {
  frame: number;
  command: number;
  current: number;
  autocontinue: number;
  param1: number;
  param2: number;
  param3: number;
  param4: number;
  x: number;
  y: number;
  z: number;
}

export class MissionError extends Error {}

export interface MissionProgress {
  done: number;
  total: number;
}

const resultName = (r: number) => (MAV_MISSION_RESULT[r] ?? String(r)).replace('MAV_MISSION_', '');

/**
 * MAVLink mission protocol client (missions, fences and rally points share it):
 * https://mavlink.io/en/services/mission.html. Item 0 of an ArduPilot mission is home.
 */
export class MissionClient {
  constructor(private readonly link: GcsLink) {}

  private wait<K extends 'MISSION_COUNT' | 'MISSION_ITEM_INT' | 'MISSION_ACK'>(name: K, type: number, ms: number, match: (m: MavMessage<K>) => boolean = () => true) {
    return this.link.waitFor(name, ms, (m) => ((m.data as { mission_type: number }).mission_type ?? 0) === type && match(m));
  }

  async download(type: MAV_MISSION_TYPE = MAV_MISSION_TYPE.MAV_MISSION_TYPE_MISSION, onProgress?: (p: MissionProgress) => void): Promise<WireMissionItem[]> {
    let count: number | undefined;
    for (let attempt = 0; attempt < 5 && count === undefined; attempt++) {
      const reply = this.wait('MISSION_COUNT', type, 1500);
      this.link.send('MISSION_REQUEST_LIST', { ...this.link.target(), mission_type: type });
      count = await reply.then((m) => m.data.count, () => undefined);
    }
    if (count === undefined) throw new MissionError('The vehicle did not report how many items it has');
    const items: WireMissionItem[] = [];
    for (let seq = 0; seq < count; seq++) {
      let item: WireMissionItem | undefined;
      for (let attempt = 0; attempt < 5 && !item; attempt++) {
        const reply = this.wait('MISSION_ITEM_INT', type, 1000, (m) => m.data.seq === seq);
        this.link.send('MISSION_REQUEST_INT', { ...this.link.target(), seq, mission_type: type });
        const m = await reply.catch(() => undefined);
        if (m) {
          const d = m.data;
          item = { frame: d.frame, command: d.command, current: d.current, autocontinue: d.autocontinue, param1: d.param1, param2: d.param2, param3: d.param3, param4: d.param4, x: d.x / 1e7, y: d.y / 1e7, z: d.z };
        }
      }
      if (!item) throw new MissionError(`Item ${seq} of ${count} never arrived`);
      items.push(item);
      onProgress?.({ done: seq + 1, total: count });
    }
    this.link.send('MISSION_ACK', { ...this.link.target(), type: MAV_MISSION_RESULT.MAV_MISSION_ACCEPTED, mission_type: type });
    return items;
  }

  /**
   * Upload: announce the count, then answer the vehicle's requests for each item until it
   * ACKs. The vehicle drives the transfer and re-requests lost items itself.
   */
  upload(items: WireMissionItem[], type: MAV_MISSION_TYPE = MAV_MISSION_TYPE.MAV_MISSION_TYPE_MISSION, onProgress?: (p: MissionProgress) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      let lastActivity = Date.now();
      let requested = false;
      let stalls = 0;
      let highest = -1;
      const offs: (() => void)[] = [];
      const finish = (err?: Error) => {
        clearInterval(timer);
        offs.forEach((f) => f());
        if (err) reject(err);
        else resolve();
      };
      const sendItem = (seq: number) => {
        const it = items[seq];
        if (!it) return;
        this.link.send('MISSION_ITEM_INT', {
          ...this.link.target(), seq, frame: it.frame, command: it.command, current: it.current, autocontinue: it.autocontinue,
          param1: it.param1, param2: it.param2, param3: it.param3, param4: it.param4,
          x: Math.round(it.x * 1e7), y: Math.round(it.y * 1e7), z: it.z, mission_type: type,
        });
        if (seq > highest) {
          highest = seq;
          onProgress?.({ done: seq + 1, total: items.length });
        }
      };
      const onRequest = (m: { sysid: number; compid: number; data: { seq: number; mission_type: number } }) => {
        if (!this.link.isFromVehicle(m) || (m.data.mission_type ?? 0) !== type) return;
        requested = true;
        lastActivity = Date.now();
        stalls = 0;
        sendItem(m.data.seq);
      };
      offs.push(this.link.on('MISSION_REQUEST_INT', onRequest), this.link.on('MISSION_REQUEST', onRequest));
      offs.push(this.link.on('MISSION_ACK', (m) => {
        if (!this.link.isFromVehicle(m) || (m.data.mission_type ?? 0) !== type) return;
        if (m.data.type === MAV_MISSION_RESULT.MAV_MISSION_ACCEPTED) finish();
        else finish(new MissionError(`The vehicle rejected the mission: ${resultName(m.data.type)}`));
      }));
      const sendCount = () => this.link.send('MISSION_COUNT', { ...this.link.target(), count: items.length, mission_type: type });
      const timer = setInterval(() => {
        if (Date.now() - lastActivity < 1500) return;
        if (++stalls > 5) return finish(new MissionError(`Upload stalled after ${highest + 1} of ${items.length} items`));
        lastActivity = Date.now();
        if (!requested) sendCount(); // the count was lost
      }, 250);
      sendCount();
    });
  }

  async clear(type: MAV_MISSION_TYPE = MAV_MISSION_TYPE.MAV_MISSION_TYPE_MISSION): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const ack = this.wait('MISSION_ACK', type, 1500);
      this.link.send('MISSION_CLEAR_ALL', { ...this.link.target(), mission_type: type });
      const m = await ack.catch(() => undefined);
      if (!m) continue;
      if (m.data.type !== MAV_MISSION_RESULT.MAV_MISSION_ACCEPTED) throw new MissionError(`Clear rejected: ${resultName(m.data.type)}`);
      return;
    }
    throw new MissionError('No answer to MISSION_CLEAR_ALL');
  }
}
