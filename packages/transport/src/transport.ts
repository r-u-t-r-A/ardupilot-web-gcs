/**
 * Byte transport, modelled on Mission Planner's ICommsSerial. Everything above this
 * (MAVLink parsing, vehicle logic) is transport-agnostic.
 *
 * Implementations live on the main thread (WebSerial/WebUSB/Tauri APIs are not
 * available in workers everywhere); received bytes are forwarded to the link worker.
 */
export interface TransportEvents {
  data(chunk: Uint8Array): void;
  /** Called once when the link goes away, whether by close() or by the device/peer. */
  close(error?: Error): void;
}

export interface Transport {
  readonly kind: 'serial' | 'websocket';
  /** Human-readable description, e.g. "USB 1209:5741" or "ws://localhost:8765". */
  readonly label: string;
  open(events: TransportEvents): Promise<void>;
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  /** Earlier writes are still waiting to go out, where write() resolving doesn't tell. */
  busy?(): boolean;
  /** Serial control lines (true = asserted), e.g. to reset an ESP32 into its ROM loader. */
  setSignals?(s: { dtr?: boolean; rts?: boolean }): Promise<void>;
  /** Change the baud rate of an open link (serial only; ignored where there is no baud rate). */
  setBaud?(baud: number): Promise<void>;
}

export const isWebSerialSupported = (): boolean => typeof navigator !== 'undefined' && 'serial' in navigator;
