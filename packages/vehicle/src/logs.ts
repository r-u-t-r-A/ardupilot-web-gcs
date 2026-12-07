import type { GcsLink } from './link.ts';

/** One log on the vehicle (LOG_ENTRY). */
export interface LogEntry {
  id: number;
  size: number;
  /** UTC seconds, 0 when the vehicle had no GPS time when the log started. */
  timeUtc: number;
}

export interface LogProgress {
  done: number;
  total: number;
  /** Bytes per second over the last second or so. */
  rate: number;
}

export class LogError extends Error {}

const BLOCK = 90; // LOG_DATA payload

/**
 * DataFlash log download over MAVLink (LOG_REQUEST_LIST / LOG_ENTRY / LOG_REQUEST_DATA /
 * LOG_DATA / LOG_REQUEST_END), as Mission Planner's GetLog does it: ask for the whole log,
 * note which 90-byte blocks arrive, and when the stream ends or stalls re-request the gaps.
 * ArduPilot pauses logging while a download is open; LOG_REQUEST_END resumes it.
 */
export class LogClient {
  constructor(private readonly link: GcsLink) {}

  async list(timeoutMs = 3000): Promise<LogEntry[]> {
    const entries = new Map<number, LogEntry>();
    let total: number | undefined;
    let last = Date.now();
    const off = this.link.on('LOG_ENTRY', (m) => {
      last = Date.now();
      total = m.data.num_logs;
      if (m.data.num_logs > 0 && m.data.id > 0) entries.set(m.data.id, { id: m.data.id, size: m.data.size, timeUtc: m.data.time_utc });
    });
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        // first ask for everything, then only for the ids that went missing
        const missing = total === undefined ? [] : this.missingIds(entries, total);
        if (total !== undefined && !missing.length) break;
        if (total === undefined) this.link.send('LOG_REQUEST_LIST', { ...this.link.target(), start: 0, end: 0xffff });
        else for (const id of missing) this.link.send('LOG_REQUEST_LIST', { ...this.link.target(), start: id, end: id });
        last = Date.now();
        while (Date.now() - last < (total === undefined ? timeoutMs : 700)) {
          if (total !== undefined && entries.size >= total) break;
          await new Promise((r) => setTimeout(r, 50));
        }
      }
    } finally {
      off();
    }
    if (total === undefined) throw new LogError('The vehicle did not answer the log list request');
    return [...entries.values()].sort((a, b) => a.id - b.id);
  }

  /** ArduPilot numbers logs 1..n but n can be less than the highest id after erases: ask for what's absent. */
  private missingIds(entries: Map<number, LogEntry>, total: number): number[] {
    if (entries.size >= total) return [];
    const ids = [...entries.keys()];
    const max = Math.max(total, ...ids);
    return Array.from({ length: max }, (_, i) => i + 1).filter((id) => !entries.has(id)).slice(0, 50);
  }

  /** Download one log. Resolves with its bytes; rejects on abort or when the vehicle stops answering. */
  download(entry: LogEntry, onProgress?: (p: LogProgress) => void, signal?: AbortSignal): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      let size = entry.size;
      let blocks = Math.ceil(size / BLOCK);
      let have = new Uint8Array(blocks);
      let buf = new Uint8Array(size);
      let got = 0;
      let lastData = Date.now();
      let lastRequest = Date.now();
      let requests = 0;
      /** Last block of the range asked for: when it arrives the vehicle is done with that request. */
      let rangeEnd = Infinity;
      /** Round trip from a request to its first data, smoothed: sets how long a stall must last. */
      let rtt = 300;
      let awaitingFirst = false;
      let rateBytes = 0;
      let rateT = Date.now();
      let rate = 0;
      const request = (ofs: number, count: number) => {
        requests++;
        lastRequest = Date.now();
        awaitingFirst = true;
        rangeEnd = count === 0xffffffff ? blocks - 1 : Math.min(blocks - 1, Math.floor((ofs + count - 1) / BLOCK));
        this.link.send('LOG_REQUEST_DATA', { ...this.link.target(), id: entry.id, ofs, count });
      };
      /** Ask for the first missing range: from the first gap up to the next block we already have. */
      const requestGap = () => {
        const a = have.indexOf(0);
        if (a < 0) return;
        let b = a;
        while (b < blocks && !have[b]) b++;
        request(a * BLOCK, (b - a) * BLOCK);
      };
      const finish = (err?: Error) => {
        clearInterval(timer);
        off();
        signal?.removeEventListener('abort', onAbort);
        this.link.send('LOG_REQUEST_END', this.link.target());
        if (err) reject(err);
        else resolve(buf);
      };
      const onAbort = () => finish(new LogError('Download cancelled'));
      signal?.addEventListener('abort', onAbort);
      const shrink = (newSize: number) => {
        // the log was shorter than LOG_ENTRY said (still being written when listed)
        size = newSize;
        blocks = Math.ceil(size / BLOCK);
        have = have.slice(0, blocks);
        buf = buf.slice(0, size);
        got = have.reduce((n, h, i) => n + (h ? Math.min(BLOCK, size - i * BLOCK) : 0), 0);
      };
      const off = this.link.on('LOG_DATA', (m) => {
        const d = m.data;
        if (d.id !== entry.id) return;
        lastData = Date.now();
        if (awaitingFirst) {
          awaitingFirst = false;
          rtt = rtt * 0.7 + (lastData - lastRequest) * 0.3;
        }
        if (d.count < BLOCK && d.ofs + d.count < size) shrink(d.ofs + d.count);
        if (d.ofs % BLOCK !== 0 || d.ofs >= size) return;
        const b = d.ofs / BLOCK;
        if (!have[b]) {
          const n = Math.min(d.count, size - d.ofs);
          buf.set(d.data.subarray(0, n), d.ofs);
          have[b] = 1;
          got += n;
          rateBytes += n;
        }
        const now = Date.now();
        if (now - rateT >= 1000) {
          rate = (rateBytes * 1000) / (now - rateT);
          rateBytes = 0;
          rateT = now;
        }
        onProgress?.({ done: got, total: size, rate });
        if (got >= size) return finish();
        // the vehicle finished what we asked for: go straight on with the next gap
        if (b >= rangeEnd || d.count < BLOCK) requestGap();
      });
      const timer = setInterval(() => {
        if (got >= size) return finish();
        const idle = Date.now() - Math.max(lastData, lastRequest);
        if (idle < Math.min(1000, Math.max(150, rtt * 3))) return;
        if (Date.now() - lastData > 10_000 && requests > 8) return finish(new LogError(`The vehicle stopped sending (${got} of ${size} bytes)`));
        requestGap(); // stalled (the last packets of a range were lost)
      }, 100);
      if (size === 0) return finish();
      request(0, 0xffffffff);
    });
  }

  /** Erase every log on the vehicle (LOG_ERASE has no reply: list again to see the result). */
  erase(): void {
    this.link.send('LOG_ERASE', this.link.target());
  }
}
