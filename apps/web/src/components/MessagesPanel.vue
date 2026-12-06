<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { useLinkStore } from '../stores/link.ts';
import { severityClass } from '../format.ts';

defineProps<{ bare?: boolean }>();
const link = useLinkStore();
const list = ref<HTMLElement>();
const time = (t: number) => new Date(t).toLocaleTimeString();

// Keep scrolled to the newest message unless the user scrolled up to read.
watch(
  () => link.texts.length,
  async () => {
    const el = list.value;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    await nextTick();
    if (atBottom) el.scrollTop = el.scrollHeight;
  },
);
</script>

<template>
  <section class="messages" :class="{ card: !bare }">
    <h2 v-if="!bare">{{ $t('messages.title') }}</h2>
    <div ref="list" class="list">
      <p v-if="!link.texts.length" class="muted">{{ $t('messages.empty') }}</p>
      <div v-for="(m, i) in link.texts" :key="i" class="row" :class="severityClass(m.severity)">
        <time>{{ time(m.time) }}</time>
        <span>{{ m.text }}</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.messages {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.list {
  overflow-y: auto;
  font-family: var(--mono);
  font-size: 0.8rem;
  flex: 1;
  min-height: 8rem;
}
.row {
  display: flex;
  gap: 0.75rem;
  padding: 0.15rem 0;
}
time {
  color: var(--muted);
  flex: none;
}
.sev-error { color: var(--error); }
.sev-warn { color: var(--warn); }
.sev-debug { color: var(--muted); }
</style>
