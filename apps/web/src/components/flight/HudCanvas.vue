<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { hasBatteryMonitor, type VehicleState } from '@gcs/vehicle';

/**
 * Artificial horizon / primary flight display.
 * Canvas is sized in device pixels (sharp on HiDPI) and redrawn at most once per animation
 * frame, only when the vehicle snapshot changes.
 */
const props = defineProps<{ vehicle: VehicleState | null }>();

const canvas = ref<HTMLCanvasElement>();
let raf = 0;
let ro: ResizeObserver | undefined;

const SKY_TOP = '#1d63b3';
const SKY_BOTTOM = '#8ec1ef';
const GROUND_TOP = '#8a5a32';
const GROUND_BOTTOM = '#4a2f18';
const FG = '#ffffff';
const ACCENT = '#ffd23f';
const DEG = Math.PI / 180;

function schedule() {
  if (!raf) raf = requestAnimationFrame(draw);
}

function draw() {
  raf = 0;
  const c = canvas.value;
  if (!c) return;
  const dpr = window.devicePixelRatio || 1;
  const cssW = c.clientWidth;
  const cssH = c.clientHeight;
  if (!cssW || !cssH) return;
  if (c.width !== Math.round(cssW * dpr) || c.height !== Math.round(cssH * dpr)) {
    c.width = Math.round(cssW * dpr);
    c.height = Math.round(cssH * dpr);
  }
  const ctx = c.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = cssW;
  const H = cssH;
  const v = props.vehicle;
  const roll = v?.attitude.roll ?? 0;
  const pitch = v?.attitude.pitch ?? 0;
  const heading = v ? (v.attitude.yaw + 360) % 360 : 0; // compass heading, as Mission Planner's HUD
  const ppd = H / 50; // pixels per degree of pitch
  const font = (px: number, weight = 600) => `${weight} ${px}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  const fs = Math.max(10, Math.round(H / 22));
  const tapeH = Math.max(fs * 1.9, H * 0.1);
  const barH = fs * 1.7;

  // ---- horizon (rotates with roll, shifts with pitch) ----
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.rotate(-roll * DEG);
  ctx.translate(0, pitch * ppd);
  const big = Math.hypot(W, H) * 2;
  const sky = ctx.createLinearGradient(0, -H, 0, 0);
  sky.addColorStop(0, SKY_TOP);
  sky.addColorStop(1, SKY_BOTTOM);
  ctx.fillStyle = sky;
  ctx.fillRect(-big, -big, big * 2, big);
  const ground = ctx.createLinearGradient(0, 0, 0, H);
  ground.addColorStop(0, GROUND_TOP);
  ground.addColorStop(1, GROUND_BOTTOM);
  ctx.fillStyle = ground;
  ctx.fillRect(-big, 0, big * 2, big);
  ctx.strokeStyle = FG;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-big, 0);
  ctx.lineTo(big, 0);
  ctx.stroke();
  ctx.restore();

  // pitch ladder, kept between the heading tape and the status bar
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, tapeH + fs * 1.5, W, H - barH - tapeH - fs * 1.5);
  ctx.clip();
  ctx.translate(W / 2, H / 2);
  ctx.rotate(-roll * DEG);
  ctx.translate(0, pitch * ppd);
  ctx.strokeStyle = FG;
  ctx.lineWidth = 1.5;
  ctx.fillStyle = FG;
  ctx.font = font(fs * 0.8, 500);
  ctx.textBaseline = 'middle';
  for (let p = -90; p <= 90; p += 5) {
    if (p === 0 || Math.abs(p - pitch) > 30) continue;
    const y = -p * ppd;
    const half = p % 10 === 0 ? W * 0.12 : W * 0.05;
    ctx.beginPath();
    ctx.moveTo(-half, y);
    ctx.lineTo(half, y);
    ctx.stroke();
    if (p % 10 === 0) {
      ctx.textAlign = 'right';
      ctx.fillText(String(Math.abs(p)), -half - 4, y);
      ctx.textAlign = 'left';
      ctx.fillText(String(Math.abs(p)), half + 4, y);
    }
  }
  ctx.restore();

  // ---- roll scale (fixed) + pointer (rotates) ----
  const R = Math.min(W, H) * 0.38;
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.strokeStyle = FG;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, R, (-90 - 60) * DEG, (-90 + 60) * DEG);
  ctx.stroke();
  for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
    const len = a % 30 === 0 ? R * 0.1 : R * 0.06;
    const t = (a - 90) * DEG;
    ctx.beginPath();
    ctx.moveTo(Math.cos(t) * R, Math.sin(t) * R);
    ctx.lineTo(Math.cos(t) * (R + len), Math.sin(t) * (R + len));
    ctx.stroke();
  }
  ctx.rotate(-roll * DEG);
  ctx.fillStyle = ACCENT;
  ctx.beginPath();
  ctx.moveTo(0, -R + 2);
  ctx.lineTo(-R * 0.06, -R + R * 0.11);
  ctx.lineTo(R * 0.06, -R + R * 0.11);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // ---- aircraft symbol (fixed) ----
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  const s = Math.min(W, H) * 0.1;
  ctx.beginPath();
  ctx.moveTo(-s * 2, 0);
  ctx.lineTo(-s * 0.7, 0);
  ctx.lineTo(-s * 0.35, s * 0.35);
  ctx.lineTo(0, 0);
  ctx.lineTo(s * 0.35, s * 0.35);
  ctx.lineTo(s * 0.7, 0);
  ctx.lineTo(s * 2, 0);
  ctx.stroke();
  ctx.restore();

  // ---- heading tape (top) ----
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(0, 0, W, tapeH);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, W, tapeH);
  ctx.clip();
  const ppdH = W / 90; // 90° of heading across the width
  ctx.strokeStyle = FG;
  ctx.fillStyle = FG;
  ctx.lineWidth = 1.5;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = font(fs * 0.8, 500);
  const start = Math.floor((heading - 50) / 5) * 5;
  for (let h = start; h <= heading + 50; h += 5) {
    const x = W / 2 + (h - heading) * ppdH;
    const hh = ((h % 360) + 360) % 360;
    const major = hh % 10 === 0;
    ctx.beginPath();
    ctx.moveTo(x, tapeH);
    ctx.lineTo(x, tapeH - (major ? tapeH * 0.35 : tapeH * 0.2));
    ctx.stroke();
    if (hh % 30 === 0) {
      const label = ({ 0: 'N', 90: 'E', 180: 'S', 270: 'W' } as Record<number, string>)[hh] ?? String(hh);
      ctx.fillText(label, x, tapeH * 0.12);
    }
  }
  ctx.restore();
  // heading readout
  const boxW = fs * 3.4;
  ctx.fillStyle = '#000';
  ctx.strokeStyle = FG;
  ctx.lineWidth = 1.5;
  ctx.fillRect(W / 2 - boxW / 2, tapeH, boxW, fs * 1.4);
  ctx.strokeRect(W / 2 - boxW / 2, tapeH, boxW, fs * 1.4);
  ctx.fillStyle = FG;
  ctx.font = font(fs);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(`${Math.round(heading) % 360}°`.padStart(4, '0'), W / 2, tapeH + fs * 0.72);

  // ---- speed (left) and altitude (right) boxes ----
  const isPlane = v?.firmware === 'plane';
  const spd = v ? (isPlane ? v.hud.airspeed : v.hud.groundspeed) : 0;
  const box = (x: number, label: string, value: string, align: 'left' | 'right') => {
    const bw = fs * 4.6;
    const bh = fs * 2.4;
    const bx = align === 'left' ? x : x - bw;
    const by = H / 2 - bh / 2;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeStyle = FG;
    ctx.strokeRect(bx, by, bw, bh);
    ctx.fillStyle = FG;
    ctx.textAlign = 'center';
    ctx.font = font(fs * 0.6, 500);
    ctx.fillText(label, bx + bw / 2, by + bh * 0.25);
    ctx.font = font(fs * 1.05);
    ctx.fillText(value, bx + bw / 2, by + bh * 0.66);
  };
  box(8, isPlane ? 'AS m/s' : 'GS m/s', spd.toFixed(1), 'left');
  box(W - 8, 'ALT m', (v?.position.altRel ?? 0).toFixed(1), 'right');
  if (v) {
    ctx.font = font(fs * 0.75, 500);
    ctx.textAlign = 'right';
    ctx.fillStyle = FG;
    const vs = v.hud.climb;
    ctx.fillText(`${vs >= 0 ? '▲' : '▼'} ${Math.abs(vs).toFixed(1)} m/s`, W - 8, H / 2 + fs * 2);
  }

  // ---- status line (bottom) ----
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fillRect(0, H - barH, W, barH);
  ctx.textBaseline = 'middle';
  const y = H - barH / 2;
  if (!v) {
    ctx.fillStyle = FG;
    ctx.textAlign = 'center';
    ctx.font = font(fs);
    ctx.fillText('NO VEHICLE', W / 2, y);
    return;
  }
  ctx.font = font(fs);
  ctx.textAlign = 'left';
  ctx.fillStyle = FG;
  ctx.fillText(v.modeName, 8, y);
  ctx.textAlign = 'center';
  ctx.fillStyle = v.armed ? '#ff5d5d' : '#3ccf7e';
  ctx.fillText(v.armed ? 'ARMED' : 'DISARMED', W / 2, y);
  ctx.textAlign = 'right';
  ctx.fillStyle = FG;
  ctx.font = font(fs * 0.85, 500);
  const gps = v.gps.fixType >= 3 ? `${v.gps.fixType >= 4 ? 'DGPS' : '3D'} ${v.gps.satellites}` : v.gps.fixType === 2 ? '2D' : 'NO GPS';
  ctx.fillText(`${hasBatteryMonitor(v) ? `${v.battery.voltage.toFixed(1)} V   ` : ''}${gps}`, W - 8, y);
}

watch(() => props.vehicle, schedule);
onMounted(() => {
  ro = new ResizeObserver(schedule);
  if (canvas.value) ro.observe(canvas.value);
  // devicePixelRatio changes when the window moves between monitors or the page is zoomed
  matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener('change', schedule, { once: true });
  schedule();
});
onBeforeUnmount(() => {
  ro?.disconnect();
  cancelAnimationFrame(raf);
});
</script>

<template>
  <canvas ref="canvas" class="hud" role="img" :aria-label="vehicle ? $t('flight.hudLabel', { roll: vehicle.attitude.roll.toFixed(0), pitch: vehicle.attitude.pitch.toFixed(0) }) : $t('link.noVehicle')" />
</template>

<style scoped>
.hud {
  display: block;
  width: 100%;
  aspect-ratio: 4 / 3;
  border-radius: 0.5rem;
  background: #000;
}
</style>
