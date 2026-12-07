import { describe, expect, it } from 'vitest';
import {
  BEGIN_FIRMWARE_UPDATE, EXECUTE_OPCODE, FILE_READ, GET_NODE_INFO, LOG_MESSAGE, NODE_STATUS, PARAM_GETSET, RESTART_NODE,
  Reassembler, crc16, decodeId, decodePayload, encodePayload, transferToFrames, type Transfer,
} from '../src/index.ts';
import golden from './golden.json';

/** Map a golden case to its codec, signature and a normaliser from the fixture's JSON form. */
type Spec = { codec: { encode: never; decode: never }; sig: bigint; service: boolean; typeId: number; from(v: any): unknown };
const big = (s: string) => BigInt(s);
const pv = (v: any) => (v.kind === 'int' ? { kind: 'int', value: big(v.value) } : v);
const SPECS: Record<string, Spec> = {
  NodeStatus: { codec: NODE_STATUS.codec as never, sig: NODE_STATUS.signature, service: false, typeId: 341, from: (v) => v },
  LogMessage: { codec: LOG_MESSAGE.codec as never, sig: LOG_MESSAGE.signature, service: false, typeId: 16383, from: (v) => v },
  'GetNodeInfo.req': { codec: GET_NODE_INFO.req as never, sig: GET_NODE_INFO.signature, service: true, typeId: 1, from: (v) => v },
  'GetNodeInfo.res': {
    codec: GET_NODE_INFO.res as never, sig: GET_NODE_INFO.signature, service: true, typeId: 1,
    from: (v) => ({
      ...v,
      software_version: { ...v.software_version, image_crc: big(v.software_version.image_crc) },
      hardware_version: { ...v.hardware_version, unique_id: Uint8Array.from(v.hardware_version.unique_id), certificate_of_authenticity: Uint8Array.from(v.hardware_version.certificate_of_authenticity) },
    }),
  },
  'GetSet.req': { codec: PARAM_GETSET.req as never, sig: PARAM_GETSET.signature, service: true, typeId: 11, from: (v) => ({ ...v, value: pv(v.value) }) },
  'GetSet.res': {
    codec: PARAM_GETSET.res as never, sig: PARAM_GETSET.signature, service: true, typeId: 11,
    from: (v) => ({ ...v, value: pv(v.value), default_value: pv(v.default_value), max_value: pv(v.max_value), min_value: pv(v.min_value) }),
  },
  'ExecuteOpcode.req': { codec: EXECUTE_OPCODE.req as never, sig: EXECUTE_OPCODE.signature, service: true, typeId: 10, from: (v) => ({ ...v, argument: big(v.argument) }) },
  'ExecuteOpcode.res': { codec: EXECUTE_OPCODE.res as never, sig: EXECUTE_OPCODE.signature, service: true, typeId: 10, from: (v) => ({ ...v, argument: big(v.argument) }) },
  'RestartNode.req': { codec: RESTART_NODE.req as never, sig: RESTART_NODE.signature, service: true, typeId: 5, from: (v) => ({ magic_number: big(v.magic_number) }) },
  'BeginFirmwareUpdate.req': { codec: BEGIN_FIRMWARE_UPDATE.req as never, sig: BEGIN_FIRMWARE_UPDATE.signature, service: true, typeId: 40, from: (v) => v },
  'BeginFirmwareUpdate.res': { codec: BEGIN_FIRMWARE_UPDATE.res as never, sig: BEGIN_FIRMWARE_UPDATE.signature, service: true, typeId: 40, from: (v) => v },
  'Read.req': { codec: FILE_READ.req as never, sig: FILE_READ.signature, service: true, typeId: 48, from: (v) => ({ ...v, offset: Number(big(v.offset)) }) },
  'Read.res': { codec: FILE_READ.res as never, sig: FILE_READ.signature, service: true, typeId: 48, from: (v) => ({ ...v, data: Uint8Array.from(v.data) }) },
};

describe('CRC', () => {
  it('is CRC-16-CCITT-FALSE (check value 0x29B1, as Mission Planner TransferCRC.check())', () => {
    expect(crc16(new TextEncoder().encode('123456789'))).toBe(0x29b1);
  });
});

describe('golden vectors from pydronecan', () => {
  for (const g of golden as { name: string; type: string; value: unknown; frames: { id: number; data: number[] }[] }[]) {
    it(g.name, () => {
      const spec = SPECS[g.type];
      const value = spec.from(g.value);
      const h = decodeId(g.frames[0].id);
      const tail = g.frames[0].data.at(-1)!;
      const t: Transfer = { ...h, transferId: tail & 0x1f, payload: encodePayload(spec.codec as never, value as never) };
      // encode: identical frames, byte for byte
      const frames = transferToFrames(t, spec.sig);
      expect(frames.map((f) => ({ id: f.id, data: [...f.data] }))).toEqual(g.frames);
      // decode: reassemble the golden frames and get the value back
      const ra = new Reassembler((service, id) => (service === spec.service && id === spec.typeId ? spec.sig : undefined));
      let got: Transfer | undefined;
      for (const f of g.frames) got = ra.push({ id: f.id, data: Uint8Array.from(f.data) }) ?? got;
      expect(got).toBeDefined();
      expect(decodePayload(spec.codec as never, got!.payload)).toEqual(value);
    });
  }
});

describe('reassembly', () => {
  const g = (golden as { name: string; frames: { id: number; data: number[] }[] }[]).find((x) => x.name === 'Read.res.full')!;
  const frames = g.frames.map((f) => ({ id: f.id, data: Uint8Array.from(f.data) }));
  const ra = () => new Reassembler(() => FILE_READ.signature);

  it('rejects a corrupted multi-frame transfer by CRC', () => {
    const r = ra();
    const bad = frames.map((f, i) => (i === 5 ? { id: f.id, data: f.data.map((b, j) => (j === 2 ? b ^ 1 : b)) } : f));
    expect(bad.map((f) => r.push(f)).filter(Boolean)).toHaveLength(0);
    expect(r.stats.crcErrors).toBe(1);
  });
  it('drops a transfer with a missing frame (toggle mismatch)', () => {
    const r = ra();
    expect(frames.filter((_, i) => i !== 7).map((f) => r.push(f)).filter(Boolean)).toHaveLength(0);
    expect(r.stats.sequenceErrors).toBe(1);
  });
});
