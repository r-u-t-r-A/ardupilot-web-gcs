<script setup lang="ts">
import ParamList from '../../components/setup/ParamList.vue';

// Union of Copter/Plane/Rover/Sub names: only those the vehicle has are shown.
const radio = ['FS_THR_ENABLE', 'FS_THR_VALUE', 'THR_FAILSAFE', 'THR_FS_VALUE', 'RC_FS_TIMEOUT', 'FS_SHORT_ACTN', 'FS_SHORT_TIMEOUT', 'FS_LONG_ACTN', 'FS_LONG_TIMEOUT', 'FS_ACTION', 'FS_TIMEOUT'];
const battery = ['BATT_FS_LOW_ACT', 'BATT_LOW_VOLT', 'BATT_LOW_MAH', 'BATT_FS_CRT_ACT', 'BATT_CRT_VOLT', 'BATT_CRT_MAH', 'BATT_FS_VOLTSRC', 'BATT_LOW_TIMER'];
const other = ['FS_GCS_ENABLE', 'FS_GCS_ENABL', 'FS_GCS_TIMEOUT', 'FS_EKF_ACTION', 'FS_EKF_THRESH', 'FS_CRASH_CHECK', 'FS_VIBE_ENABLE', 'FS_DR_ENABLE', 'FS_LEAK_ENABLE', 'FS_PRESS_ENABLE', 'FS_TEMP_ENABLE', 'FS_OPTIONS'];
</script>

<template>
  <section class="card">
    <h2>{{ $t('setup.failsafe.radio') }}</h2>
    <ParamList :names="radio" />
  </section>
  <section class="card">
    <h2>{{ $t('setup.failsafe.battery') }}</h2>
    <ParamList :names="battery" />
  </section>
  <section class="card">
    <h2>{{ $t('setup.failsafe.other') }}</h2>
    <ParamList :names="other" />
  </section>
</template>
