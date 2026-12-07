/// <reference types="w3c-web-usb" />
import { DfuError, parseDfuseLayout, type DfuTransport, type FlashSector } from './dfu.ts';

/** STM32 system-memory (ROM) DFU bootloader. */
export const STM32_DFU = { vendorId: 0x0483, productId: 0xdf11 };

export interface UsbInterfaceInfo {
  number: number;
  alternate: number;
  iInterface: number;
  cls: number;
  subclass: number;
}
export interface ConfigInfo {
  interfaces: UsbInterfaceInfo[];
  /** From the DFU functional descriptor (type 0x21). */
  transferSize?: number;
  dfuVersion?: number;
}

/** Walks a configuration descriptor: interface descriptors (type 4) and the DFU functional descriptor (0x21). */
export function parseConfigDescriptor(b: Uint8Array): ConfigInfo {
  const out: ConfigInfo = { interfaces: [] };
  for (let i = 0; i + 1 < b.length && b[i] > 0; i += b[i]) {
    const len = b[i];
    const type = b[i + 1];
    if (type === 4 && len >= 9) out.interfaces.push({ number: b[i + 2], alternate: b[i + 3], cls: b[i + 5], subclass: b[i + 6], iInterface: b[i + 8] });
    if (type === 0x21 && len >= 7) {
      out.transferSize = b[i + 5] | (b[i + 6] << 8);
      if (len >= 9) out.dfuVersion = b[i + 7] | (b[i + 8] << 8);
    }
  }
  return out;
}

/** A USB string descriptor (UTF-16LE after the 2-byte header). */
export function decodeStringDescriptor(b: Uint8Array): string {
  let s = '';
  for (let i = 2; i + 1 < Math.min(b.length, b[0]); i += 2) s += String.fromCharCode(b[i] | (b[i + 1] << 8));
  return s;
}

/**
 * The DFU interface of a WebUSB device. Picks the alternate setting whose name is the
 * internal flash layout ("@Internal Flash  /0x08000000/..."), reading the interface string
 * descriptor itself when the browser doesn't expose interfaceName.
 */
export class WebUsbDfu implements DfuTransport {
  private iface = 0;
  sectors: FlashSector[] = [];
  transferSize = 2048;
  memoryName = '';

  constructor(readonly device: USBDevice) {}

  static async request(): Promise<WebUsbDfu> {
    return new WebUsbDfu(await navigator.usb.requestDevice({ filters: [STM32_DFU] }));
  }

  /** DFU devices the user already granted. */
  static async granted(): Promise<WebUsbDfu[]> {
    return (await navigator.usb.getDevices()).filter((d) => d.vendorId === STM32_DFU.vendorId && d.productId === STM32_DFU.productId).map((d) => new WebUsbDfu(d));
  }

  get label(): string {
    return `${this.device.productName ?? 'DFU device'}${this.device.serialNumber ? ` (${this.device.serialNumber})` : ''}`;
  }

  async open(): Promise<void> {
    const d = this.device;
    if (!d.opened) await d.open();
    if (!d.configuration) await d.selectConfiguration(1);
    const raw = await this.getDescriptor(2, 0, 1024);
    const cfg = parseConfigDescriptor(raw);
    if (cfg.transferSize) this.transferSize = cfg.transferSize;
    const dfuAlts = cfg.interfaces.filter((x) => x.cls === 0xfe && x.subclass === 0x01);
    if (!dfuAlts.length) throw new DfuError('This USB device has no DFU interface');
    let chosen: UsbInterfaceInfo | undefined;
    for (const alt of dfuAlts) {
      const webName = d.configuration?.interfaces.find((i) => i.interfaceNumber === alt.number)?.alternates.find((a) => a.alternateSetting === alt.alternate)?.interfaceName;
      const name = webName || (alt.iInterface ? decodeStringDescriptor(await this.getDescriptor(3, alt.iInterface, 255, 0x0409)) : '');
      if (/^@Internal Flash/i.test(name)) {
        chosen = alt;
        this.memoryName = name;
        break;
      }
    }
    if (!chosen) throw new DfuError('The DFU device does not offer its internal flash (is this an STM32 in ROM DFU mode?)');
    this.sectors = parseDfuseLayout(this.memoryName).sectors;
    this.iface = chosen.number;
    await d.claimInterface(chosen.number);
    await d.selectAlternateInterface(chosen.number, chosen.alternate);
  }

  private async getDescriptor(type: number, index: number, length: number, langId = 0): Promise<Uint8Array> {
    const r = await this.device.controlTransferIn({ requestType: 'standard', recipient: 'device', request: 6, value: (type << 8) | index, index: langId }, length);
    if (r.status !== 'ok' || !r.data) throw new DfuError(`Reading USB descriptor ${type} failed (${r.status})`);
    return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
  }

  async out(request: number, value: number, data?: Uint8Array): Promise<void> {
    const r = await this.device.controlTransferOut({ requestType: 'class', recipient: 'interface', request, value, index: this.iface }, data ?? new Uint8Array(0));
    if (r.status !== 'ok') throw new DfuError(`USB transfer failed (${r.status})`);
  }

  async in(request: number, value: number, length: number): Promise<Uint8Array> {
    const r = await this.device.controlTransferIn({ requestType: 'class', recipient: 'interface', request, value, index: this.iface }, length);
    if (r.status !== 'ok' || !r.data) throw new DfuError(`USB transfer failed (${r.status})`);
    return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
  }

  async close(): Promise<void> {
    await this.device.close().catch(() => undefined);
  }
}
