<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, ref, watch } from 'vue';
import { storedValue } from '@gcs/vehicle';
import { useParamsStore } from '../../stores/params.ts';
import ParamCell from '../setup/ParamCell.vue';
import { useTuningPrefix } from './prefix.ts';

const { t, te } = useI18n();
/** Mission Planner's Extended Tuning (ConfigArducopter): every PID, grouped, current and older names. */
const ps = useParamsStore();
const { atc, psc, pick } = useTuningPrefix();

interface Field { label: string; name?: string }
interface Group { key: string; fields: Field[] }

const rate = (axis: 'RLL' | 'PIT' | 'YAW'): Field[] => {
  const a = atc.value;
  return [
    { label: 'P', name: pick(`${a}_RAT_${axis}_P`, `RATE_${axis}_P`) },
    { label: 'I', name: pick(`${a}_RAT_${axis}_I`, `RATE_${axis}_I`) },
    { label: 'D', name: pick(`${a}_RAT_${axis}_D`, `RATE_${axis}_D`) },
    { label: 'IMAX', name: pick(`${a}_RAT_${axis}_IMAX`, `RATE_${axis}_IMAX`) },
    { label: 'FF', name: pick(`${a}_RAT_${axis}_FF`) },
    { label: 'FLTT', name: pick(`${a}_RAT_${axis}_FLTT`) },
    { label: 'FLTE', name: pick(`${a}_RAT_${axis}_FLTE`) },
    { label: 'FLTD', name: pick(`${a}_RAT_${axis}_FLTD`, `${a}_RAT_${axis}_FILT`, `RATE_${axis}_FILT`) },
  ];
};
const groups = computed<Group[]>(() => {
  const a = atc.value;
  const p = psc.value;
  return [
    { key: 'rateRoll', fields: rate('RLL') },
    { key: 'ratePitch', fields: rate('PIT') },
    { key: 'rateYaw', fields: rate('YAW') },
    {
      key: 'angle', fields: [
        { label: 'Roll P', name: pick(`${a}_ANG_RLL_P`, 'STB_RLL_P') },
        { label: 'Pitch P', name: pick(`${a}_ANG_PIT_P`, 'STB_PIT_P') },
        { label: 'Yaw P', name: pick(`${a}_ANG_YAW_P`, 'STB_YAW_P') },
        { label: 'ACCEL_R_MAX', name: pick(`${a}_ACCEL_R_MAX`, `${a}_ACC_R_MAX`) },
        { label: 'ACCEL_P_MAX', name: pick(`${a}_ACCEL_P_MAX`, `${a}_ACC_P_MAX`) },
        { label: 'ACCEL_Y_MAX', name: pick(`${a}_ACCEL_Y_MAX`, `${a}_ACC_Y_MAX`) },
        { label: 'INPUT_TC', name: pick(`${a}_INPUT_TC`) },
      ],
    },
    {
      key: 'altitude', fields: [
        { label: 'Position P', name: pick(`${p}_D_POS_P`, `${p}_POSZ_P`, 'THR_ALT_P', 'POS_Z_P') },
        { label: 'Velocity P', name: pick(`${p}_D_VEL_P`, `${p}_VELZ_P`, 'THR_RATE_P', 'VEL_Z_P') },
        { label: 'Accel P', name: pick(`${p}_D_ACC_P`, `${p}_ACCZ_P`, 'THR_ACCEL_P', 'ACCEL_Z_P') },
        { label: 'Accel I', name: pick(`${p}_D_ACC_I`, `${p}_ACCZ_I`, 'THR_ACCEL_I', 'ACCEL_Z_I') },
        { label: 'Accel D', name: pick(`${p}_D_ACC_D`, `${p}_ACCZ_D`, 'THR_ACCEL_D', 'ACCEL_Z_D') },
        { label: 'Accel IMAX', name: pick(`${p}_D_ACC_IMAX`, `${p}_ACCZ_IMAX`, 'THR_ACCEL_IMAX', 'ACCEL_Z_IMAX') },
      ],
    },
    {
      key: 'position', fields: [
        { label: 'Position P', name: pick(`${p}_NE_POS_P`, `${p}_POSXY_P`, 'HLD_LAT_P', 'POS_XY_P') },
        { label: 'Velocity P', name: pick(`${p}_NE_VEL_P`, `${p}_VELXY_P`, 'VEL_XY_P', 'LOITER_LAT_P') },
        { label: 'Velocity I', name: pick(`${p}_NE_VEL_I`, `${p}_VELXY_I`, 'VEL_XY_I', 'LOITER_LAT_I') },
        { label: 'Velocity D', name: pick(`${p}_NE_VEL_D`, `${p}_VELXY_D`, 'LOITER_LAT_D') },
        { label: 'Velocity IMAX', name: pick(`${p}_NE_VEL_IMAX`, `${p}_VELXY_IMAX`, 'VEL_XY_IMAX', 'LOITER_LAT_IMAX') },
      ],
    },
    {
      key: 'nav', fields: [
        { label: 'Speed', name: pick('WP_SPD', 'WPNAV_SPEED', 'Q_WP_SPEED') },
        { label: 'Speed up', name: pick('WP_SPD_UP', 'WPNAV_SPEED_UP', 'Q_WP_SPEED_UP') },
        { label: 'Speed down', name: pick('WP_SPD_DN', 'WPNAV_SPEED_DN', 'Q_WP_SPEED_DN') },
        { label: 'Radius', name: pick('WP_RADIUS_M', 'WPNAV_RADIUS', 'Q_WP_RADIUS') },
        { label: 'Loiter speed', name: pick('LOIT_SPEED_MS', 'LOIT_SPEED', 'WPNAV_LOIT_SPEED', 'Q_LOIT_SPEED') },
      ],
    },
    {
      key: 'filters', fields: [
        { label: 'Gyro filter', name: pick('INS_GYRO_FILTER') },
        { label: 'Accel filter', name: pick('INS_ACCEL_FILTER') },
        { label: 'Notch enable', name: pick('INS_HNTCH_ENABLE') },
        { label: 'Notch mode', name: pick('INS_HNTCH_MODE') },
        { label: 'Notch freq', name: pick('INS_HNTCH_FREQ') },
        { label: 'Notch bandwidth', name: pick('INS_HNTCH_BW') },
        { label: 'Notch attenuation', name: pick('INS_HNTCH_ATT') },
        { label: 'Notch reference', name: pick('INS_HNTCH_REF') },
        { label: 'Harmonics', name: pick('INS_HNTCH_HMNCS') },
        { label: 'Options', name: pick('INS_HNTCH_OPTS') },
      ],
    },
    {
      key: 'knob', fields: [
        { label: 'Tune', name: pick('TUNE') },
        { label: 'Min', name: pick('TUNE_MIN', 'TUNE_LOW') },
        { label: 'Max', name: pick('TUNE_MAX', 'TUNE_HIGH') },
      ],
    },
  ].map((g) => ({ ...g, fields: g.fields.filter((f) => f.name) })).filter((g) => g.fields.length);
});

/** Words are translated; P, I, D and parameter-like labels stay as they are. */
const fieldText = (label: string) => {
  const key = `tune.field.${label.toLowerCase().replaceAll(' ', '_')}`;
  return te(key, 'en') ? t(key) : label;
};

// ---- lock pitch to roll (Mission Planner CHK_lockrollpitch) ----
const v = (n?: string) => (n ? ps.params.get(n)?.value : undefined);
const rollEqualsPitch = computed(() => ['P', 'I', 'D', 'IMAX'].every((k) => v(rate('RLL').find((f) => f.label === k)?.name) === v(rate('PIT').find((f) => f.label === k)?.name)));
// Unlocked by default when roll and pitch differ, and on helicopters (as Mission Planner)
const lock = ref(rollEqualsPitch.value && !ps.params.has('H_SWASH_TYPE'));
watch(
  () => new Map(ps.pending),
  (now, before) => {
    if (!lock.value) return;
    for (const [name, value] of now) {
      if (before.get(name) === value) continue;
      const other = name.includes('_RLL_') ? name.replace('_RLL_', '_PIT_') : name.includes('_PIT_') ? name.replace('_PIT_', '_RLL_') : undefined;
      const op = other ? ps.params.get(other) : undefined;
      if (!other || !op || ps.pending.get(other) === value) continue;
      if (storedValue(op.type, value) === storedValue(op.type, op.value)) ps.pending.delete(other);
      else ps.pending.set(other, value);
    }
  },
);
</script>

<template>
  <section class="card">
    <div class="top">
      <h2>{{ $t('tune.extendedTitle') }}</h2>
      <label class="check"><input v-model="lock" type="checkbox" /> {{ $t('tune.lock') }}</label>
    </div>
    <div class="groups">
      <div v-for="g in groups" :key="g.key" class="group">
        <h3>{{ $t(`tune.group.${g.key}`) }}</h3>
        <div v-for="f in g.fields" :key="f.name" class="field" :title="ps.meta[f.name!]?.description">
          <span class="label">{{ fieldText(f.label) }}</span>
          <ParamCell :name="f.name!" />
          <code class="pname">{{ f.name }}</code>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.top {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 1rem;
}
.check {
  font-size: 0.875rem;
}
.groups {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(17rem, 1fr));
  gap: 1rem;
}
.group {
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  padding: 0.6rem 0.75rem;
}
h3 {
  margin: 0 0 0.5rem;
  font-size: 0.85rem;
}
.field {
  display: grid;
  grid-template-columns: 6.5rem 1fr;
  gap: 0.1rem 0.5rem;
  align-items: center;
  margin-bottom: 0.35rem;
  font-size: 0.82rem;
}
.label {
  color: var(--muted);
}
.pname {
  grid-column: 2;
  font-size: 0.68rem;
  color: var(--muted);
}
</style>
