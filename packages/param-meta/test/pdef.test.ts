import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { gunzipToText, metaSources, parsePdefXml } from '../src/index.ts';

const xml = readFileSync(new URL('./copter-excerpt.pdef.xml', import.meta.url), 'utf8');

describe('apm.pdef.xml', () => {
  const meta = parsePdefXml(xml);

  it('strips the vehicle prefix and reads basic fields', () => {
    expect(Object.keys(meta).sort()).toEqual([
      'ATC_ACCEL_P_MAX', 'ATC_RAT_RLL_P', 'FORMAT_VERSION', 'FRAME_CLASS', 'INS_ACCOFFS_X', 'PILOT_THR_BHV', 'RTL_ALT', 'SERIAL1_PROTOCOL', 'STAT_BOOTCNT',
    ]);
    expect(meta.ATC_RAT_RLL_P).toMatchObject({
      displayName: 'Roll axis rate controller P gain', user: 'Standard', range: { low: 0.01, high: 0.5 }, increment: 0.005,
    });
  });

  it('reads enum values, bitmasks and flags', () => {
    expect(meta.FRAME_CLASS.values).toContainEqual([1, 'Quad']);
    expect(meta.FRAME_CLASS.rebootRequired).toBe(true);
    expect(meta.SERIAL1_PROTOCOL.values).toContainEqual([-1, 'None']);
    expect(meta.PILOT_THR_BHV.bitmask).toEqual([[0, 'Feedback from mid stick'], [1, 'High throttle cancels landing'], [2, 'Disarm on land detection']]);
    expect(meta.STAT_BOOTCNT.readOnly).toBe(true);
    expect(meta.INS_ACCOFFS_X.calibration).toBe(true);
    expect(meta.PILOT_THR_BHV.description).toContain('"1"'); // entities decoded
  });

  it('picks versioned docs for official releases, latest otherwise', () => {
    const v = { major: 4, minor: 6, patch: 0, type: 'official', gitHash: '', boardVersion: 0, boardId: 0, vendorId: 0, productId: 0, capabilities: 0n } as const;
    expect(metaSources('copter', v).map((s) => s.url)).toEqual([
      'https://autotest.ardupilot.org/Parameters/versioned/Copter/stable-4.6.0/apm.pdef.xml',
      'https://autotest.ardupilot.org/Parameters/ArduCopter/apm.pdef.xml.gz',
    ]);
    expect(metaSources('rover', { ...v, type: 'beta' }).map((s) => s.url)).toEqual([
      'https://autotest.ardupilot.org/Parameters/APMrover2/apm.pdef.xml.gz',
    ]);
    expect(metaSources('unknown')).toEqual([]);
  });

  it('gunzips', async () => {
    const { gzipSync } = await import('node:zlib');
    const gz = gzipSync(Buffer.from(xml));
    expect(await gunzipToText(gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.length))).toBe(xml);
  });
});
