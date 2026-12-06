import { describe, expect, it } from 'vitest';
import { MavlinkParser, MavlinkSerializer, MESSAGES, MESSAGE_IDS, MAV_TYPE, MAV_AUTOPILOT, x25crc } from '../src/index.ts';

const ser = () => new MavlinkSerializer(1, 1);

describe('crc', () => {
  it('matches the CRC-16/MCRF4XX check value', () => {
    expect(x25crc(new TextEncoder().encode('123456789'))).toBe(0x6f91);
  });
  it('generated CRC_EXTRA matches the MAVLink spec for well-known messages', () => {
    expect(MESSAGES[MESSAGE_IDS.HEARTBEAT].crcExtra).toBe(50);
    expect(MESSAGES[MESSAGE_IDS.ATTITUDE].crcExtra).toBe(39);
    expect(MESSAGES[MESSAGE_IDS.PARAM_VALUE].crcExtra).toBe(220);
    expect(MESSAGES[MESSAGE_IDS.COMMAND_LONG].crcExtra).toBe(152);
    expect(MESSAGES[MESSAGE_IDS.FILE_TRANSFER_PROTOCOL].crcExtra).toBe(84);
  });
});

describe('serializer/parser round trip', () => {
  it('HEARTBEAT v2, fills mavlink_version', () => {
    const frame = ser().encode('HEARTBEAT', {
      type: MAV_TYPE.MAV_TYPE_QUADROTOR, autopilot: MAV_AUTOPILOT.MAV_AUTOPILOT_ARDUPILOTMEGA,
      base_mode: 81, custom_mode: 5, system_status: 3,
    });
    expect(frame[0]).toBe(0xfd);
    const [msg] = new MavlinkParser().push(frame);
    expect(msg.name).toBe('HEARTBEAT');
    expect(msg.sysid).toBe(1);
    if (msg.name !== 'HEARTBEAT') throw new Error();
    expect(msg.data).toEqual({ custom_mode: 5, type: 2, autopilot: 3, base_mode: 81, system_status: 3, mavlink_version: 3 });
  });

  it('truncates trailing zeros in v2 and zero-extends on decode', () => {
    const frame = ser().encode('COMMAND_LONG', { command: 400, param1: 0, target_system: 1, target_component: 1 });
    const full = MESSAGES[MESSAGE_IDS.COMMAND_LONG].length;
    expect(frame[1]).toBeLessThan(full);
    const [msg] = new MavlinkParser().push(frame);
    if (msg.name !== 'COMMAND_LONG') throw new Error();
    expect(msg.data.command).toBe(400);
    expect(msg.data.param7).toBe(0);
    expect(msg.data.confirmation).toBe(0);
  });

  it('strings, uint8 arrays, int64 and extension fields', () => {
    const p = new MavlinkParser();
    const s = ser();
    const [pv] = p.push(s.encode('PARAM_VALUE', { param_id: 'ARMING_CHECK', param_value: 1.5, param_type: 9, param_count: 1200, param_index: 7 }));
    if (pv.name !== 'PARAM_VALUE') throw new Error();
    expect(pv.data.param_id).toBe('ARMING_CHECK');
    expect(pv.data.param_value).toBeCloseTo(1.5);

    // 16-char param ids have no NUL terminator on the wire
    const [pv16] = p.push(s.encode('PARAM_VALUE', { param_id: 'ABCDEFGHIJKLMNOP' }));
    if (pv16.name !== 'PARAM_VALUE') throw new Error();
    expect(pv16.data.param_id).toBe('ABCDEFGHIJKLMNOP');

    const payload = Uint8Array.from({ length: 251 }, (_, i) => i & 0xff);
    const [ftp] = p.push(s.encode('FILE_TRANSFER_PROTOCOL', { target_system: 1, payload }));
    if (ftp.name !== 'FILE_TRANSFER_PROTOCOL') throw new Error();
    expect(ftp.data.payload).toEqual(payload);

    const [sys] = p.push(s.encode('SYSTEM_TIME', { time_unix_usec: 1_700_000_000_123_456n, time_boot_ms: 42 }));
    if (sys.name !== 'SYSTEM_TIME') throw new Error();
    expect(sys.data.time_unix_usec).toBe(1_700_000_000_123_456n);

    // STATUSTEXT.id is an extension field
    const [st] = p.push(s.encode('STATUSTEXT', { severity: 4, text: 'PreArm: test', id: 9, chunk_seq: 1 }));
    if (st.name !== 'STATUSTEXT') throw new Error();
    expect(st.data).toMatchObject({ severity: 4, text: 'PreArm: test', id: 9, chunk_seq: 1 });
  });

  it('MAVLink v1 frames', () => {
    const frame = ser().encode('ATTITUDE', { roll: 0.1, pitch: -0.2, yaw: 3 }, { version: 1 });
    expect(frame[0]).toBe(0xfe);
    expect(frame.length).toBe(6 + 28 + 2);
    const [msg] = new MavlinkParser().push(frame);
    expect(msg.version).toBe(1);
    if (msg.name !== 'ATTITUDE') throw new Error();
    expect(msg.data.pitch).toBeCloseTo(-0.2);
  });

  it('rejects v1 for msgid > 255', () => {
    expect(() => ser().encode('STORAGE_INFORMATION', {}, { version: 1 })).toThrow();
  });

  it('sequence numbers increment and wrap', () => {
    const s = ser();
    const p = new MavlinkParser();
    const seqs: number[] = [];
    for (let i = 0; i < 258; i++) seqs.push(p.push(s.encode('HEARTBEAT', {}))[0].seq);
    expect(seqs.slice(254, 258)).toEqual([254, 255, 0, 1]);
  });
});

describe('parser robustness', () => {
  const s = ser();
  const hb = () => s.encode('HEARTBEAT', { type: 2 });

  it('reassembles frames split byte-by-byte', () => {
    const stream = new Uint8Array([...hb(), ...hb(), ...hb()]);
    const p = new MavlinkParser();
    let n = 0;
    for (const byte of stream) n += p.push(Uint8Array.of(byte)).length;
    expect(n).toBe(3);
  });

  it('skips garbage and resyncs after a corrupt frame', () => {
    const bad = hb();
    bad[12] ^= 0xff; // corrupt payload -> CRC error
    const stream = new Uint8Array([0x00, 0x55, ...bad, ...hb(), 0x13, ...hb()]);
    const p = new MavlinkParser();
    expect(p.push(stream).length).toBe(2);
    expect(p.stats.crcErrors).toBe(1);
  });

  it('a false start marker with a large length only delays, never loses, later frames', () => {
    const p = new MavlinkParser();
    // 0xfd 0xfd... => looks like a v2 frame with len 253; parser must wait for 265 bytes
    let got = p.push(new Uint8Array([0xfd, ...hb(), ...hb()])).length;
    for (let i = 0; i < 20; i++) got += p.push(hb()).length; // live link keeps streaming
    expect(got).toBe(22);
  });

  it('accepts signed frames (signature not yet verified)', () => {
    const f = hb();
    const signed = new Uint8Array(f.length + 13);
    signed.set(f);
    signed[2] = 0x01; // incompat flag: signed. CRC covers header, so recompute
    const { crc } = recrc(signed, f.length - 2, MESSAGES[0].crcExtra);
    signed[f.length - 2] = crc & 0xff;
    signed[f.length - 1] = crc >> 8;
    const [msg] = new MavlinkParser().push(signed);
    expect(msg.signed).toBe(true);
  });

  it('handles large bursts that grow the buffer', () => {
    const one = hb();
    const big = new Uint8Array(one.length * 2000);
    for (let i = 0; i < 2000; i++) big.set(one, i * one.length);
    expect(new MavlinkParser().push(big).length).toBe(2000);
  });
});

function recrc(frame: Uint8Array, crcOffset: number, extra: number) {
  let crc = x25crc(frame, 0xffff, 1, crcOffset);
  crc = x25crc(Uint8Array.of(extra), crc);
  return { crc };
}
