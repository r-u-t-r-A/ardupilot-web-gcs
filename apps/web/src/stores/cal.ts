import { defineStore } from 'pinia';
import { shallowRef } from 'vue';
import type { CalState } from '@gcs/vehicle';

/** Calibration state as reported by the link worker (CalibrationManager). */
export const useCalStore = defineStore('cal', () => {
  const state = shallowRef<CalState>({
    accel: { phase: 'idle', messages: [] },
    compass: { phase: 'idle', progress: [], reports: [] },
  });
  return { state };
});
