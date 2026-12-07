import { ACCELCAL_VEHICLE_POS, MAG_CAL_STATUS, MAV_CMD, MAV_RESULT, MOTOR_TEST_THROTTLE_TYPE } from '@gcs/mavlink';
import type { GcsLink } from './link.ts';

/**
 * Onboard calibrations, as Mission Planner drives them
 * (ConfigAccelerometerCalibration.cs, ConfigHWCompass2.cs, ConfigMotorTest.cs).
 */

export type AccelPhase = 'idle' | 'starting' | 'position' | 'sampling' | 'success' | 'failed';
export interface AccelCalState {
  phase: AccelPhase;
  /** Position the autopilot asks for (ACCELCAL_VEHICLE_POS 1..6). */
  position?: number;
  /** Autopilot messages during the calibration. */
  messages: string[];
}

export interface CompassProgress {
  id: number;
  status: MAG_CAL_STATUS;
  pct: number;
  attempt: number;
}
export interface CompassReport {
  id: number;
  status: MAG_CAL_STATUS;
  /** RMS residual in milligauss; lower is better. */
  fitness: number;
  offsets: [number, number, number];
  autosaved: boolean;
  orientationConfidence: number;
  oldOrientation: number;
  newOrientation: number;
  scaleFactor: number;
}
export type CompassPhase = 'idle' | 'running' | 'done' | 'cancelled' | 'failed';
export interface CompassCalState {
  phase: CompassPhase;
  progress: CompassProgress[];
  reports: CompassReport[];
  error?: string;
}

export interface CalState {
  accel: AccelCalState;
  compass: CompassCalState;
}

const SUCCESS_TEXT = /calibration successful/i;
const FAILED_TEXT = /calibration (failed|cancelled)/i;

export class CalibrationManager {
  state: CalState = {
    accel: { phase: 'idle', messages: [] },
    compass: { phase: 'idle', progress: [], reports: [] },
  };

  constructor(
    private readonly link: GcsLink,
    private readonly emit: (s: CalState) => void = () => undefined,
  ) {
    // The autopilot drives accel cal by sending us COMMAND_LONG ACCELCAL_VEHICLE_POS.
    link.on('COMMAND_LONG', (m) => {
      if (!link.isFromVehicle(m) || m.data.command !== MAV_CMD.MAV_CMD_ACCELCAL_VEHICLE_POS) return;
      const pos = m.data.param1;
      if (pos === ACCELCAL_VEHICLE_POS.ACCELCAL_VEHICLE_POS_SUCCESS) this.setAccel({ phase: 'success', position: undefined });
      else if (pos === ACCELCAL_VEHICLE_POS.ACCELCAL_VEHICLE_POS_FAILED) this.setAccel({ phase: 'failed', position: undefined });
      else this.setAccel({ phase: 'position', position: pos });
    });
    link.on('STATUSTEXT', (m) => {
      if (m.sysid !== link.vehicle?.sysid) return;
      const a = this.state.accel;
      if (a.phase === 'idle' || a.phase === 'success' || a.phase === 'failed') return;
      const text = m.data.text;
      this.setAccel({ messages: [...a.messages, text].slice(-20) });
      if (SUCCESS_TEXT.test(text)) this.setAccel({ phase: 'success', position: undefined });
      else if (FAILED_TEXT.test(text)) this.setAccel({ phase: 'failed', position: undefined });
    });
    link.on('MAG_CAL_PROGRESS', (m) => {
      if (!link.isFromVehicle(m) || this.state.compass.phase !== 'running') return;
      const p: CompassProgress = { id: m.data.compass_id, status: m.data.cal_status, pct: m.data.completion_pct, attempt: m.data.attempt };
      const progress = [...this.state.compass.progress.filter((x) => x.id !== p.id), p].sort((a, b) => a.id - b.id);
      this.setCompass({ progress });
    });
    link.on('MAG_CAL_REPORT', (m) => {
      if (!link.isFromVehicle(m) || this.state.compass.phase !== 'running') return;
      const d = m.data;
      const r: CompassReport = {
        id: d.compass_id, status: d.cal_status, fitness: d.fitness, offsets: [d.ofs_x, d.ofs_y, d.ofs_z],
        autosaved: d.autosaved === 1, orientationConfidence: d.orientation_confidence,
        oldOrientation: d.old_orientation, newOrientation: d.new_orientation, scaleFactor: d.scale_factor,
      };
      const reports = [...this.state.compass.reports.filter((x) => x.id !== r.id), r].sort((a, b) => a.id - b.id);
      // Done when every compass that reported progress has a final report.
      const ids = new Set(this.state.compass.progress.map((p) => p.id));
      const done = [...ids].every((id) => reports.some((x) => x.id === id));
      this.setCompass({ reports, phase: done ? 'done' : 'running' });
    });
  }

  private setAccel(patch: Partial<AccelCalState>) {
    this.state = { ...this.state, accel: { ...this.state.accel, ...patch } };
    this.emit(this.state);
  }
  private setCompass(patch: Partial<CompassCalState>) {
    this.state = { ...this.state, compass: { ...this.state.compass, ...patch } };
    this.emit(this.state);
  }

  // ---- accelerometer ------------------------------------------------------------

  /** Six-position accelerometer calibration (PREFLIGHT_CALIBRATION param5 = 1). */
  async startAccel(): Promise<MAV_RESULT> {
    this.setAccel({ phase: 'starting', position: undefined, messages: [] });
    const r = await this.link.command(MAV_CMD.MAV_CMD_PREFLIGHT_CALIBRATION, [0, 0, 0, 0, 1, 0, 0]).catch(() => MAV_RESULT.MAV_RESULT_FAILED);
    if (r !== MAV_RESULT.MAV_RESULT_ACCEPTED && r !== MAV_RESULT.MAV_RESULT_IN_PROGRESS) {
      this.setAccel({ phase: 'failed', messages: [...this.state.accel.messages, `Autopilot refused to start (${MAV_RESULT[r]})`] });
    }
    return r;
  }

  /** The vehicle is in the requested position: tell the autopilot to sample. */
  async confirmAccelPosition(): Promise<void> {
    const pos = this.state.accel.position;
    if (pos === undefined) return;
    this.setAccel({ phase: 'sampling' });
    // ArduPilot ACKs this; very old firmware did not, so a missing ACK is not an error.
    await this.link.command(MAV_CMD.MAV_CMD_ACCELCAL_VEHICLE_POS, [pos], { retries: 1 }).catch(() => undefined);
  }

  resetAccel(): void {
    this.setAccel({ phase: 'idle', position: undefined, messages: [] });
  }

  /** Board level calibration: vehicle level, sets AHRS_TRIM (PREFLIGHT_CALIBRATION param5 = 2). */
  levelCal(): Promise<MAV_RESULT> {
    return this.link.command(MAV_CMD.MAV_CMD_PREFLIGHT_CALIBRATION, [0, 0, 0, 0, 2, 0, 0], { timeoutMs: 3000 });
  }

  /**
   * Ground pressure calibration (PREFLIGHT_CALIBRATION param3 = 1). ArduPilot also zeroes the
   * airspeed sensor offset with it: cover the pitot tube from wind first.
   */
  baroAirspeedCal(): Promise<MAV_RESULT> {
    return this.link.command(MAV_CMD.MAV_CMD_PREFLIGHT_CALIBRATION, [0, 0, 1, 0, 0, 0, 0], { timeoutMs: 5000, retries: 1 });
  }

  // ---- compass --------------------------------------------------------------------

  /** Onboard compass calibration of all compasses, retrying on failure, saving on success. */
  async startCompass(): Promise<MAV_RESULT> {
    this.setCompass({ phase: 'running', progress: [], reports: [], error: undefined });
    // DO_START_MAG_CAL: mask 0 = all, retry 1, autosave 1, delay 0, autoreboot 0
    const r = await this.link.command(MAV_CMD.MAV_CMD_DO_START_MAG_CAL, [0, 1, 1, 0, 0]).catch(() => MAV_RESULT.MAV_RESULT_FAILED);
    if (r !== MAV_RESULT.MAV_RESULT_ACCEPTED) this.setCompass({ phase: 'failed', error: `Autopilot refused to start (${MAV_RESULT[r]})` });
    return r;
  }

  /** Accept results that were not saved automatically (e.g. fitness slightly over the limit). */
  acceptCompass(): Promise<MAV_RESULT> {
    return this.link.command(MAV_CMD.MAV_CMD_DO_ACCEPT_MAG_CAL, [0]);
  }

  async cancelCompass(): Promise<MAV_RESULT> {
    const r = await this.link.command(MAV_CMD.MAV_CMD_DO_CANCEL_MAG_CAL, [0]).catch(() => MAV_RESULT.MAV_RESULT_FAILED);
    this.setCompass({ phase: 'cancelled' });
    return r;
  }

  // ---- motors ----------------------------------------------------------------------

  /**
   * Spin motor(s) at a throttle percentage. `motor` is the test sequence number (1 = A),
   * `count` > 1 runs that many motors one after another starting at `motor`.
   */
  motorTest(motor: number, throttlePct: number, seconds: number, count = 0): Promise<MAV_RESULT> {
    return this.link.command(
      MAV_CMD.MAV_CMD_DO_MOTOR_TEST,
      [motor, MOTOR_TEST_THROTTLE_TYPE.MOTOR_TEST_THROTTLE_PERCENT, throttlePct, seconds, count, 0],
      { retries: 1 },
    );
  }
}

export const isMagCalFailure = (s: MAG_CAL_STATUS) => s >= MAG_CAL_STATUS.MAG_CAL_FAILED;
