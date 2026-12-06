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
}

export const isWebSerialSupported = (): boolean => typeof navigator !== 'undefined' && 'serial' in navigator;
