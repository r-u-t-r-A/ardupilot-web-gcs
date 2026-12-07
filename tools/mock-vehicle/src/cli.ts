/**
 * Runs the mock vehicle as a TCP server, like ArduPilot SITL's SERIAL0 on port 5760.
 *   npm run mock -- [port]
 * Then: npm run bridge -- --tcp 127.0.0.1:5760
 *
 * Rebooting into the bootloader (MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN 3) switches the same
 * connection to a simulated ArduPilot bootloader; its REBOOT command boots the vehicle again,
 * like a USB autopilot re-enumerating.
 */
import { createServer, type Socket } from 'node:net';
import { SimVehicle } from './vehicle.ts';
import { SimBootloader } from './bootloader.ts';

const port = Number(process.argv[2] ?? 5760);

function serve(sock: Socket) {
  const send = (b: Uint8Array) => sock.writable && sock.write(b);
  let handler: { receive(b: Uint8Array): void; stop?(): void };
  const boot = () => {
    const v = new SimVehicle({
      send,
      prearmFail: process.env.PREARM_FAIL === '1',
      onReboot: (toBootloader) => (toBootloader ? bootloader() : boot()),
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
