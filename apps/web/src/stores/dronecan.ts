import { defineStore } from 'pinia';
import { shallowRef, triggerRef } from 'vue';
import type { UpdateProgress } from '@gcs/dronecan';
import type { CanSnapshot } from '../worker/protocol.ts';

export const useDroneCanStore = defineStore('dronecan', () => {
  const snap = shallowRef<CanSnapshot>({ bus: 0, frames: 0, nodes: [], logs: [], crcErrors: 0 });
  /** Latest firmware update progress per node. */
  const updates = shallowRef(new Map<number, UpdateProgress>());
  function onUpdate(p: UpdateProgress) {
    updates.value.set(p.node, p);
    triggerRef(updates);
  }
  return { snap, updates, onUpdate };
});
