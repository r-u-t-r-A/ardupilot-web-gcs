import { FIELD_TYPES } from '@gcs/dflog';

/**
 * Writes ArduPilot DataFlash (.bin) logs the way AP_Logger does: FMT messages first, then
 * UNIT/FMTU so tools know units and instance columns, then data. Used by the mock vehicle to
 * serve logs over the MAVLink log protocol.
 */
interface Def {
  type: number;
  name: string;
  format: string;
  columns: string[];
  length: number;
  units: string;
}

export class DataFlashWriter {
  private parts: Uint8Array[] = [];
  private defs = new Map<string, Def>();
  private nextType = 129;
  size = 0;

  constructor() {
    this.emit(0x80, this.fmtBody(0x80, 89, 'FMT', 'BBnNZ', 'Type,Length,Name,Format,Columns'));
  }

  private fmtBody(type: number, length: number, name: string, format: string, columns: string) {
    const b = new Uint8Array(86);
    b[0] = type;
    b[1] = length;
    this.putText(b, 2, name, 4);
    this.putText(b, 6, format, 16);
    this.putText(b, 22, columns, 64);
    return b;
  }

  private putText(b: Uint8Array, at: number, s: string, n: number) {
    for (let i = 0; i < Math.min(n, s.length); i++) b[at + i] = s.charCodeAt(i);
  }

  private emit(type: number, body: Uint8Array) {
    const m = new Uint8Array(3 + body.length);
    m[0] = 0xa3;
    m[1] = 0x95;
    m[2] = type;
    m.set(body, 3);
    this.parts.push(m);
    this.size += m.length;
  }

  /** Define a message type. units: one char per column ('-' none, '#' instance, else a UNIT id). */
  define(name: string, format: string, columns: string, units?: string): void {
    const length = 3 + [...format].reduce((n, c) => n + FIELD_TYPES[c][0], 0);
    const def: Def = { type: this.nextType++, name, format, columns: columns.split(','), length, units: units ?? '-'.repeat(format.length) };
    this.defs.set(name, def);
    this.emit(0x80, this.fmtBody(def.type, length, name, format, columns));
  }

  /** UNIT and FMTU messages for everything defined so far (call after define()s, before data). */
  writeUnits(units: Record<string, string>): void {
    this.define('UNIT', 'QbZ', 'TimeUS,Id,Label');
    this.define('FMTU', 'QBNN', 'TimeUS,FmtType,UnitIds,MultIds');
    for (const [id, label] of Object.entries(units)) this.write('UNIT', [0, id.charCodeAt(0), label]);
    for (const d of this.defs.values()) if (d.name !== 'UNIT' && d.name !== 'FMTU') this.write('FMTU', [0, d.type, d.units, '-'.repeat(d.format.length)]);
  }

  write(name: string, values: (number | string)[]): void {
    const d = this.defs.get(name);
    if (!d) throw new Error(`undefined message ${name}`);
    const b = new Uint8Array(d.length - 3);
    const dv = new DataView(b.buffer);
    let o = 0;
    [...d.format].forEach((c, i) => {
      const v = values[i];
      const n = typeof v === 'number' ? v : 0;
      switch (c) {
        case 'b': dv.setInt8(o, n); break;
        case 'B': case 'M': dv.setUint8(o, n); break;
        case 'h': dv.setInt16(o, n, true); break;
        case 'H': dv.setUint16(o, n, true); break;
        case 'c': dv.setInt16(o, Math.round(n * 100), true); break;
        case 'C': dv.setUint16(o, Math.round(n * 100), true); break;
        case 'i': dv.setInt32(o, n, true); break;
        case 'I': dv.setUint32(o, n, true); break;
        case 'e': dv.setInt32(o, Math.round(n * 100), true); break;
        case 'E': dv.setUint32(o, Math.round(n * 100), true); break;
        case 'L': dv.setInt32(o, Math.round(n * 1e7), true); break;
        case 'f': dv.setFloat32(o, n, true); break;
        case 'd': dv.setFloat64(o, n, true); break;
        case 'q': dv.setBigInt64(o, BigInt(Math.round(n)), true); break;
        case 'Q': dv.setBigUint64(o, BigInt(Math.round(n)), true); break;
        case 'n': case 'N': case 'Z': this.putText(b, o, String(v ?? ''), FIELD_TYPES[c][0]); break;
        default: throw new Error(`unsupported format ${c}`);
      }
      o += FIELD_TYPES[c][0];
    });
    this.emit(d.type, b);
  }

  bytes(): Uint8Array {
    const out = new Uint8Array(this.size);
    let o = 0;
    for (const p of this.parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
}

/**
 * A plausible flight: boot, GPS lock, arm in STABILIZE, take off in ALT_HOLD, a LOITER circle,
 * RTL, land, disarm. Deterministic for a given seed.
 */
export function demoFlightLog(seconds = 120, seed = 1, home = { lat: -35.363262, lng: 149.165237, alt: 584 }): Uint8Array {
  const w = new DataFlashWriter();
  w.define('PARM', 'QNff', 'TimeUS,Name,Value,Default', '#---');
  w.define('MSG', 'QZ', 'TimeUS,Message', '--');
  w.define('MODE', 'QMBB', 'TimeUS,Mode,ModeNum,Rsn', '----');
  w.define('EV', 'QB', 'TimeUS,Id', '--');
  w.define('ERR', 'QBB', 'TimeUS,Subsys,ECode', '---');
  w.define('ATT', 'QffffffB', 'TimeUS,DesRoll,Roll,DesPitch,Pitch,DesYaw,Yaw,AEKF', 'sddddhh-');
  w.define('GPS', 'QBBIHBcLLeffffB', 'TimeUS,I,Status,GMS,GWk,NSats,HDop,Lat,Lng,Alt,Spd,GCrs,VZ,Yaw,U', 's#----DUUmnhnh-');
  w.define('BAT', 'QBfffffcbBBB', 'TimeUS,Inst,Volt,VoltR,Curr,CurrTot,EnrgTot,Temp,Res,RemPct,H,SH', 's#vvAaXOw%--');
  w.define('VIBE', 'QBfffI', 'TimeUS,IMU,VibeX,VibeY,VibeZ,Clip', 's#----');
  w.define('CTUN', 'Qffffffhh', 'TimeUS,ThI,ABst,ThO,ThH,DAlt,Alt,DCRt,CRt', 's----mmnn');
  w.define('RCOU', 'QHHHH', 'TimeUS,C1,C2,C3,C4', 'sYYYY');
  w.writeUnits({ s: 's', d: 'deg', h: 'degheading', D: 'deglatitude', U: 'deglongitude', m: 'm', n: 'm/s', v: 'V', A: 'A', a: 'Ah', X: 'Wh', O: 'degC', w: 'Ohm', '%': '%', Y: 'PWM' });
  const params: [string, number][] = [['FRAME_CLASS', 1], ['FRAME_TYPE', 1], ['ATC_RAT_RLL_P', 0.135], ['ATC_RAT_PIT_P', 0.135], ['BATT_MONITOR', 4], ['LOG_BITMASK', 176126], ['INS_GYRO_FILTER', 20]];
  for (const [name, value] of params) w.write('PARM', [100_000, name, value, value]);
  let r = seed;
  const rnd = () => ((r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5;
  w.write('MSG', [120_000, 'ArduCopter V4.6.0 (abcdef12)']);
  w.write('MSG', [121_000, 'Here4FC 00330039 3332510A 32373738']);
  w.write('MODE', [122_000, 0, 0, 26]);
  const phases: [number, number, string][] = [[0.15, 2, 'ALT_HOLD'], [0.35, 5, 'LOITER'], [0.75, 6, 'RTL']];
  let phase = -1;
  let alt = 0;
  let volt = 16.8;
  let used = 0;
  const armT = seconds * 0.1;
  const disarmT = seconds * 0.95;
  for (let t = 0.2; t < seconds; t += 0.1) {
    const us = Math.round(t * 1e6);
    while (phase + 1 < phases.length && t >= phases[phase + 1][0] * seconds) {
      phase++;
      w.write('MODE', [us, phases[phase][1], phases[phase][1], 2]);
      if (phases[phase][2] === 'RTL') w.write('MSG', [us, 'RTL: returning home']);
    }
    if (Math.abs(t - armT) < 0.05) {
      w.write('EV', [us, 10]); // ARMED
      w.write('MSG', [us, 'Arming motors']);
    }
    if (Math.abs(t - disarmT) < 0.05) w.write('EV', [us, 11]); // DISARMED
    const flying = t > armT && t < disarmT;
    const target = flying ? (t < seconds * 0.8 ? 20 : Math.max(0, 20 - (t - seconds * 0.8) * 3)) : 0;
    alt += (target - alt) * 0.05;
    const roll = flying ? 8 * Math.sin(t / 3) + rnd() * 2 : rnd() * 0.3;
    const pitch = flying ? 5 * Math.cos(t / 4) + rnd() * 2 : rnd() * 0.3;
    w.write('ATT', [us, roll * 0.9, roll, pitch * 0.9, pitch, (t * 6) % 360, (t * 6 + rnd()) % 360, 3]);
    w.write('CTUN', [us, 0.4, 0, flying ? 0.38 + rnd() * 0.05 : 0, 0.38, target, alt, 0, Math.round((target - alt) * 10)]);
    if (Math.round(t * 10) % 2 === 0) {
      const ang = flying ? (t - armT) / 15 : 0;
      const rad = flying ? Math.min(40, (t - armT) * 2) : 0;
      const lat = home.lat + (rad * Math.cos(ang)) / 111_320;
      const lng = home.lng + (rad * Math.sin(ang)) / (111_320 * Math.cos((home.lat * Math.PI) / 180));
      w.write('GPS', [us, 0, t < 3 ? 1 : 3, 300_000_000 + Math.round(t * 1000), 2340, t < 3 ? 4 : 16, 0.7, lat, lng, home.alt + alt, flying ? 3 : 0, 0, 0, 0, 1]);
      const curr = flying ? 14 + rnd() * 3 : 0.4;
      used += (curr * 0.2) / 3600;
      volt = 16.8 - used * 1.4 - curr * 0.02;
      w.write('BAT', [us, 0, volt, volt + curr * 0.02, curr, used * 1000, used * 15, 25, 0.02, Math.max(0, Math.round(100 - used * 20)), 1, 0]);
      w.write('VIBE', [us, 0, flying ? 12 + rnd() * 6 : 0.5, flying ? 11 + rnd() * 6 : 0.5, flying ? 20 + rnd() * 9 : 0.8, 0]);
      const pwm = flying ? 1500 + Math.round(rnd() * 80) : 1000;
      w.write('RCOU', [us, pwm, pwm + 10, pwm - 10, pwm + 5]);
    }
  }
  w.write('MSG', [Math.round(seconds * 1e6), 'Disarming motors']);
  return w.bytes();
}
