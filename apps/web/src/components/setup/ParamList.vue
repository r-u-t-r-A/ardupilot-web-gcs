<script setup lang="ts">
import { computed } from 'vue';
import { useParamsStore } from '../../stores/params.ts';
import ParamCell from './ParamCell.vue';

/** Labelled editors for the given parameters; names the vehicle doesn't have are skipped. */
const props = defineProps<{ names: string[] }>();
const ps = useParamsStore();
const present = computed(() => props.names.filter((n) => ps.params.has(n)));
</script>

<template>
  <div class="plist">
    <div v-for="n in present" :key="n" class="prow">
      <div class="label">
        <span class="title">{{ ps.meta[n]?.displayName ?? n }}</span>
        <code>{{ n }}</code>
        <span v-if="ps.meta[n]?.rebootRequired" class="tag">{{ $t('params.rebootRequired') }}</span>
      </div>
      <ParamCell :name="n" class="editor" />
      <span class="units muted">{{ ps.meta[n]?.units }}</span>
      <p class="desc muted">{{ ps.meta[n]?.description }}</p>
    </div>
    <p v-if="!present.length" class="muted">{{ $t('setup.noneOnVehicle') }}</p>
  </div>
</template>

<style scoped>
.plist {
  display: flex;
  flex-direction: column;
}
.prow {
  display: grid;
  grid-template-columns: minmax(12rem, 1fr) 14rem 4rem;
  grid-template-areas: 'label editor units' 'desc desc desc';
  gap: 0.2rem 0.75rem;
  align-items: center;
  padding: 0.6rem 0;
  border-bottom: 1px solid var(--border);
}
.label {
  grid-area: label;
  display: flex;
  flex-wrap: wrap;
  gap: 0.15rem 0.5rem;
  align-items: baseline;
}
.title {
  font-weight: 600;
  font-size: 0.9rem;
}
code {
  font-size: 0.75rem;
  color: var(--muted);
}
.editor {
  grid-area: editor;
}
.units {
  grid-area: units;
  font-size: 0.8rem;
}
.desc {
  grid-area: desc;
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.35;
}
.tag {
  font-size: 0.68rem;
  padding: 0.05rem 0.35rem;
  border-radius: 0.25rem;
  background: var(--warn-bg);
  color: var(--warn);
}
@media (max-width: 50rem) {
  .prow {
    grid-template-columns: 1fr 3rem;
    grid-template-areas: 'label label' 'editor units' 'desc desc';
  }
}
</style>
