import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DataFlashLog, decimate, halfToFloat, summarize } from '../src/index.ts';

const fixture = (f: string) => new URL(`./fixtures/${f}`, import.meta.url);
const bin = new Uint8Array(readFileSync(fixture('copter-sitl.bin')));
// Python's json writes NaN (unset PARM defaults) as a bare token
const expected = JSON.parse(readFileSync(fixture('copter-sitl.expected.json'), 'utf8').replace(/:\s*NaN\b/g, ': "NaN"')) as {
  counts: Record<string, number>;
  first: Record<string, Record<string, unknown>>;
  last: Record<string, Record<string, unknown>>;
};

/** Values must match pymavlink: exactly for integers and strings, to 1e-12 relative for floats. */
function same(got: unknown, want: unknown, path: string) {
  if (want === 'NaN') {
    expect(Number.isNaN(got), path).toBe(true);
  } else if (typeof want === 'number') {
    expect(typeof got, path).toBe('number');
    if (Number.isInteger(want) && Number.isInteger(got)) expect(got, path).toBe(want);
    else expect(Math.abs((got as number) - want), path).toBeLessThanOrEqual(Math.abs(want) * 1e-12 + 1e-15);
  } else if (Array.isArray(want)) {
    (want as unknown[]).forEach((w, i) => same((got as unknown[])[i], w, `${path}[${i}]`));
  } else {
    expect(got, path).toEqual(want);
  }
}

describe('DataFlash log reader against pymavlink (real ArduCopter 4.7 SITL log)', () => {
  const log = new DataFlashLog(bin);

  it('counts every message type like pymavlink', () => {
    const counts = Object.fromEntries(log.types().map((t) => [t.name, t.count]));
    expect(counts).toEqual(expected.counts);
    expect(log.skipped).toBe(0);
  });

  it('decodes every field of the first and last message of each type identically', () => {
    for (const [which, table] of [['first', expected.first], ['last', expected.last]] as const) {
      for (const [name, want] of Object.entries(table)) {
        const got = log.record(name, which === 'first' ? 0 : log.count(name) - 1)!;
        expect(Object.keys(got).sort(), `${which} ${name} columns`).toEqual(Object.keys(want).sort());
        for (const [field, value] of Object.entries(want)) same(got[field], value, `${which} ${name}.${field}`);
      }
    }
  });

  it('reads units and instance columns from FMTU/UNIT', () => {
    const gps = log.byName.get('GPS')!;
    expect(gps.instanceField).toBe('I');
    expect(gps.units![gps.columns.indexOf('Alt')]).toBe('m');
    expect(log.byName.get('BAT')!.instanceField).toBe('Inst');
    expect(log.instances('BAT').length).toBeGreaterThan(0);
  });

  it('extracts a series per instance, in seconds', () => {
    const all = log.series('BARO', 'Press');
    const i0 = log.series('BARO', 'Press', 0);
    expect(all.v.length).toBe(expected.counts.BARO);
    expect(i0.v.length).toBeGreaterThan(0);
    expect(i0.v.length).toBeLessThanOrEqual(all.v.length);
    expect(all.t[0]).toBeCloseTo(Number(expected.first.BARO.TimeUS) / 1e6, 9);
    expect(log.series('NOPE', 'X').v.length).toBe(0);
    expect(log.series('MSG', 'Message').v.length).toBe(0); // strings are not plottable
  });

  it('summarises: firmware, vehicle, modes, messages, parameters, time span', () => {
    const s = summarize(log);
    expect(s.firmware).toBe('ArduCopter V4.7.0-dev (0b96145f)');
    expect(s.vehicle).toBe('copter');
    expect(s.modes[0]).toEqual({ t: 2.474843, mode: 0, reason: 26 });
    expect(s.messages.length).toBe(expected.counts.MSG);
    expect(Object.keys(s.params).length).toBeGreaterThan(1000);
    expect(s.start).toBeLessThan(3);
    expect(s.end).toBeGreaterThan(20);
  });

  it('survives corruption and truncation (resyncs on the next header)', () => {
    const broken = bin.slice(0, bin.length - 7);
    broken.fill(0x55, 40_000, 40_050);
    const log2 = new DataFlashLog(broken);
    expect(log2.skipped).toBeGreaterThan(0);
    expect(log2.count('PARM')).toBeGreaterThan(1300);
  });

  it('half floats', () => {
    expect(halfToFloat(0x3c00)).toBe(1);
    expect(halfToFloat(0xc000)).toBe(-2);
    expect(halfToFloat(0x7bff)).toBe(65504);
    expect(halfToFloat(0x0001)).toBeCloseTo(5.96e-8, 10);
  });
});

describe('decimation', () => {
  it('keeps spikes, time order and the window edges', () => {
    const n = 100_000;
    const t = Float64Array.from({ length: n }, (_, i) => i / 1000);
    const v = Float64Array.from({ length: n }, (_, i) => (i === 54_321 ? 1000 : i === 77_777 ? -1000 : Math.sin(i / 500)));
    const d = decimate({ t, v }, 2000);
    expect(d.t.length).toBeLessThanOrEqual(2000);
    expect(Math.max(...d.v)).toBe(1000);
    expect(Math.min(...d.v)).toBe(-1000);
    for (let i = 1; i < d.t.length; i++) expect(d.t[i]).toBeGreaterThanOrEqual(d.t[i - 1]);
    const w = decimate({ t, v }, 2000, 10, 11); // 1000 points: returned whole, plus one either side
    expect(w.t.length).toBe(1003);
    expect(w.t[0]).toBeLessThan(10);
    expect(w.t.at(-1)).toBeGreaterThan(11);
  });
});
