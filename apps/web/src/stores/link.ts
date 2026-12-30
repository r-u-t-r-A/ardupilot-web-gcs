import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
import type { Transport } from '@gcs/transport';
import type { LinkSnapshot, StatusText } from '@gcs/vehicle';
import type { FromWorker, LinkApi, LinkMethod, ToWorker } from '../worker/protocol.ts';
import { useParamsStore } from './params.ts';
import { useCalStore } from './cal.ts';
import { useCalloutsStore } from './callouts.ts';
import { useDroneCanStore } from './dronecan.ts';
import { useJoystickStore } from './joystick.ts';
import { useLogsStore } from './logs.ts';
import { useAlertsStore } from './alerts.ts';
import { useMissionStore } from './mission.ts';
import { errorText } from '../i18n/errors.ts';

export type ConnectionState = 'disconnected' | 'connecting' | 'connected';

const MAX_TEXTS = 300;

/**
 * Owns the transport (main thread) and the link worker. Bytes flow
 * transport -> worker (parse, vehicle logic) -> snapshot -> this store -> components.
 */
export const useLinkStore = defineStore('link', () => {
  const connection = ref<ConnectionState>('disconnected');
  const error = ref<string | null>(null);
  const transportLabel = ref('');
  // shallowRef: snapshots are replaced wholesale each frame, never mutated
  const snapshot = shallowRef<LinkSnapshot | null>(null);
  const texts = shallowRef<StatusText[]>([]);
  const vehicle = computed(() => snapshot.value?.vehicle ?? null);

  let transport: Transport | undefined;
  let worker: Worker | undefined;
  let nextCallId = 1;
  let pendingWrites = 0;
  let lastWrite: Promise<unknown> = Promise.resolve();
  const calls = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();

  const post = (m: ToWorker, transfer: Transferable[] = []) => worker?.postMessage(m, { transfer });

  function ensureWorker(): Worker {
    if (worker) return worker;
    worker = new Worker(new URL('../worker/link.worker.ts', import.meta.url), { type: 'module', name: 'mavlink-link' });
    worker.onmessage = (ev: MessageEvent<FromWorker>) => {
      const m = ev.data;
      switch (m.t) {
        case 'tx':
          if (m.droppable && (pendingWrites || transport?.busy?.())) break;
          pendingWrites++;
          lastWrite = (transport?.write(m.bytes) ?? Promise.resolve())
            .catch(() => undefined) // a dead link is reported via close()
            .finally(() => pendingWrites--);
          break;
        case 'joyLost':
          useJoystickStore().onStale();
          break;
        case 'snap':
          snapshot.value = m.snap;
          break;
        case 'params':
          useParamsStore().onEvent(m.e);
          break;
        case 'cal':
          useCalStore().state = m.s;
          break;
        case 'say':
          useCalloutsStore().onSay(m.say, m.time);
          break;
        case 'alerts':
          useAlertsStore().onSnapshot(m.snap);
          break;
        case 'can':
          useDroneCanStore().snap = m.snap;
          break;
        case 'canUpdate':
          useDroneCanStore().onUpdate(m.p);
          break;
        case 'missionProgress':
          useMissionStore().progress = m.p;
          break;
        case 'logProgress':
          useLogsStore().progress = m.p;
          break;
        case 'text':
          texts.value = [...texts.value.slice(-(MAX_TEXTS - 1)), m.text];
          break;
        case 'ret': {
          const c = calls.get(m.id);
          calls.delete(m.id);
          if (m.ok) c?.resolve(m.value);
          else c?.reject(new Error(m.error));
          break;
        }
      }
    };
    return worker;
  }

  async function connect(t: Transport): Promise<void> {
    if (connection.value !== 'disconnected') await disconnect();
    ensureWorker();
    error.value = null;
    connection.value = 'connecting';
    transportLabel.value = t.label;
    snapshot.value = null;
    texts.value = [];
    useParamsStore().reset();
    transport = t;
    try {
      await t.open({
        data: (chunk) => {
          // Transfer, don't copy; but only buffers we own entirely.
          const own = chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength ? chunk : chunk.slice();
          post({ t: 'rx', bytes: own }, [own.buffer]);
        },
        close: (err) => {
          if (transport !== t) return;
          post({ t: 'stop', lost: true });
          transport = undefined;
          connection.value = 'disconnected';
          if (err) error.value = err.message;
        },
      });
    } catch (e) {
      transport = undefined;
      connection.value = 'disconnected';
      error.value = errorText(e);
      throw e;
    }
    connection.value = 'connected';
    post({ t: 'start' });
  }

  async function disconnect(): Promise<void> {
    const joystick = useJoystickStore();
    if (joystick.active) {
      // While the vehicle can still be told; a stuck port must not keep us connected
      await Promise.race([joystick.release().then(() => lastWrite), new Promise((r) => setTimeout(r, 1000))]);
    }
    const t = transport;
    transport = undefined;
    post({ t: 'stop' });
    connection.value = 'disconnected';
    await t?.close();
  }

  function call<M extends LinkMethod>(method: M, ...args: Parameters<LinkApi[M]>): Promise<ReturnType<LinkApi[M]>> {
    if (!worker || connection.value !== 'connected') return Promise.reject(new Error('Not connected'));
    const id = nextCallId++;
    return new Promise((resolve, reject) => {
      calls.set(id, { resolve: resolve as (v: unknown) => void, reject });
      post({ t: 'call', id, method, args });
    });
  }

  const sendJoystick = (us: number[]) => post({ t: 'joy', us });

  /** The open transport (the flasher needs to know which port/URL to come back to). */
  const currentTransport = () => transport;

  return { connection, error, transportLabel, snapshot, vehicle, texts, connect, disconnect, call, sendJoystick, currentTransport };
});
