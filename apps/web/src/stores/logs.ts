import { defineStore } from 'pinia';
import { markRaw, ref, shallowRef } from 'vue';
import type { LogEntry, LogProgress } from '@gcs/vehicle';
import type { OpenResult } from '../worker/dflog.worker.ts';
import { LogReader } from '../logs/reader.ts';
import { useLinkStore } from './link.ts';

/** Vehicle log list/download state, and the log open for review. */
export const useLogsStore = defineStore('logs', () => {
  const link = useLinkStore();
  const entries = ref<LogEntry[]>([]);
  const listed = ref(false);
  const listing = ref(false);
  const downloading = ref<number>();
  const progress = shallowRef<LogProgress & { id: number }>();
  const error = ref<string>();

  async function refresh() {
    listing.value = true;
    error.value = undefined;
    try {
      entries.value = await link.call('logList');
      listed.value = true;
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    } finally {
      listing.value = false;
    }
  }

  /** Download one log; resolves with its bytes (or undefined when cancelled/failed). */
  async function download(entry: LogEntry): Promise<Uint8Array | undefined> {
    downloading.value = entry.id;
    progress.value = { id: entry.id, done: 0, total: entry.size, rate: 0 };
    error.value = undefined;
    try {
      return await link.call('logDownload', { id: entry.id, size: entry.size, timeUtc: entry.timeUtc }); // plain object: a reactive proxy can't be posted to the worker
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
      return undefined;
    } finally {
      downloading.value = undefined;
    }
  }

  const cancel = () => link.call('logCancel');

  async function erase() {
    await link.call('logErase');
    await new Promise((r) => setTimeout(r, 1500)); // ArduPilot erases in the background
    await refresh();
  }

  // ---- review ----
  const reader = shallowRef<LogReader>();
  const opened = shallowRef<OpenResult & { name: string }>();
  const opening = ref(false);
  const openError = ref<string>();

  async function openLog(name: string, bytes: Uint8Array) {
    opening.value = true;
    openError.value = undefined;
    reader.value?.dispose();
    const r = markRaw(new LogReader());
    try {
      const res = await r.open(bytes);
      if (!res.types.length) throw new Error('No DataFlash messages found: is this an ArduPilot .bin log?');
      reader.value = r;
      opened.value = { ...res, name };
    } catch (e) {
      r.dispose();
      openError.value = e instanceof Error ? e.message : String(e);
    } finally {
      opening.value = false;
    }
  }

  return { entries, listed, listing, downloading, progress, error, refresh, download, cancel, erase, reader, opened, opening, openError, openLog };
});
