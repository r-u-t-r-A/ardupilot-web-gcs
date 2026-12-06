import { MAV_PARAM_TYPE, MAV_PROTOCOL_CAPABILITY, type MavMessage } from '@gcs/mavlink';
import { FtpClient } from './ftp.ts';
import { unpackParams } from './parampck.ts';
import type { GcsLink } from './link.ts';

export interface Param {
  name: string;
  value: number;
  type: MAV_PARAM_TYPE;
  /** Only known when fetched over MAVFTP from firmware that supports ?withdefaults=1. */
  defaultValue?: number;
}

export type ParamLoadMethod = 'ftp' | 'list';

export type ParamEvent =
  | { kind: 'progress'; method: ParamLoadMethod; received: number; total: number }
  | { kind: 'loaded'; method: ParamLoadMethod; params: Param[]; ms: number }
  | { kind: 'failed'; error: string }
  | { kind: 'changed'; param: Param };

export class ParamSetError extends Error {}

const INT_TYPES = new Set([
  MAV_PARAM_TYPE.MAV_PARAM_TYPE_INT8, MAV_PARAM_TYPE.MAV_PARAM_TYPE_UINT8,
  MAV_PARAM_TYPE.MAV_PARAM_TYPE_INT16, MAV_PARAM_TYPE.MAV_PARAM_TYPE_UINT16,
  MAV_PARAM_TYPE.MAV_PARAM_TYPE_INT32, MAV_PARAM_TYPE.MAV_PARAM_TYPE_UINT32,
]);
export const isIntegerType = (t: MAV_PARAM_TYPE) => INT_TYPES.has(t);

/** The value as the autopilot will store it (float32, or a whole number for integer types). */
export function storedValue(type: MAV_PARAM_TYPE, v: number): number {
  return isIntegerType(type) ? Math.round(v) : Math.fround(v);
}

/**
 * Parameter cache for one vehicle. Fetches over MAVFTP (@PARAM/param.pck, one file, seconds)
 * when the autopilot supports it, else with PARAM_REQUEST_LIST plus re-requests of missing
 * indices. Writes are verified by reading back the PARAM_VALUE the autopilot echoes.
 */
export class ParamManager {
  readonly params = new Map<string, Param>();
  status: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';
  method?: ParamLoadMethod;
  private abort?: AbortController;
  private listLoad?: { byIndex: Map<number, Param>; total: number; lastRx: number };

  constructor(
    private readonly link: GcsLink,
    private readonly emit: (e: ParamEvent) => void = () => undefined,
  ) {
    link.on('PARAM_VALUE', (m) => this.onParamValue(m));
  }

  cancel(): void {
    this.abort?.abort();
  }

  async fetchAll(opts: { useFtp?: boolean } = {}): Promise<void> {
    this.cancel();
    const abort = (this.abort = new AbortController());
    this.status = 'loading';
    const t0 = Date.now();
    const caps = this.link.vehicle?.version?.capabilities ?? 0n;
    const ftpCapable = (caps & BigInt(MAV_PROTOCOL_CAPABILITY.MAV_PROTOCOL_CAPABILITY_FTP)) !== 0n;
    try {
      let list: Param[] | null = null;
      if (ftpCapable && opts.useFtp !== false) {
        list = await this.fetchFtp(abort.signal).catch((e) => {
          if (abort.signal.aborted) throw e;
          return null; // fall back to the list protocol
        });
      }
      this.method = list ? 'ftp' : 'list';
      list ??= await this.fetchList(abort.signal);
      this.params.clear();
      for (const p of list) this.params.set(p.name, p);
      this.status = 'ready';
      this.emit({ kind: 'loaded', method: this.method, params: list, ms: Date.now() - t0 });
    } catch (e) {
      if (abort.signal.aborted) return;
      this.status = 'failed';
      this.emit({ kind: 'failed', error: e instanceof Error ? e.message : String(e) });
    }
  }

  private async fetchFtp(signal: AbortSignal): Promise<Param[] | null> {
    const ftp = new FtpClient({
      send: (payload) => this.link.send('FILE_TRANSFER_PROTOCOL', { ...this.link.target(), target_network: 0, payload }),
      subscribe: (cb) => this.link.on('FILE_TRANSFER_PROTOCOL', (m) => this.link.isFromVehicle(m) && cb(m.data.payload)),
    });
    let lastEmit = 0;
    const data = await ftp.readFile('@PARAM/param.pck?withdefaults=1', {
      chunkSize: 110,
      signal,
      onProgress: (received, size) => {
        if (Date.now() - lastEmit < 100) return;
        lastEmit = Date.now();
        this.emit({ kind: 'progress', method: 'ftp', received, total: size });
      },
    });
    const unpacked = unpackParams(data);
    return unpacked?.params ?? null;
  }

  private fetchList(signal: AbortSignal): Promise<Param[]> {
    const load = (this.listLoad = { byIndex: new Map<number, Param>(), total: 0, lastRx: Date.now() });
    const requestList = () => this.link.send('PARAM_REQUEST_LIST', this.link.target());
    requestList();

    return new Promise((resolve, reject) => {
      let listRetries = 0;
      let idleRounds = 0;
      let lastCount = 0;
      let lastEmit = 0;
      const timer = setInterval(() => {
        const n = load.byIndex.size;
        if (Date.now() - lastEmit > 100 && n !== lastCount) {
          lastEmit = Date.now();
          this.emit({ kind: 'progress', method: 'list', received: n, total: load.total });
        }
        if (load.total > 0 && n >= load.total) return done();
        const idleMs = Date.now() - load.lastRx;
        if (n === 0) {
          if (idleMs < 3000) return;
          if (++listRetries > 2) return fail(new Error('No parameters received from the autopilot'));
          load.lastRx = Date.now();
          return requestList();
        }
        if (idleMs < 500) return; // still streaming
        // Stream went quiet with gaps: ask for missing indices a batch at a time.
        idleRounds = n > lastCount ? 0 : idleRounds + 1;
        lastCount = n;
        if (idleRounds > 10) return fail(new Error(`Only received ${n} of ${load.total} parameters`));
        let asked = 0;
        for (let i = 0; i < load.total && asked < 50; i++) {
          if (load.byIndex.has(i)) continue;
          this.link.send('PARAM_REQUEST_READ', { ...this.link.target(), param_index: i, param_id: '' });
          asked++;
        }
        load.lastRx = Date.now() - 250; // next round after ~250 ms unless replies keep arriving
      }, 100);
      const cleanup = () => {
        clearInterval(timer);
        signal.removeEventListener('abort', onAbort);
        if (this.listLoad === load) this.listLoad = undefined;
      };
      const done = () => {
        cleanup();
        resolve([...load.byIndex.entries()].sort((a, b) => a[0] - b[0]).map(([, p]) => p));
      };
      const fail = (e: Error) => {
        cleanup();
        reject(e);
      };
      const onAbort = () => fail(new Error('cancelled'));
      signal.addEventListener('abort', onAbort);
    });
  }

  private onParamValue(m: MavMessage<'PARAM_VALUE'>): void {
    if (!this.link.isFromVehicle(m)) return;
    const d = m.data;
    const existing = this.params.get(d.param_id);
    const p: Param = { name: d.param_id, value: d.param_value, type: d.param_type, defaultValue: existing?.defaultValue };
    const load = this.listLoad;
    if (load) {
      load.total = d.param_count;
      if (d.param_index !== 65535 && !load.byIndex.has(d.param_index)) {
        load.byIndex.set(d.param_index, p);
        load.lastRx = Date.now();
      }
    }
    if (this.status === 'ready' && (!existing || existing.value !== p.value || existing.type !== p.type)) {
      this.params.set(p.name, p);
      this.emit({ kind: 'changed', param: p });
    }
  }

  /**
   * Ask for fresh values of specific parameters (e.g. after a calibration saved new offsets
   * without announcing them). Replies update the cache and emit 'changed'.
   */
  requestRead(names: string[]): void {
    for (const name of names) {
      if (this.params.has(name)) this.link.send('PARAM_REQUEST_READ', { ...this.link.target(), param_id: name, param_index: -1 });
    }
  }

  /**
   * Write one parameter and wait for the autopilot to echo it back.
   * Resolves with the stored value; rejects if it never confirms or stores something else
   * (e.g. the value was out of the range the firmware accepts).
   */
  async set(name: string, value: number, opts: { timeoutMs?: number; retries?: number } = {}): Promise<Param> {
    const p = this.params.get(name);
    if (!p) throw new ParamSetError(`Unknown parameter ${name}`);
    const want = storedValue(p.type, value);
    const timeoutMs = opts.timeoutMs ?? 1000;
    for (let attempt = 0; attempt <= (opts.retries ?? 3); attempt++) {
      const reply = this.link.waitFor('PARAM_VALUE', timeoutMs, (m) => m.data.param_id === name);
      this.link.send('PARAM_SET', { ...this.link.target(), param_id: name, param_value: want, param_type: p.type });
      let echoed: number;
      try {
        echoed = (await reply).data.param_value;
      } catch {
        continue; // no echo: resend
      }
      const updated: Param = { ...p, value: echoed };
      this.params.set(name, updated);
      this.emit({ kind: 'changed', param: updated });
      if (storedValue(p.type, echoed) !== want) {
        throw new ParamSetError(`${name}: autopilot kept ${echoed} instead of ${value}`);
      }
      return updated;
    }
    throw new ParamSetError(`${name}: no confirmation from the autopilot`);
  }
}
