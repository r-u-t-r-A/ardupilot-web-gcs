<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useLinkStore } from '../stores/link.ts';
import { useAlertsStore } from '../stores/alerts.ts';
import { useJoystickStore } from '../stores/joystick.ts';
import { speechBlocked, speechSupported, testVoice, voice } from '../speech.ts';
import { versionString } from '../format.ts';

const link = useLinkStore();
const { t } = useI18n();
const alerts = useAlertsStore();
const joy = useJoystickStore();
function toggleVoice() {
  if (speechBlocked.value && !voice.muted) testVoice(t('voice.test')); // this click allows speech
  else voice.muted = !voice.muted;
}
const status = computed(() => {
  if (link.connection !== 'connected') return 'disconnected';
  return link.snapshot?.status ?? 'waiting';
});
const statusKey = computed(() => (status.value === 'waiting' ? 'waiting_status' : status.value));
</script>

<template>
  <footer class="status-bar">
    <span class="dot" :class="status" />
    <span>{{ $t(`link.${statusKey}`) }}</span>
    <template v-if="link.snapshot && link.connection === 'connected'">
      <span>{{ $t('link.msgsPerSec', { n: link.snapshot.messagesPerSecond }) }}</span>
      <span :class="{ warn: link.snapshot.crcErrors > 0 }">{{ $t('link.crcErrors', { n: link.snapshot.crcErrors }) }}</span>
      <span v-if="link.vehicle?.version">{{ versionString(link.vehicle.version) }}</span>
    </template>
    <span v-if="link.error" class="error">{{ link.error }}</span>
    <RouterLink v-if="alerts.active.length" to="/flight" class="alert-link" :class="{ error: alerts.active.some((a) => a.level === 'critical') }">
      ⚠ {{ $t('alerts.activeCount', alerts.active.length) }}
    </RouterLink>
    <span v-if="joy.active" class="joystick" :class="{ warn: joy.notFollowed.length || status === 'lost' }">
      <RouterLink to="/joystick">{{ $t('joystick.active') }}</RouterLink>
      <button @click="joy.release()">{{ $t('joystick.release') }}</button>
    </span>
    <RouterLink v-else-if="joy.lost" to="/joystick" class="error alert-link">⚠ {{ $t('joystick.say.lost') }}</RouterLink>
    <button v-if="speechSupported" class="mute" :class="{ blocked: speechBlocked && !voice.muted }" :aria-pressed="voice.muted" :title="$t('alerts.mute')" @click="toggleVoice">
      {{ voice.muted ? $t('alerts.voiceOff') : speechBlocked ? $t('voice.blocked') : $t('alerts.voiceOn') }}
    </button>
  </footer>
</template>

<style scoped>
.status-bar {
  display: flex;
  align-items: center;
  gap: 1.25rem;
  padding: 0.35rem 1rem;
  font-size: 0.8rem;
  color: var(--muted);
  border-top: 1px solid var(--border);
  background: var(--panel);
  font-variant-numeric: tabular-nums;
}
.dot {
  width: 0.6rem;
  height: 0.6rem;
  border-radius: 50%;
  background: var(--muted);
  margin-right: -0.75rem;
}
.dot.connected { background: var(--ok); }
.dot.waiting { background: var(--warn); }
.dot.lost { background: var(--error); }
.alert-link { color: var(--warn); font-weight: 600; }
.joystick { display: flex; gap: 0.5rem; align-items: center; font-weight: 600; color: var(--ok); }
.joystick a { color: inherit; }
.joystick button { padding: 0 0.5rem; font-size: 0.75rem; }
.joystick.warn { color: var(--warn); }
.mute { margin-left: auto; padding: 0 0.5rem; font-size: 0.75rem; color: var(--muted); }
.mute.blocked { color: var(--warn); }
.warn { color: var(--warn); }
.error, .alert-link.error { color: var(--error); }
</style>
