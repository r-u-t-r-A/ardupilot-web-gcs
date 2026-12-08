import data from './motor-layout.json';

/**
 * Multicopter motor layouts (FRAME_CLASS / FRAME_TYPE), from ArduPilot's AP_Motors_test
 * (regenerate src/motor-layout.json with scripts/motor-layout.ts). Mission Planner's motor test
 * reads the same data (APMotorLayout.json, ConfigMotorTest.cs). These are the motor numbers
 * and letters of the wiki's motor order diagrams
 * (https://ardupilot.org/copter/docs/connect-escs-and-motors.html#motor-order-diagrams).
 */
export interface LayoutMotor {
  /** Motor number: drives the output whose SERVOx_FUNCTION is "Motor n" (the wiki's numbers). */
  number: number;
  /** Position in the motor test sequence: 1 = A. MAV_CMD_DO_MOTOR_TEST's param1 is this. */
  testOrder: number;
  /** Seen from above. Undefined where the frame doesn't define it (tri, V-tail front, NYT). */
  spin?: 'cw' | 'ccw';
  /** Diagram position seen from above, nose up: x to the right, y forward; farthest motor at 1. */
  x: number;
  y: number;
  /** Number of motors at this position (2 on coaxial frames: Y6, octaquad, dodecahexa). */
  stacked: number;
  /** A tricopter's tail (yaw) servo, which the motor test also moves. */
  servo?: boolean;
}

export interface MotorLayout {
  frameClass: number;
  frameType: number;
  className: string;
  /** "default" where ArduPilot ignores FRAME_TYPE for this class (tri, Y6). */
  typeName: string;
  /** In test order (A, B, C...). */
  motors: LayoutMotor[];
}

interface RawLayout {
  Class: number;
  ClassName: string;
  Type: number;
  TypeName: string;
  motors: { Number: number; TestOrder: number; Rotation: string; Roll: number; Pitch: number }[];
}

const FRAME_CLASS_TRI = 7;
/** AP_MotorsTri drives its tail servo through the Motor7 output function. */
const TRI_SERVO = 7;

const layouts = new Map((data.layouts as RawLayout[]).map((l) => [`${l.Class}:${l.Type}`, l]));

/** The layout ArduPilot uses for this frame, or undefined (helicopters, single/coax, scripting, unknown). */
export function motorLayout(frameClass: number, frameType: number): MotorLayout | undefined {
  const raw = layouts.get(`${frameClass}:${frameType}`);
  if (!raw) return undefined;
  // A motor's roll factor is -sin(angle) and its pitch factor cos(angle), angle clockwise from
  // the nose, so the factors give its direction from the centre (AP_MotorsMatrix::add_motor).
  const motors: LayoutMotor[] = raw.motors.map((m) => ({
    number: m.Number,
    testOrder: m.TestOrder,
    spin: m.Rotation === 'CW' ? 'cw' : m.Rotation === 'CCW' ? 'ccw' : undefined,
    x: m.Roll === 0 ? 0 : -m.Roll,
    y: m.Pitch,
    stacked: 1,
  }));
  const servo = frameClass === FRAME_CLASS_TRI ? motors.find((m) => m.number === TRI_SERVO) : undefined;
  const placed = motors.filter((m) => m !== servo);
  const k = circleScale(placed);
  for (const m of placed) m.y *= k;
  const r = Math.max(...placed.map((m) => Math.hypot(m.x, m.y)));
  for (const m of placed) {
    m.x /= r;
    m.y /= r;
  }
  // The tail servo has no roll/pitch factor: draw it on the tail arm, near the tail motor.
  const tail = placed.find((m) => Math.abs(m.x) < 1e-6);
  if (servo && tail) Object.assign(servo, { servo: true, x: 0, y: tail.y * 0.55 });
  for (const m of motors) m.stacked = motors.filter((o) => Math.hypot(o.x - m.x, o.y - m.y) < 1e-3).length;
  return {
    frameClass,
    frameType,
    className: raw.ClassName,
    typeName: raw.TypeName,
    motors: motors.sort((a, b) => a.testOrder - b.testOrder),
  };
}

/**
 * AP_MotorsMatrix::normalise_rpy_factors scales roll and pitch factors separately (largest of
 * each to 0.5), which squashes frames built from arm angles: hexa X arms would sit at 27° instead
 * of 30°. If one y scale puts every motor at the same distance from the centre, the frame was
 * round and that scale restores its true angles. Otherwise (octa H/V/I, which ArduPilot defines
 * by raw factors) the factors are drawn as they are.
 */
function circleScale(ms: { x: number; y: number }[]): number {
  const a = ms[0];
  const b = ms.find((m) => Math.abs(m.y * m.y - a.y * a.y) > 1e-6);
  if (!a || !b) return 1;
  const k2 = (a.x * a.x - b.x * b.x) / (b.y * b.y - a.y * a.y);
  if (!(k2 > 0)) return 1;
  const r2 = a.x * a.x + k2 * a.y * a.y;
  return ms.every((m) => Math.abs(m.x * m.x + k2 * m.y * m.y - r2) < 1e-3 * r2) ? Math.sqrt(k2) : 1;
}

/** The SERVOx_FUNCTION value of "Motor n" (SRV_Channel::k_motor1..32). */
export function motorFunction(n: number): number {
  return n <= 8 ? 32 + n : n <= 12 ? 73 + n : 147 + n;
}

/**
 * Which output (1-based) drives each motor number, from the SERVOx_FUNCTION parameters.
 * A motor with no output assigned is missing from the map.
 */
export function motorOutputs(param: (name: string) => number | undefined, motors: number[]): Map<number, number> {
  const out = new Map<number, number>();
  for (let ch = 1; ch <= 32; ch++) {
    const fn = param(`SERVO${ch}_FUNCTION`);
    if (fn === undefined) continue;
    const n = motors.find((m) => motorFunction(m) === fn);
    if (n !== undefined && !out.has(n)) out.set(n, ch);
  }
  return out;
}
