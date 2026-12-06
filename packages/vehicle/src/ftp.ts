/**
 * MAVLink FTP client (read side). Protocol: https://mavlink.io/en/services/ftp.html
 * Reference implementation: Mission Planner ExtLibs/ArduPilot/Mavlink/MAVFtp.cs.
 */

export enum FtpOp {
  None = 0, TerminateSession = 1, ResetSessions = 2, ListDirectory = 3, OpenFileRO = 4, ReadFile = 5,
  CreateFile = 6, WriteFile = 7, RemoveFile = 8, CreateDirectory = 9, RemoveDirectory = 10, OpenFileWO = 11,
  TruncateFile = 12, Rename = 13, CalcFileCRC32 = 14, BurstReadFile = 15,
  Ack = 128, Nak = 129,
}

export enum FtpErr {
  None = 0, Fail = 1, FailErrno = 2, InvalidDataSize = 3, InvalidSession = 4, NoSessionsAvailable = 5,
  EOF = 6, UnknownCommand = 7, FileExists = 8, FileProtected = 9, FileNotFound = 10,
}

export const FTP_PAYLOAD_LEN = 251;
export const FTP_HEADER_LEN = 12;
export const FTP_MAX_DATA = FTP_PAYLOAD_LEN - FTP_HEADER_LEN; // 239

export interface FtpPacket {
  seq: number;
  session: number;
  opcode: FtpOp;
  /** Bytes of data, or for read requests the number of bytes wanted. */
  size: number;
  reqOpcode: FtpOp;
  burstComplete: number;
  offset: number;
  data: Uint8Array;
}

export function encodeFtp(p: Partial<FtpPacket>): Uint8Array {
  const buf = new Uint8Array(FTP_PAYLOAD_LEN);
  const dv = new DataView(buf.buffer);
  const data = p.data ?? new Uint8Array(0);
  dv.setUint16(0, p.seq ?? 0, true);
  buf[2] = p.session ?? 0;
  buf[3] = p.opcode ?? 0;
  buf[4] = p.size ?? data.length;
  buf[5] = p.reqOpcode ?? 0;
  buf[6] = p.burstComplete ?? 0;
  dv.setUint32(8, p.offset ?? 0, true);
  buf.set(data.subarray(0, FTP_MAX_DATA), FTP_HEADER_LEN);
  return buf;
}

export function decodeFtp(payload: Uint8Array): FtpPacket {
  const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const size = payload[4];
  return {
    seq: dv.getUint16(0, true),
    session: payload[2],
    opcode: payload[3],
    size,
    reqOpcode: payload[5],
    burstComplete: payload[6],
    offset: dv.getUint32(8, true),
    data: payload.slice(FTP_HEADER_LEN, FTP_HEADER_LEN + Math.min(size, FTP_MAX_DATA)),
  };
}

export class FtpError extends Error {
  constructor(
    message: string,
    readonly code?: FtpErr,
  ) {
    super(message);
  }
}

/** What the FTP client needs from the link: send a FILE_TRANSFER_PROTOCOL payload, receive them. */
export interface FtpChannel {
  send(payload: Uint8Array): void;
  /** Subscribe to FILE_TRANSFER_PROTOCOL payloads from the target vehicle. */
  subscribe(cb: (payload: Uint8Array) => void): () => void;
}

export interface ReadOptions {
  /** Bytes per packet requested (Mission Planner uses 110 for params, 80 for slow radios). */
  chunkSize?: number;
  /** Silence after which the current request is re-sent. */
  timeoutMs?: number;
  /** Re-sends without any progress before giving up. */
  retries?: number;
  onProgress?(received: number, sizeHint: number): void;
  signal?: AbortSignal;
}

/** Sorted, merged list of received [start, end) byte ranges. */
class Ranges {
  list: [number, number][] = [];
  add(s: number, e: number): void {
    if (e <= s) return;
    this.list.push([s, e]);
    this.list.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const r of this.list) {
      const last = merged.at(-1);
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else merged.push([r[0], r[1]]);
    }
    this.list = merged;
  }
  /** First byte offset not yet received. */
  firstGap(): number {
    return this.list[0]?.[0] === 0 ? this.list[0][1] : 0;
  }
  /** Missing [start, end) ranges below `limit`. */
  holes(limit: number): [number, number][] {
    const out: [number, number][] = [];
    let pos = 0;
    for (const [s, e] of this.list) {
      if (s >= limit) break;
      if (s > pos) out.push([pos, s]);
      pos = e;
    }
    if (pos < limit && Number.isFinite(limit)) out.push([pos, limit]);
    return out;
  }
  get maxEnd(): number {
    return this.list.at(-1)?.[1] ?? 0;
  }
  get total(): number {
    return this.list.reduce((n, [s, e]) => n + e - s, 0);
  }
}

export class FtpClient {
  private seq = 0;

  constructor(private readonly ch: FtpChannel) {}

  /** Send one request and wait for its ACK/NAK (matched by request opcode and sequence). */
  private async request(req: Partial<FtpPacket>, timeoutMs = 1000, retries = 3): Promise<FtpPacket> {
    const seq = (this.seq = (this.seq + 1) & 0xffff);
    const payload = encodeFtp({ ...req, seq });
    return new Promise((resolve, reject) => {
      let tries = 0;
      let timer: ReturnType<typeof setTimeout>;
      const off = this.ch.subscribe((raw) => {
        const r = decodeFtp(raw);
        if (r.reqOpcode !== req.opcode || r.seq !== ((seq + 1) & 0xffff)) return;
        clearTimeout(timer);
        off();
        resolve(r);
      });
      const send = () => {
        if (tries++ > retries) {
          off();
          reject(new FtpError(`MAVFTP: no reply to ${FtpOp[req.opcode ?? 0]}`));
          return;
        }
        timer = setTimeout(send, timeoutMs);
        this.ch.send(payload);
      };
      send();
    });
  }

  private static nakError(r: FtpPacket, what: string): FtpError {
    const code = r.data[0] as FtpErr;
    return new FtpError(`MAVFTP ${what}: ${FtpErr[code] ?? code}`, code);
  }

  async resetSessions(): Promise<void> {
    await this.request({ opcode: FtpOp.ResetSessions });
  }

  /** Read a whole file. Uses burst reads, then single reads to fill any gaps. */
  async readFile(path: string, opts: ReadOptions = {}): Promise<Uint8Array> {
    const chunk = Math.min(opts.chunkSize ?? 110, FTP_MAX_DATA);
    const pathBytes = new TextEncoder().encode(path);

    let open = await this.request({ opcode: FtpOp.OpenFileRO, data: pathBytes });
    if (open.opcode === FtpOp.Nak && open.data[0] === FtpErr.NoSessionsAvailable) {
      await this.resetSessions(); // a previous transfer was abandoned without closing its session
      open = await this.request({ opcode: FtpOp.OpenFileRO, data: pathBytes });
    }
    if (open.opcode !== FtpOp.Ack) throw FtpClient.nakError(open, `open ${path}`);
    const session = open.session;
    const sizeHint = open.data.length >= 4 ? new DataView(open.data.buffer, open.data.byteOffset).getUint32(0, true) : 0;

    try {
      return await this.transfer(session, chunk, sizeHint, opts);
    } finally {
      // Best effort: free the session even if the transfer failed.
      void this.request({ opcode: FtpOp.TerminateSession, session }, 500, 1).catch(() => undefined);
    }
  }

  private transfer(session: number, chunk: number, sizeHint: number, opts: ReadOptions): Promise<Uint8Array> {
    const timeoutMs = opts.timeoutMs ?? 1000;
    const retries = opts.retries ?? 5;
    /** Single reads in flight at once; ArduPilot queues a handful of FTP requests. */
    const MAX_INFLIGHT = 4;
    let buf = new Uint8Array(Math.max(sizeHint, chunk));
    const got = new Ranges();
    /** Definitive end of file, once known. */
    let end = Infinity;
    let mode: FtpOp.BurstReadFile | FtpOp.ReadFile = FtpOp.BurstReadFile;
    /** Offsets of outstanding single reads, in the order sent (Map keeps insertion order). */
    const inflight = new Map<number, true>();

    return new Promise((resolve, reject) => {
      let stalls = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let finished = false;

      const finish = (err?: Error) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        off();
        opts.signal?.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve(buf.slice(0, end));
      };
      const onAbort = () => finish(new FtpError('MAVFTP transfer cancelled'));
      opts.signal?.addEventListener('abort', onAbort);

      const armTimer = () => {
        clearTimeout(timer);
        timer = setTimeout(onTimeout, timeoutMs);
      };
      const sendRaw = (req: Partial<FtpPacket>) => {
        this.seq = (this.seq + 1) & 0xffff;
        armTimer();
        this.ch.send(encodeFtp({ ...req, seq: this.seq }));
      };
      const sendBurst = (offset: number) => sendRaw({ opcode: FtpOp.BurstReadFile, session, offset, size: chunk });
      const sendRead = (offset: number) => {
        inflight.delete(offset); // re-insert at the end: order = send order
        inflight.set(offset, true);
        sendRaw({ opcode: FtpOp.ReadFile, session, offset, size: chunk });
      };

      const onTimeout = () => {
        if (++stalls > retries) return finish(new FtpError('MAVFTP: transfer stalled'));
        // Burst: continue from the furthest byte received (the lost packet may have been the
        // one flagged burst_complete); holes are filled by single reads afterwards.
        if (mode === FtpOp.BurstReadFile) return sendBurst(got.maxEnd);
        if (inflight.size) [...inflight.keys()].forEach(sendRead);
        else next();
      };

      /** Ask for what is still missing; completes when [0, end) is fully received. */
      const next = () => {
        if (got.firstGap() >= end) return finish();
        mode = FtpOp.ReadFile;
        if (inflight.size) return; // wait for this round
        // Holes below the furthest byte received certainly exist: fetch several at once.
        const offsets: number[] = [];
        for (const [s, e] of got.holes(Math.min(got.maxEnd, end))) {
          for (let o = s; o < e && offsets.length < MAX_INFLIGHT; o += chunk) offsets.push(o);
        }
        if (offsets.length) offsets.forEach(sendRead);
        // Past the furthest byte the file may have ended: read one at a time so EOF is unambiguous.
        else sendRead(got.maxEnd);
      };

      const off = this.ch.subscribe((raw) => {
        const r = decodeFtp(raw);
        if (r.session !== session || (r.reqOpcode !== FtpOp.BurstReadFile && r.reqOpcode !== FtpOp.ReadFile)) return;
        if (r.reqOpcode !== mode) return; // stale burst packets after switching to single reads
        armTimer();

        if (r.opcode === FtpOp.Nak) {
          if (r.data[0] !== FtpErr.EOF) return finish(FtpClient.nakError(r, 'read'));
          if (r.reqOpcode === FtpOp.ReadFile) {
            // Only tail reads can hit EOF, and those are sent one at a time: the offset is exact.
            if (inflight.size === 1) end = Math.min(end, [...inflight.keys()][0]);
            inflight.clear();
          }
          // After a burst EOF only means "the burst reached the end"; the tail may have been
          // lost, so the end is confirmed with single reads.
          return next();
        }
        if (r.opcode !== FtpOp.Ack) return;

        stalls = 0;
        const s = r.offset;
        const e = s + r.data.length;
        if (e > buf.length) {
          const nb = new Uint8Array(Math.max(e, buf.length * 2));
          nb.set(buf);
          buf = nb;
        }
        buf.set(r.data, s);
        got.add(s, e);
        if (r.data.length < chunk) end = Math.min(end, e); // a short read is the last one
        opts.onProgress?.(got.total, sizeHint);

        if (got.firstGap() >= end) return finish();
        if (mode === FtpOp.ReadFile) {
          // ArduPilot answers requests in order: reads sent before this one that are still
          // unanswered were lost. Re-send them now rather than waiting for the timeout.
          const lost: number[] = [];
          for (const o of inflight.keys()) {
            if (o === s) break;
            lost.push(o);
          }
          inflight.delete(s);
          lost.forEach(sendRead);
          return next();
        }
        if (end !== Infinity) return next();
        if (r.burstComplete) sendBurst(got.maxEnd);
      });

      sendBurst(0);
    });
  }
}
