<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { LayoutMotor, MotorLayout } from '@gcs/vehicle';

/**
 * Top view of a multicopter frame, nose up, drawn like the ArduPilot wiki's motor order
 * diagrams: motor numbers in the props, motor test letters beside them, spin direction arrows.
 */
const props = defineProps<{
  layout: MotorLayout;
  /** Motor numbers whose output is above idle: drawn spinning. */
  active?: number[];
  /** Motor number -> output, for the tooltips. */
  outputs?: Map<number, number>;
  /** Clicking a motor emits `select` with its test order. */
  clickable?: boolean;
}>();
const emit = defineEmits<{ select: [testOrder: number] }>();
const { t } = useI18n();

const R = 92; // arm length in SVG units
const letter = (m: LayoutMotor) => String.fromCharCode(64 + m.testOrder);

interface Drawn {
  m: LayoutMotor;
  cx: number;
  cy: number;
  r: number;
  /** Letter badge centre. */
  bx: number;
  by: number;
}

const arms = computed(() => {
  const seen = new Map<string, { x: number; y: number }>();
  for (const m of props.layout.motors) if (!m.servo) seen.set(`${m.x.toFixed(3)},${m.y.toFixed(3)}`, { x: m.x * R, y: -m.y * R });
  return [...seen.values()];
});

const drawn = computed<Drawn[]>(() => {
  // Props as big as the closest pair of arm ends allows
  const ends = arms.value;
  let dmin = Infinity;
  for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) dmin = Math.min(dmin, Math.hypot(ends[i].x - ends[j].x, ends[i].y - ends[j].y));
  const base = Math.max(14, Math.min(30, dmin * 0.42));
  return props.layout.motors.map((m) => {
    const x = m.x * R;
    const y = -m.y * R;
    const len = Math.hypot(x, y) || 1;
    const [ux, uy] = [x / len, y / len];
    if (m.servo) return { m, cx: x, cy: y, r: 9, bx: x + 22, by: y };
    let r = base;
    let [cx, cy] = [x, y];
    if (m.stacked > 1) {
      // Coaxial motors: side by side across the arm, in motor number order
      const group = props.layout.motors.filter((o) => !o.servo && Math.hypot(o.x - m.x, o.y - m.y) < 1e-3).map((o) => o.number).sort((a, b) => a - b);
      r = base * 0.75;
      const off = (group.indexOf(m.number) - (group.length - 1) / 2) * r * 1.15;
      cx += -uy * off;
      cy += ux * off;
    }
    return { m, cx, cy, r, bx: cx + ux * (r + 11), by: cy + uy * (r + 11) };
  });
});

/** Two arcs inside the prop disc, with arrowheads in the direction of rotation. */
function spinPaths(d: Drawn): { arc: string; head: string }[] {
  const cw = d.m.spin === 'cw';
  const ra = d.r * 0.78;
  const span = (55 * Math.PI) / 180;
  return [-Math.PI / 2, Math.PI / 2].map((mid) => {
    // SVG angles grow clockwise on screen (y points down)
    const [a0, a1] = cw ? [mid - span, mid + span] : [mid + span, mid - span];
    const p = (a: number) => [d.cx + ra * Math.cos(a), d.cy + ra * Math.sin(a)];
    const [sx, sy] = p(a0);
    const [ex, ey] = p(a1);
    const dir = cw ? 1 : -1;
    const [tx, ty] = [-Math.sin(a1) * dir, Math.cos(a1) * dir]; // tangent at the end
    const [nx, ny] = [Math.cos(a1), Math.sin(a1)]; // outward normal
    const h = Math.max(3, d.r * 0.2);
    const head = [
      [ex + tx * h, ey + ty * h],
      [ex - nx * h * 0.8, ey - ny * h * 0.8],
      [ex + nx * h * 0.8, ey + ny * h * 0.8],
    ];
    return {
      arc: `M${sx.toFixed(1)} ${sy.toFixed(1)}A${ra.toFixed(1)} ${ra.toFixed(1)} 0 0 ${cw ? 1 : 0} ${ex.toFixed(1)} ${ey.toFixed(1)}`,
      head: head.map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join(' '),
    };
  });
}

function tooltip(m: LayoutMotor): string {
  const out = props.outputs?.get(m.number);
  const parts = [
    m.servo ? t('setup.motorDiagram.servo', { l: letter(m) }) : t('setup.motorDiagram.motor', { l: letter(m), n: m.number }),
    m.spin ? t(`setup.motorDiagram.${m.spin}`) : '',
    out ? t('setup.motorDiagram.output', { n: out }) : t('setup.motorDiagram.noOutput'),
  ];
  return parts.filter(Boolean).join(' · ');
}

const isActive = (m: LayoutMotor) => !!props.active?.includes(m.number);
const hasSpin = computed(() => props.layout.motors.some((m) => m.spin));
const description = computed(() =>
  t('setup.motorDiagram.alt', {
    frame: `${props.layout.className} ${props.layout.typeName}`,
    motors: props.layout.motors.map((m) => `${letter(m)} ${m.servo ? 'S' : m.number}`).join(', '),
  }),
);
</script>

<template>
  <figure class="motor-diagram">
    <div class="front" aria-hidden="true">▲ {{ $t('setup.motorDiagram.front') }}</div>
    <svg viewBox="-150 -150 300 300" role="img" :aria-label="description">
      <line v-for="(a, i) in arms" :key="i" class="arm" x1="0" y1="0" :x2="a.x" :y2="a.y" />
      <rect class="body" x="-20" y="-26" width="40" height="52" rx="8" />
      <path class="nose" d="M0 -18 L9 -4 L-9 -4 Z" />
      <g
        v-for="d in drawn"
        :key="d.m.number"
        class="motor"
        :class="[d.m.spin ?? 'unknown', { active: isActive(d.m), clickable, servo: d.m.servo }]"
        :data-motor="d.m.number"
        :data-letter="letter(d.m)"
        @click="clickable && emit('select', d.m.testOrder)"
      >
        <title>{{ tooltip(d.m) }}</title>
        <template v-if="d.m.servo">
          <rect class="disc" :x="d.cx - 13" :y="d.cy - 8" width="26" height="16" rx="3" />
          <text class="num small" :x="d.cx" :y="d.cy">S</text>
        </template>
        <template v-else>
          <circle class="disc" :cx="d.cx" :cy="d.cy" :r="d.r" />
          <g v-if="d.m.spin" class="spin">
            <template v-for="(p, i) in spinPaths(d)" :key="i">
              <path class="arc" :d="p.arc" />
              <polygon class="head" :points="p.head" />
            </template>
          </g>
          <text class="num" :class="{ small: d.r < 20 }" :x="d.cx" :y="d.cy">{{ d.m.number }}</text>
        </template>
        <circle class="badge" :cx="d.bx" :cy="d.by" r="9" />
        <text class="letter" :x="d.bx" :y="d.by">{{ letter(d.m) }}</text>
      </g>
    </svg>
    <figcaption>
      <span v-if="hasSpin" class="legend">
        <span class="swatch cw" />{{ $t('setup.motorDiagram.cw') }}
        <span class="swatch ccw" />{{ $t('setup.motorDiagram.ccw') }}
      </span>
      <span class="legend">
        <span class="key-num">1</span>{{ $t('setup.motorDiagram.numberKey') }}
        <span class="key-letter">A</span>{{ $t('setup.motorDiagram.letterKey') }}
      </span>
    </figcaption>
  </figure>
</template>

<style scoped>
.motor-diagram {
  --cw: #f0904a;
  --ccw: #a07cff;
  margin: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.25rem;
  width: 100%;
  max-width: 20rem;
}
@media (prefers-color-scheme: light) {
  .motor-diagram {
    --cw: #c45a12;
    --ccw: #6a3fd0;
  }
}
.front {
  font-size: 0.75rem;
  font-weight: 600;
  letter-spacing: 0.05em;
  color: var(--muted);
  text-transform: uppercase;
}
svg {
  width: 100%;
  height: auto;
  display: block;
}
.arm {
  stroke: var(--border);
  stroke-width: 7;
  stroke-linecap: round;
}
.body {
  fill: var(--panel);
  stroke: var(--muted);
  stroke-width: 1.5;
}
.nose {
  fill: var(--accent);
}
.disc {
  fill: var(--card);
  stroke: var(--muted);
  stroke-width: 2;
}
.cw .disc {
  fill: color-mix(in srgb, var(--cw) 16%, var(--card));
  stroke: var(--cw);
}
.ccw .disc {
  fill: color-mix(in srgb, var(--ccw) 16%, var(--card));
  stroke: var(--ccw);
}
.arc {
  fill: none;
  stroke-width: 2;
}
.cw .arc {
  stroke: var(--cw);
}
.ccw .arc {
  stroke: var(--ccw);
}
.cw .head {
  fill: var(--cw);
}
.ccw .head {
  fill: var(--ccw);
}
.num,
.letter {
  text-anchor: middle;
  dominant-baseline: central;
  fill: var(--text);
  font-weight: 700;
  pointer-events: none;
}
.num {
  font-size: 18px;
}
.num.small {
  font-size: 12px;
}
.badge {
  fill: var(--text);
}
.letter {
  font-size: 11px;
  fill: var(--card);
}
.motor.active .disc {
  stroke-width: 4;
}
.motor.active.cw .disc {
  fill: color-mix(in srgb, var(--cw) 45%, var(--card));
}
.motor.active.ccw .disc,
.motor.active.unknown .disc {
  fill: color-mix(in srgb, var(--ccw) 45%, var(--card));
}
.motor.active .badge {
  fill: var(--accent);
}
.spin {
  transform-box: fill-box;
  transform-origin: center;
}
.motor.active.cw .spin {
  animation: spin 0.8s linear infinite;
}
.motor.active.ccw .spin {
  animation: spin 0.8s linear infinite reverse;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .motor.active .spin {
    animation: none;
  }
}
.motor.clickable {
  cursor: pointer;
}
.motor.clickable:hover .disc {
  stroke: var(--accent);
}
figcaption {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.2rem;
  font-size: 0.75rem;
  color: var(--muted);
}
.legend {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.3rem;
}
.swatch {
  display: inline-block;
  width: 0.7rem;
  height: 0.7rem;
  border-radius: 50%;
  border: 2px solid;
  margin-left: 0.4rem;
}
.swatch.cw {
  border-color: var(--cw);
}
.swatch.ccw {
  border-color: var(--ccw);
}
.key-num,
.key-letter {
  display: inline-grid;
  place-items: center;
  width: 1.1rem;
  height: 1.1rem;
  border-radius: 50%;
  font-weight: 700;
  font-size: 0.65rem;
  margin-left: 0.4rem;
}
.key-num {
  border: 2px solid var(--muted);
  color: var(--text);
}
.key-letter {
  background: var(--text);
  color: var(--card);
}
</style>
