/**
 * Runs the mock vehicle as a TCP server, like ArduPilot SITL's SERIAL0 on port 5760.
 *   npm run mock -- [port]
 * Then: npm run bridge -- --tcp 127.0.0.1:5760
 *
 * With --esp32 <port> it also serves a simulated ESP32 ROM serial loader (already in download
 * mode, since DTR/RTS can't travel over TCP) for flashing tests: one fresh chip per connection.
 *   npm run mock -- 5760 --esp32 5770 [--esp32-chip ESP32-S3]
 *
 * With --plane <port> it also serves a fixed-wing that is already cruising (alerts, plane features).
 *
 * Rebooting into the bootloader (MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN 3) switches the same
 * connection to a simulated ArduPilot bootloader; its REBOOT command boots the vehicle again,
 * like a USB autopilot re-enumerating.
 */
import { createServer, type Socket } from 'node:net';
import { SimVehicle } from './vehicle.ts';
import { SimBootloader } from './bootloader.ts';
import { SimEspRom } from './esp.ts';

const args = process.argv.slice(2);
const opt = (name: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const port = Number(args[0] && !args[0].startsWith('--') ? args[0] : 5760);
const espPort = opt('esp32');
const espChip = (opt('esp32-chip') ?? 'ESP32') as 'ESP32' | 'ESP32-S3';

function serve(sock: Socket, plane = false) {
  const send = (b: Uint8Array) => sock.writable && sock.write(b);
  let handler: { receive(b: Uint8Array): void; stop?(): void };
  const boot = () => {
    const v = new SimVehicle({
      send,
      plane,
      prearmFail: process.env.PREARM_FAIL === '1',
      onReboot: (toBootloader) => (toBootloader ? bootloader() : boot()),
      // In the STM32 ROM bootloader the board is a USB DFU device, not a serial port: silence,
      // then the firmware boots again (as if DFU was left without flashing)
      onRomBootloader: () => {
        handler = { receive: () => undefined };
        console.log('in ROM (DFU) bootloader');
        setTimeout(boot, 3000);
      },
    });
    handler = v;
    v.start();
    console.log('vehicle running');
  };
  const bootloader = () => {
    handler = new SimBootloader({ send, boardId: 1043, flashSize: 2 * 1024 * 1024 - 128 * 1024, eraseMs: 300, onReboot: boot });
    console.log('in bootloader');
  };
  sock.on('data', (d) => handler.receive(new Uint8Array(d.buffer, d.byteOffset, d.length)));
  sock.on('close', () => {
    handler.stop?.();
    console.log('GCS disconnected');
  });
  sock.on('error', () => undefined);
  boot();
}

createServer((sock) => {
  console.log(`GCS connected from ${sock.remoteAddress}:${sock.remotePort}`);
  serve(sock);
}).listen(port, () => console.log(`mock ArduCopter listening on tcp://0.0.0.0:${port}`));

const planePort = opt('plane');
if (planePort) {
  createServer((sock) => serve(sock, true)).listen(Number(planePort), () => console.log(`mock ArduPlane listening on tcp://0.0.0.0:${planePort}`));
}

if (espPort) {
  createServer((sock) => {
    const rom = new SimEspRom({ send: (b) => sock.writable && sock.write(b), chip: espChip, downloadMode: true, strappedForDownload: true });
    sock.on('data', (d) => rom.receive(new Uint8Array(d.buffer, d.byteOffset, d.length)));
    sock.on('error', () => undefined);
    sock.on('close', () => console.log(`ESP32 flasher disconnected (${rom.writes.length} image(s) written)`));
  }).listen(Number(espPort), () => console.log(`mock ${espChip} ROM loader listening on tcp://0.0.0.0:${espPort}`));
}
