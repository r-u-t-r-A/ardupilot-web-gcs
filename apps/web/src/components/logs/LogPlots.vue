<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import type { Series } from '@gcs/dflog';
import { logTime } from '../../format.ts';

const { t } = useI18n();
/**
 * Stacked plots sharing one time axis: one panel per unit (never two y-scales on one plot),
 * cursor and zoom synced across panels, flight modes as labelled bands (identity by text, not
 * by colour), events as hairlines. Data arrive decimated; zooming asks for the window again.
 */
export interface Panel {
  key: string;
  unit: string;
  series: { key: string; label: string; color: string; data: Series }[];
}
const props = defineProps<{
  panels: Panel[];
  modes: { t: number; name: string }[];
  events: { t: number; name: string }[];
  start: number;
  end: number;
  /** Externally requested x window (e.g. a message was clicked). */
  window?: [number, number];
}>();
const emit = defineEmits<{ cursor: [t: number | undefined]; zoom: [t0: number, t1: number] }>();

const host = ref<HTMLElement>();
let plots: uPlot[] = [];
let syncing = false;
let width = 800;
let xRange: [number, number] = [props.start, props.end];
const sync = uPlot.sync(`log-${Math.random().toString(36).slice(2)}`);

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';

function bands(u: uPlot) {
  const ctx = u.ctx;
  const { top, height } = u.bbox;
  ctx.save();
  const shade = css('--border');
  props.modes.forEach((m, i) => {
    const next = props.modes[i + 1]?.t ?? props.end;
    const x0 = u.valToPos(Math.max(m.t, u.scales.x.min!), 'x', true);
    const x1 = u.valToPos(Math.min(next, u.scales.x.max!), 'x', true);
    if (x1 <= x0) return;
    if (i % 2 === 1) {
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = shade;
      ctx.fillRect(x0, top, x1 - x0, height);
      ctx.globalAlpha = 1;
    }
    if (u === plots[0] && x1 - x0 > 30 * devicePixelRatio) {
      ctx.fillStyle = css('--muted');
      ctx.font = `${11 * devicePixelRatio}px system-ui, sans-serif`;
      ctx.fillText(m.name, x0 + 4 * devicePixelRatio, top + 13 * devicePixelRatio, x1 - x0 - 8 * devicePixelRatio);
    }
  });
  ctx.strokeStyle = css('--muted');
  ctx.setLineDash([3 * devicePixelRatio, 3 * devicePixelRatio]);
  ctx.lineWidth = devicePixelRatio;
  for (const e of props.events) {
    if (e.t < u.scales.x.min! || e.t > u.scales.x.max!) continue;
    const x = Math.round(u.valToPos(e.t, 'x', true)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, top + height);
    ctx.stroke();
  }
  ctx.restore();
}

function build() {
  plots.forEach((p) => p.destroy());
  plots = [];
  if (!host.value) return;
  host.value.innerHTML = '';
  width = host.value.clientWidth || 800;
  const axis = { stroke: css('--muted'), grid: { stroke: css('--border'), width: 1 }, ticks: { stroke: css('--border'), width: 1 } };
  props.panels.forEach((panel, pi) => {
    const data = uPlot.join(panel.series.map((s) => [s.data.t, s.data.v] as uPlot.AlignedData));
    const div = document.createElement('div');
    div.className = 'panel';
    div.dataset.panel = panel.key;
    host.value!.appendChild(div);
    const last = pi === props.panels.length - 1;
    const u = new uPlot({
      width,
      height: 190,
      cursor: { sync: { key: sync.key, setSeries: false }, drag: { x: true, y: false, setScale: true }, points: { size: 8 } },
      scales: { x: { time: false, min: xRange[0], max: xRange[1] } },
      legend: { live: true },
      series: [
        { label: t('logs.time'), value: (_u, v) => (v == null ? '—' : logTime(v, 2)) },
        ...panel.series.map((s) => ({ label: s.label, stroke: s.color, width: 2, spanGaps: true, points: { show: false }, value: (_u: uPlot, v: number | null) => (v == null ? '—' : fmt(v)) })),
      ],
      axes: [
        { ...axis, show: true, size: last ? 36 : 24, values: (_u, vals) => vals.map((v) => (last ? logTime(v, 0) : '')) },
        { ...axis, label: panel.unit, labelSize: 18, size: 64, values: (_u, vals) => vals.map((v) => fmt(v)) },
      ],
      hooks: {
        drawClear: [bands],
        setScale: [(self, key) => {
          if (key !== 'x' || syncing) return;
          const min = self.scales.x.min!;
          const max = self.scales.x.max!;
          if (min === xRange[0] && max === xRange[1]) return;
          xRange = [min, max];
          syncing = true;
          for (const o of plots) if (o !== self) o.setScale('x', { min, max });
          syncing = false;
          emit('zoom', min, max);
        }],
        setCursor: [(self) => {
          if (self !== plots[0]) return;
          const left = self.cursor.left;
          emit('cursor', left == null || left < 0 ? undefined : self.posToVal(left, 'x'));
        }],
      },
    }, data, div);
    plots.push(u);
  });
}

const fmt = (v: number) => {
  const a = Math.abs(v);
  return a !== 0 && (a < 0.01 || a >= 1e6) ? v.toExponential(2) : a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(2);
};

/** New data for the same panels (after a zoom): update in place so the cursor and zoom stay. */
function update() {
  if (plots.length !== props.panels.length || props.panels.some((p, i) => plots[i].series.length !== p.series.length + 1)) return build();
  props.panels.forEach((p, i) => plots[i].setData(uPlot.join(p.series.map((s) => [s.data.t, s.data.v] as uPlot.AlignedData)), false));
}

/** Layout key: which series are where. Data changes alone don't rebuild. */
const layoutKey = () => props.panels.map((p) => `${p.key}:${p.series.map((s) => `${s.key}/${s.color}`).join(',')}`).join('|');
let lastLayout = '';
watch(() => props.panels, () => {
  const k = layoutKey();
  if (k !== lastLayout) {
    lastLayout = k;
    nextTick(build);
  } else update();
});
watch(() => props.window, (w) => {
  if (!w) return;
  xRange = w;
  syncing = true;
  for (const p of plots) p.setScale('x', { min: w[0], max: w[1] });
  syncing = false;
  emit('zoom', w[0], w[1]);
});

function resetZoom() {
  xRange = [props.start, props.end];
  syncing = true;
  for (const p of plots) p.setScale('x', { min: props.start, max: props.end });
  syncing = false;
  emit('zoom', props.start, props.end);
}
defineExpose({ resetZoom });

let ro: ResizeObserver | undefined;
onMounted(() => {
  lastLayout = layoutKey();
  build();
  ro = new ResizeObserver(() => {
    const w = host.value?.clientWidth ?? 0;
    if (w && Math.abs(w - width) > 4) {
      width = w;
      for (const p of plots) p.setSize({ width: w, height: 190 });
    }
  });
  ro.observe(host.value!);
});
onBeforeUnmount(() => {
  ro?.disconnect();
  plots.forEach((p) => p.destroy());
});
</script>

<template>
  <div ref="host" class="plots" />
</template>

<style scoped>
.plots {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  min-width: 0;
}
.plots :deep(.u-legend) {
  color: var(--text);
  font-size: 0.8rem;
  text-align: left;
}
.plots :deep(.u-legend .u-value) {
  font-variant-numeric: tabular-nums;
}
.plots :deep(.u-select) {
  background: var(--accent-bg);
}
.plots :deep(.u-axis) {
  font-size: 0.75rem;
}
</style>
