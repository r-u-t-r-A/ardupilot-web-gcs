import { MAV_SYS_STATUS_SENSOR } from '@gcs/mavlink';
import type { GcsLink } from '../link.ts';
import type { VehicleState } from '../state.ts';
import type { AlertEngine } from './engine.ts';

/** Fitted and used by the autopilot. Not its health: a sensor that fails must not silence the alerts. */
export const hasAirspeedSensor = (v: Pick<VehicleState, 'sensors'>) =>
  (v.sensors.present & v.sensors.enabled & MAV_SYS_STATUS_SENSOR.MAV_SYS_STATUS_SENSOR_DIFFERENTIAL_PRESSURE) !== 0;

/** Feeds a link's telemetry to the engine, one sample per VFR_HUD. Returns a function that detaches it. */
export function monitorAlerts(link: GcsLink, engine: AlertEngine, onChange: () => void, now: () => number = Date.now): () => void {
  return link.on('VFR_HUD', (m) => {
    const v = link.vehicle;
    if (!v || !link.isFromVehicle(m)) return;
    const changed = engine.push(
      {
        t: now(), mode: v.customMode, armed: v.armed, airspeed: v.hud.airspeed, groundspeed: v.hud.groundspeed, climb: v.hud.climb,
        throttle: v.hud.throttle, altRel: v.position.altRel, roll: v.attitude.roll, voltage: v.battery.voltage, current: v.battery.current,
      },
      { firmware: v.firmware, airspeedSensor: hasAirspeedSensor(v), param: (n) => link.params.params.get(n)?.value },
    );
    if (changed) onChange();
  });
}
