import type { ParamMetaMap } from '@gcs/param-meta';
import type { Param } from '@gcs/vehicle';
import { i18n } from '../i18n/index.ts';

/** What each RC channel does, from RCMAP_*, FLTMODE_CH and RCn_OPTION (when params are loaded). */
export function rcRoles(params: ReadonlyMap<string, Param>, meta: ParamMetaMap): Map<number, string> {
  const { t } = i18n.global;
  const pv = (name: string) => params.get(name)?.value;
  const roles = new Map<number, string>();
  const map: [string, string][] = [['RCMAP_ROLL', t('flight.role.roll')], ['RCMAP_PITCH', t('flight.role.pitch')], ['RCMAP_THROTTLE', t('flight.role.throttle')], ['RCMAP_YAW', t('flight.role.yaw')]];
  for (const [p, label] of map) {
    const ch = pv(p);
    if (ch) roles.set(ch, label);
  }
  const fm = pv('FLTMODE_CH') ?? pv('MODE_CH');
  if (fm) roles.set(fm, t('flight.role.mode'));
  for (let ch = 1; ch <= 16; ch++) {
    const opt = pv(`RC${ch}_OPTION`);
    if (opt && !roles.has(ch)) roles.set(ch, meta[`RC${ch}_OPTION`]?.values?.find(([v]) => v === opt)?.[1] ?? t('flight.role.option', { n: opt }));
  }
  return roles;
}
