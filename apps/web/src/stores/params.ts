import { defineStore } from 'pinia';
import { computed, reactive, ref, shallowRef, triggerRef, watch } from 'vue';
import { metaSources, type ParamMetaMap } from '@gcs/param-meta';
import type { Param, ParamEvent, ParamLoadMethod } from '@gcs/vehicle';
import type { MetaRequest, MetaResponse } from '../worker/meta.worker.ts';
import { useLinkStore } from './link.ts';
import { errorText } from '../i18n/errors.ts';

export type LoadState = 'idle' | 'loading' | 'ready' | 'failed';

export const useParamsStore = defineStore('params', () => {
  const link = useLinkStore();

  // Vehicle values. Map mutated in place + triggerRef: no deep proxies over ~1000 entries.
  const params = shallowRef(new Map<string, Param>());
  const state = ref<LoadState>('idle');
  const method = ref<ParamLoadMethod>();
  const progress = ref({ received: 0, total: 0 });
  const loadError = ref<string>();
  const loadMs = ref(0);

  // Documentation
  const meta = shallowRef<ParamMetaMap>({});
  const metaState = ref<LoadState>('idle');
  const metaLabel = ref('');
  const metaError = ref<string>();

  // Edits not yet written, and the outcome of the last write
  const pending = reactive(new Map<string, number>());
  const writeErrors = reactive(new Map<string, string>());
  const writing = ref<{ done: number; total: number } | null>(null);
  const rebootNeeded = ref(false);

  const hasDefaults = computed(() => {
    for (const p of params.value.values()) return p.defaultValue !== undefined;
    return false;
  });

  function reset() {
    params.value = new Map();
    state.value = 'idle';
    progress.value = { received: 0, total: 0 };
    loadError.value = undefined;
    pending.clear();
    writeErrors.clear();
    rebootNeeded.value = false;
  }

  function onEvent(e: ParamEvent) {
    switch (e.kind) {
      case 'progress':
        state.value = 'loading';
        method.value = e.method;
        progress.value = { received: e.received, total: e.total };
        break;
      case 'loaded':
        params.value = new Map(e.params.map((p) => [p.name, p]));
        state.value = 'ready';
        method.value = e.method;
        loadMs.value = e.ms;
        // Drop edits that now match the vehicle (e.g. after a refresh)
        for (const [name, v] of pending) if (params.value.get(name)?.value === v) pending.delete(name);
        break;
      case 'failed':
        state.value = 'failed';
        loadError.value = e.error;
        break;
      case 'changed':
        params.value.set(e.param.name, e.param);
        triggerRef(params);
        if (import.meta.env.DEV) document.body.dataset.lastParamChange = `${e.param.name}=${e.param.value}`; // for e2e tests
        break;
    }
  }

  async function refresh() {
    state.value = 'loading';
    progress.value = { received: 0, total: 0 };
    await link.call('refreshParams');
  }

  /** Write all pending edits, one at a time, each confirmed by the autopilot. */
  async function writePending() {
    const items = [...pending];
    writing.value = { done: 0, total: items.length };
    writeErrors.clear();
    for (const [name, value] of items) {
      try {
        await link.call('setParam', name, value);
        pending.delete(name);
        if (meta.value[name]?.rebootRequired) rebootNeeded.value = true;
      } catch (e) {
        writeErrors.set(name, errorText(e));
      }
      writing.value = { done: writing.value.done + 1, total: items.length };
    }
    writing.value = null;
  }

  async function reboot() {
    await link.call('reboot');
    rebootNeeded.value = false;
  }

  // Load documentation for whatever vehicle/firmware is connected.
  let metaWorker: Worker | undefined;
  const metaKey = computed(() => {
    const v = link.vehicle;
    if (!v || v.firmware === 'unknown' || state.value !== 'ready') return null; // version known by now (or never)
    const ver = v.version;
    return JSON.stringify([v.firmware, ver && [ver.major, ver.minor, ver.patch, ver.type]]);
  });
  watch(metaKey, (key, old) => {
    if (!key || key === old) return;
    const v = link.vehicle!;
    metaWorker?.terminate();
    metaState.value = 'loading';
    metaError.value = undefined;
    const w = (metaWorker = new Worker(new URL('../worker/meta.worker.ts', import.meta.url), { type: 'module', name: 'param-meta' }));
    w.onmessage = (ev: MessageEvent<MetaResponse>) => {
      w.terminate();
      if (ev.data.ok) {
        meta.value = ev.data.meta;
        metaLabel.value = ev.data.label;
        metaState.value = 'ready';
      } else {
        metaError.value = ev.data.error;
        metaState.value = 'failed';
      }
    };
    w.postMessage({ sources: metaSources(v.firmware, v.version) } satisfies MetaRequest);
  });

  return {
    params, state, method, progress, loadError, loadMs, meta, metaState, metaLabel, metaError,
    pending, writeErrors, writing, rebootNeeded, hasDefaults,
    reset, onEvent, refresh, writePending, reboot,
  };
});
