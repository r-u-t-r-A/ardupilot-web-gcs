/**
 * Relays raw MAVLink bytes between browser WebSocket clients and a UDP/TCP link.
 * Browsers cannot open UDP/TCP sockets; the desktop (Tauri) build does not need this.
 *
 *   npm run bridge                          # UDP listen on 14550 (SITL/MAVProxy --out, telemetry over WiFi)
 *   npm run bridge -- --tcp 127.0.0.1:5760  # connect to SITL's TCP port
 *   npm run bridge -- --udp 14550 --ws 8765
 *   npm run bridge -- --serial /dev/ttyACM0 [--baud 115200]   # Linux/macOS serial port
 *
 * --serial exists for automated tests against real hardware (browsers' WebSerial permission
 * prompt cannot be scripted) and for browsers without WebSerial.
 *
 * Binary frames are relayed unparsed; every WebSocket client sees the whole stream. Text frames
 * are control messages for --serial (ignored otherwise), used to flash ESP32 boards:
 *   {"t":"signals","dtr":true,"rts":false}   set the modem control lines (needs python3)
 *   {"t":"baud","baud":460800}               change the baud rate
 * The server binds
 * to localhost only: it gives full control of the vehicle to whoever can connect.
 */
import { execFileSync } from 'node:child_process';
import { createSocket, type RemoteInfo } from 'node:dgram';
import { createReadStream, openSync, write } from 'node:fs';
import { Socket } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const wsPort = Number(opt('ws') ?? 8765);
const wsHost = opt('host') ?? '127.0.0.1';
const tcp = opt('tcp');
const udpPort = Number(opt('udp') ?? 14550);
const serial = opt('serial');
const baud = Number(opt('baud') ?? 115200);

const clients = new Set<WebSocket>();
const toClients = (data: Uint8Array) => {
  for (const c of clients) if (c.readyState === c.OPEN) c.send(data);
};
let toVehicle: (data: Uint8Array) => void = () => undefined;
let control: (msg: { t: string; dtr?: boolean; rts?: boolean; baud?: number }) => void = (m) => console.log(`control message ${m.t} ignored (only for --serial)`);

if (serial) {
  // Raw 8N1, no echo, no flow control. USB CDC ignores the baud rate; USB-UART adapters need it.
  // The port disappears when the autopilot reboots (e.g. into its bootloader to be flashed):
  // keep retrying so the browser's WebSocket survives the reboot.
  const flag = process.platform === 'darwin' ? '-f' : '-F';
  let fd: number | undefined;
  const open = () => {
    try {
      execFileSync('stty', [flag, serial, String(baud), 'raw', '-echo', '-echoe', '-echok', '-ixon', '-ixoff', '-crtscts', 'clocal', 'cread', 'cs8', '-cstopb', '-parenb'], { stdio: 'ignore' });
      const f = openSync(serial, 'r+');
      fd = f;
      console.log(`serial ${serial} @ ${baud}`);
      createReadStream('', { fd: f, highWaterMark: 4096 })
        .on('data', (d) => toClients(d as Buffer))
        .on('error', () => undefined)
        .on('close', () => {
          if (fd === f) fd = undefined;
          console.log('serial port closed; waiting for it to come back');
          setTimeout(open, 300);
        });
    } catch {
      setTimeout(open, 300); // not there yet
    }
  };
  open();
  toVehicle = (d) => fd !== undefined && write(fd, d, () => undefined);
  // The tty's settings and modem lines belong to the device, so a second process can change
  // them while we hold it open (Node has no ioctl of its own).
  const SET_LINES = [
    'import fcntl, os, struct, sys, termios',
    'fd = os.open(sys.argv[1], os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)',
    'for bit, v in ((termios.TIOCM_DTR, sys.argv[2]), (termios.TIOCM_RTS, sys.argv[3])):',
    "    if v != '-': fcntl.ioctl(fd, termios.TIOCMBIS if v == '1' else termios.TIOCMBIC, struct.pack('I', bit))",
  ].join('\n');
  const flagOf = (v?: boolean) => (v === undefined ? '-' : v ? '1' : '0');
  control = (m) => {
    try {
      if (m.t === 'signals') execFileSync('python3', ['-c', SET_LINES, serial, flagOf(m.dtr), flagOf(m.rts)], { stdio: 'ignore' });
      if (m.t === 'baud' && m.baud) {
        execFileSync('stty', [flag, serial, String(m.baud)], { stdio: 'ignore' });
        console.log(`serial ${serial} @ ${m.baud}`);
      }
    } catch (e) {
      console.log(`control message ${m.t} failed: ${e instanceof Error ? e.message : e}`);
    }
  };
} else if (tcp) {
  const [host, port] = tcp.split(':');
  const connect = () => {
    const s = new Socket();
    s.connect(Number(port), host, () => console.log(`TCP connected to ${tcp}`));
    s.on('data', (d) => toClients(d));
    s.on('error', (e) => console.log(`TCP error: ${e.message}`));
    s.on('close', () => {
      toVehicle = () => undefined;
      setTimeout(connect, 1000);
    });
    toVehicle = (d) => s.write(d);
  };
  connect();
} else {
  // Reply to whoever last sent us a packet (how MAVProxy/SITL "--out udp:...:14550" works).
  const udp = createSocket('udp4');
  let peer: RemoteInfo | undefined;
  udp.on('message', (msg, rinfo) => {
    if (!peer || peer.address !== rinfo.address || peer.port !== rinfo.port) console.log(`UDP peer ${rinfo.address}:${rinfo.port}`);
    peer = rinfo;
    toClients(msg);
  });
  udp.bind(udpPort, () => console.log(`UDP listening on ${udpPort}`));
  toVehicle = (d) => peer && udp.send(d, peer.port, peer.address);
}

const wss = new WebSocketServer({ port: wsPort, host: wsHost });
wss.on('connection', (ws, req) => {
  clients.add(ws);
  console.log(`browser connected (${req.socket.remoteAddress}), ${clients.size} client(s)`);
  ws.on('message', (data: Buffer, isBinary: boolean) => {
    if (isBinary) return toVehicle(new Uint8Array(data));
    try {
      control(JSON.parse(data.toString('utf8')));
    } catch {
      /* not a control message */
    }
  });
  ws.on('close', () => clients.delete(ws));
});
wss.on('listening', () => console.log(`WebSocket on ws://${wsHost}:${wsPort}`));
