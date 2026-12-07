<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { LogEntry } from '@gcs/vehicle';
import { useLinkStore } from '../../stores/link.ts';
import { useLogsStore } from '../../stores/logs.ts';
import { kib, saveFile } from '../../format.ts';

const emit = defineEmits<{ review: [name: string, bytes: Uint8Array] }>();
const link = useLinkStore();
const ls = useLogsStore();
const connected = computed(() => link.connection === 'connected' && !!link.vehicle);
const eraseDialog = ref<HTMLDialogElement>();

onMounted(() => {
  if (connected.value && !ls.listed && !ls.listing) ls.refresh();
});

const pad = (n: number) => String(n).padStart(2, '0');
function date(e: LogEntry): string {
  if (!e.timeUtc) return '—';
  const d = new Date(e.timeUtc * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fileName(e: LogEntry): string {
  if (!e.timeUtc) return `log_${e.id}.bin`;
  const d = new Date(e.timeUtc * 1000);
  return `log_${e.id}_${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}.bin`;
}

async function get(e: LogEntry, review: boolean) {
  const bytes = await ls.download(e);
  if (!bytes) return;
  saveFile(fileName(e), bytes); // the Blob copies the bytes, so they can then move to the log worker
  if (review) emit('review', fileName(e), bytes);
}

const p = computed(() => ls.progress);
const eta = computed(() => {
  const x = p.value;
  if (!x || !x.rate) return '';
  const s = Math.round((x.total - x.done) / x.rate);
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
});
async function erase() {
  eraseDialog.value?.close();
  await ls.erase();
}
</script>

<template>
  <section class="card">
    <h2>{{ $t('logs.vehicle.title') }}</h2>
    <p v-if="!connected" class="muted">{{ $t('logs.vehicle.notConnected') }}</p>
    <template v-else>
      <div class="bar">
        <button :disabled="ls.listing || ls.downloading !== undefined" @click="ls.refresh()">{{ ls.listing ? $t('logs.vehicle.listing') : $t('logs.vehicle.refresh') }}</button>
        <button class="danger" :disabled="!ls.entries.length || ls.downloading !== undefined" @click="eraseDialog?.showModal()">{{ $t('logs.vehicle.erase') }}</button>
        <span class="muted small">{{ $t('logs.vehicle.slowHint') }}</span>
      </div>
      <p v-if="ls.error" class="err">{{ ls.error }}</p>
      <p v-if="ls.listed && !ls.entries.length" class="muted">{{ $t('logs.vehicle.none') }}</p>
      <table v-if="ls.entries.length" class="logs">
        <thead>
          <tr><th>#</th><th>{{ $t('logs.vehicle.date') }}</th><th>{{ $t('logs.vehicle.size') }}</th><th /></tr>
        </thead>
        <tbody>
          <tr v-for="e in ls.entries" :key="e.id">
            <td>{{ e.id }}</td>
            <td>{{ date(e) }}</td>
            <td>{{ kib(e.size) }}</td>
            <td class="actions">
              <template v-if="ls.downloading === e.id && p">
                <span class="prog"><span :style="{ width: `${(p.done / Math.max(1, p.total)) * 100}%` }" /></span>
                <span class="muted small">{{ Math.floor((p.done / Math.max(1, p.total)) * 100) }}% · {{ kib(p.rate) }}/s<template v-if="eta"> · {{ eta }}</template></span>
                <button @click="ls.cancel()">{{ $t('params.cancel') }}</button>
              </template>
              <template v-else>
                <button :disabled="ls.downloading !== undefined" @click="get(e, false)">{{ $t('logs.vehicle.download') }}</button>
                <button class="primary" :disabled="ls.downloading !== undefined" @click="get(e, true)">{{ $t('logs.vehicle.downloadReview') }}</button>
              </template>
            </td>
          </tr>
        </tbody>
      </table>
    </template>
    <dialog ref="eraseDialog" class="card">
      <h2>{{ $t('logs.vehicle.eraseTitle') }}</h2>
      <p>{{ $t('logs.vehicle.eraseText', { n: ls.entries.length }) }}</p>
      <footer>
        <button @click="eraseDialog?.close()">{{ $t('params.cancel') }}</button>
        <button class="danger" @click="erase">{{ $t('logs.vehicle.erase') }}</button>
      </footer>
    </dialog>
  </section>
</template>

<style scoped>
.bar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  align-items: center;
  margin-bottom: 0.75rem;
}
.small {
  font-size: 0.8rem;
}
.logs {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.875rem;
}
.logs th {
  text-align: left;
  color: var(--muted);
  font-weight: 500;
  padding: 0.3rem 0.5rem;
}
.logs td {
  padding: 0.3rem 0.5rem;
  border-top: 1px solid var(--border);
  font-variant-numeric: tabular-nums;
}
.actions {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  justify-content: flex-end;
}
.prog {
  width: 8rem;
  height: 0.45rem;
  background: var(--border);
  border-radius: 1rem;
  overflow: hidden;
}
.prog > span {
  display: block;
  height: 100%;
  background: var(--accent);
}
.err {
  color: var(--error);
}
dialog {
  color: var(--text);
  width: min(30rem, 92vw);
}
dialog::backdrop {
  background: #0008;
}
dialog footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 1rem;
}
</style>
