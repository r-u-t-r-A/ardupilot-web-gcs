import { describe, expect, it } from 'vitest';
import { MAV_CMD, MAV_FRAME } from '@gcs/mavlink';
import {
  MissionFileError, bearingDeg, commandLabels, commandList, commandName, distanceM, formatWaypoints, hasLocation,
  newItem, parseMissionFile, parsePlan, parseWaypoints,
} from '../src/index.ts';

// A file exactly as Mission Planner writes it
const MP_FILE = [
  'QGC WPL 110',
  '0\t1\t0\t16\t0\t0\t0\t0\t-35.3632621\t149.1652374\t584.090000\t1',
  '1\t0\t3\t22\t0.00000000\t0.00000000\t0.00000000\t0.00000000\t0.00000000\t0.00000000\t20.000000\t1',
  '2\t0\t3\t16\t2.00000000\t0.00000000\t0.00000000\t0.00000000\t-35.36178640\t149.16477740\t30.000000\t1',
  '3\t0\t3\t177\t2.00000000\t3.00000000\t0.00000000\t0.00000000\t0.00000000\t0.00000000\t0.000000\t1',
  '4\t0\t3\t20\t0.00000000\t0.00000000\t0.00000000\t0.00000000\t0.00000000\t0.00000000\t0.000000\t1',
  '',
].join('\r\n');

describe('.waypoints', () => {
  it('reads a Mission Planner file (item 0 is home)', () => {
    const f = parseWaypoints(MP_FILE);
    expect(f.home).toEqual({ lat: -35.3632621, lon: 149.1652374, alt: 584.09 });
    expect(f.items.map((i) => i.command)).toEqual([MAV_CMD.MAV_CMD_NAV_TAKEOFF, MAV_CMD.MAV_CMD_NAV_WAYPOINT, MAV_CMD.MAV_CMD_DO_JUMP, MAV_CMD.MAV_CMD_NAV_RETURN_TO_LAUNCH]);
    expect(f.items[1]).toMatchObject({ frame: 3, param1: 2, x: -35.3617864, y: 149.1647774, z: 30 });
  });
  it('writes the file back byte for byte', () => {
    expect(formatWaypoints(parseWaypoints(MP_FILE))).toBe(MP_FILE);
  });
  it('rejects other files with a clear message', () => {
    expect(() => parseWaypoints('hello')).toThrow(MissionFileError);
    expect(() => parseWaypoints('QGC WPL 110\n1\t0\t3')).toThrow(/expected 12 fields/);
  });
});

describe('.plan', () => {
  const plan = {
    fileType: 'Plan', version: 1, groundStation: 'QGroundControl',
    mission: {
      plannedHomePosition: [-35.36, 149.16, 584],
      items: [
        { type: 'SimpleItem', command: 22, frame: 3, params: [0, 0, 0, null, 0, 0, 25], autoContinue: true, doJumpId: 1 },
        { type: 'SimpleItem', command: 16, frame: 6, params: [0, 0, 0, null, -35.361, 149.164, 40], autoContinue: true, doJumpId: 2 },
      ],
    },
  };
  it('imports simple items and home; INT frames map to the plain frames', () => {
    const f = parsePlan(JSON.stringify(plan));
    expect(f.home).toEqual({ lat: -35.36, lon: 149.16, alt: 584 });
    expect(f.items[1]).toMatchObject({ command: 16, frame: MAV_FRAME.MAV_FRAME_GLOBAL_RELATIVE_ALT, param4: 0, x: -35.361, y: 149.164, z: 40 });
    expect(parseMissionFile('a.plan', JSON.stringify(plan)).items).toHaveLength(2);
  });
  it('refuses surveys', () => {
    const p = { ...plan, mission: { ...plan.mission, items: [{ type: 'ComplexItem', complexItemType: 'survey' }] } };
    expect(() => parsePlan(JSON.stringify(p))).toThrow(/"survey" items/);
  });
});

describe('commands', () => {
  it('labels parameters per vehicle as Mission Planner does', () => {
    expect(commandLabels('copter', MAV_CMD.MAV_CMD_NAV_WAYPOINT)).toEqual(['Delay', '', '', '', 'Lat', 'Long', 'Alt']);
    expect(commandLabels('plane', MAV_CMD.MAV_CMD_NAV_WAYPOINT)?.[1]).toBe('Acc radius');
    expect(commandLabels('copter', MAV_CMD.MAV_CMD_DO_JUMP)?.slice(0, 2)).toEqual(['WP #', 'Repeat#']);
    expect(hasLocation('copter', MAV_CMD.MAV_CMD_NAV_WAYPOINT)).toBe(true);
    expect(hasLocation('copter', MAV_CMD.MAV_CMD_DO_JUMP)).toBe(false);
    expect(hasLocation('copter', MAV_CMD.MAV_CMD_NAV_RETURN_TO_LAUNCH)).toBe(false);
    expect(commandName(MAV_CMD.MAV_CMD_NAV_WAYPOINT)).toBe('WAYPOINT');
    expect(commandName(MAV_CMD.MAV_CMD_DO_SET_SERVO)).toBe('DO_SET_SERVO');
    expect(commandList('copter').map(([, n]) => n)).toEqual(expect.arrayContaining(['WAYPOINT', 'TAKEOFF', 'LAND', 'RETURN_TO_LAUNCH', 'DO_JUMP', 'SPLINE_WAYPOINT']));
  });
  it('new items default to relative altitude', () => {
    expect(newItem(16, 1, 2, 30)).toMatchObject({ frame: MAV_FRAME.MAV_FRAME_GLOBAL_RELATIVE_ALT, autocontinue: 1, z: 30 });
  });
});

describe('geo', () => {
  it('distance and bearing', () => {
    expect(distanceM(0, 0, 0, 1)).toBeCloseTo(111195, -1);
    expect(bearingDeg(0, 0, 1, 0)).toBeCloseTo(0);
    expect(bearingDeg(0, 0, 0, 1)).toBeCloseTo(90);
    expect(bearingDeg(0, 0, -1, 0)).toBeCloseTo(180);
  });
});
