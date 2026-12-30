import type { Transport, TransportEvents } from './transport.ts';

/**
 * Raw MAVLink bytes over a binary WebSocket. Used for SITL / UDP / TCP links via
 * tools/ws-bridge, and works with Mission Planner's own /websocket/raw endpoint.
 */
export class WebSocketTransport implements Transport {
  readonly kind = 'websocket' as const;
  private ws?: WebSocket;
  private closing = false;

  constructor(readonly url: string) {}

  get label(): string {
    return this.url;
  }

  open(events: TransportEvents): Promise<void> {
    this.closing = false;
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      ws.binaryType = 'arraybuffer';
      let opened = false;
      ws.onopen = () => {
        opened = true;
        resolve();
      };
      ws.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) events.data(new Uint8Array(ev.data));
      };
      ws.onclose = (ev) => {
        if (!opened) reject(new Error(`Could not connect to ${this.url}`));
        else events.close(this.closing ? undefined : new Error(`WebSocket closed (${ev.code})`));
      };
      this.ws = ws;
    });
  }

  async write(data: Uint8Array): Promise<void> {
    if (this.ws?.readyState !== WebSocket.OPEN) throw new Error('WebSocket is not open');
    this.ws.send(data);
  }

  busy(): boolean {
    return !!this.ws?.bufferedAmount;
  }

  /** ws-bridge control message (text frame); applied when the bridge relays a serial port. */
  async setSignals(s: { dtr?: boolean; rts?: boolean }): Promise<void> {
    this.control({ t: 'signals', ...s });
  }

  async setBaud(baud: number): Promise<void> {
    this.control({ t: 'baud', baud });
  }

  private control(msg: object) {
    if (this.ws?.readyState !== WebSocket.OPEN) throw new Error('WebSocket is not open');
    this.ws.send(JSON.stringify(msg));
  }

  async close(): Promise<void> {
    this.closing = true;
    this.ws?.close();
  }
}
