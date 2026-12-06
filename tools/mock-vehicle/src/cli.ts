/**
 * Runs the mock vehicle as a TCP server, like ArduPilot SITL's SERIAL0 on port 5760.
 *   npm run mock -- [port]
 * Then: npm run bridge -- --tcp 127.0.0.1:5760
 */
import { createServer } from 'node:net';
import { SimVehicle } from './vehicle.ts';

const port = Number(process.argv[2] ?? 5760);
createServer((sock) => {
  console.log(`GCS connected from ${sock.remoteAddress}:${sock.remotePort}`);
  const v = new SimVehicle({ send: (b) => sock.write(b), prearmFail: process.env.PREARM_FAIL === '1' });
  sock.on('data', (d) => v.receive(new Uint8Array(d.buffer, d.byteOffset, d.length)));
  sock.on('close', () => {
    v.stop();
    console.log('GCS disconnected');
  });
  sock.on('error', () => undefined);
  v.start();
}).listen(port, () => console.log(`mock ArduCopter listening on tcp://0.0.0.0:${port}`));
