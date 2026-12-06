/**
 * Relays raw MAVLink bytes between browser WebSocket clients and a UDP/TCP link.
 * Browsers cannot open UDP/TCP sockets; the desktop (Tauri) build does not need this.
 *
 *   npm run bridge                          # UDP listen on 14550 (SITL/MAVProxy --out, telemetry over WiFi)
 *   npm run bridge -- --tcp 127.0.0.1:5760  # connect to SITL's TCP port
 *   npm run bridge -- --udp 14550 --ws 8765
 *
 * Bytes are relayed unparsed; every WebSocket client sees the whole stream. The server binds
 * to localhost only: it gives full control of the vehicle to whoever can connect.
 */
import { createSocket, type RemoteInfo } from 'node:dgram';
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

const clients = new Set<WebSocket>();
const toClients = (data: Uint8Array) => {
  for (const c of clients) if (c.readyState === c.OPEN) c.send(data);
};
let toVehicle: (data: Uint8Array) => void = () => undefined;

if (tcp) {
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
  ws.on('message', (data: Buffer) => toVehicle(new Uint8Array(data)));
  ws.on('close', () => clients.delete(ws));
});
wss.on('listening', () => console.log(`WebSocket on ws://${wsHost}:${wsPort}`));
