<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { MAV_RESULT } from '@gcs/mavlink';
import { useLinkStore } from '../../stores/link.ts';
import { useParamsStore } from '../../stores/params.ts';
import MotorDiagram from '../../components/setup/MotorDiagram.vue';
import { MOTOR_DIAGRAMS_URL, useMotorLayout } from '../../components/setup/motors.ts';

const { t } = useI18n();
const link = useLinkStore();
const ps = useParamsStore();
const v = computed(() => link.vehicle);
const param = (n: string) => ps.params.get(n)?.value;

/** Motors per FRAME_CLASS (ArduPilot AP_Motors), for frames without a known layout. */
const MOTORS: Record<number, number> = { 1: 4, 2: 6, 3: 8, 4: 8, 5: 6, 7: 3, 10: 2, 12: 12, 14: 10 };
const { frameClass, layout, outputs } = useMotorLayout();

/**
 * One entry per motor test step (MAV_CMD_DO_MOTOR_TEST param1), in test order. With a known
 * layout each step names its motor number as the wiki diagrams do (quad X: A = motor 1,
 * B = motor 4...) and reads that motor's output; otherwise steps are only letters.
 */
interface Step {
  seq: number;
  letter: string;
  motor?: number;
  servo?: boolean;
  output?: number;
}
const steps = computed<Step[]>(() => {
  if (layout.value) {
    return layout.value.motors.map((m) => ({
      seq: m.testOrder,
      letter: String.fromCharCode(64 + m.testOrder),
      motor: m.number,
      servo: m.servo,
      output: outputs.value.get(m.number),
    }));
  }
  const n = MOTORS[frameClass.value ?? 0] ?? 4;
  return [...Array(n).keys()].map((i) => ({ seq: i + 1, letter: String.fromCharCode(65 + i), output: i + 1 }));
});
const label = (s: Step) =>
  s.servo ? t('setup.motors.testServo', { l: s.letter }) : s.motor ? t('setup.motors.testButton', { l: s.letter, n: s.motor }) : t('setup.motors.motor', { m: s.letter });

const propsOff = ref(false);
const throttle = ref(5);
const seconds = ref(2);
const result = ref<{ ok: boolean; text: string }>();

async function test(seq: number, n = 0) {
  result.value = undefined;
  const r = await link.call('motorTest', seq, throttle.value, seconds.value, n).catch(() => MAV_RESULT.MAV_RESULT_FAILED);
  const step = steps.value.find((s) => s.seq === seq);
  const what =
    n > 1
      ? t('setup.motors.all')
      : step?.servo
        ? t('setup.motors.resultServo', { l: step.letter })
        : step?.motor
          ? t('setup.motors.resultMotor', { l: step.letter, n: step.motor })
          : t('setup.motors.motor', { m: step?.letter ?? seq });
  result.value = r === MAV_RESULT.MAV_RESULT_ACCEPTED ? { ok: true, text: t('flight.done', { what }) } : { ok: false, text: t('flight.refused', { what, result: (MAV_RESULT[r] ?? r).toString().replace('MAV_RESULT_', '') }) };
}
const stop = () => link.call('motorTest', 1, 0, 0, 0);
const disabled = computed(() => !propsOff.value || !v.value || v.value.armed);
const pct = (us: number) => Math.min(100, Math.max(0, ((us - 1000) / 1000) * 100));
const pwm = (s: Step) => (s.output ? (v.value?.servo[s.output - 1] ?? 0) : 0);

/**
 * Idle output: MOT_PWM_MIN, or the throttle channel's minimum when that is 0
 * (AP_MotorsMulticopter::get_pwm_output_min). A motor above it is drawn spinning.
 */
const idle = computed(() => {
  const min = param('MOT_PWM_MIN') ?? param('Q_M_PWM_MIN') ?? 0;
  return min > 0 ? min : (param('RC3_MIN') ?? 1000);
});
const active = computed(() => steps.value.filter((s) => s.motor && !s.servo && pwm(s) > idle.value + 10).map((s) => s.motor!));
</script>

<template>
  <section class="card">
    <h2>{{ $t('setup.step.motors') }}</h2>
    <p class="warn-box">{{ $t('setup.motors.warning') }}</p>
    <div class="layout">
      <div class="main">
        <label class="confirm"><input v-model="propsOff" type="checkbox" /> {{ $t('setup.propsOff') }}</label>
        <div class="controls">
          <label>{{ $t('setup.motors.throttle') }} <input v-model.number="throttle" type="number" min="1" max="30" step="1" /> %</label>
          <label>{{ $t('setup.motors.duration') }} <input v-model.number="seconds" type="number" min="0.5" max="10" step="0.5" /> s</label>
        </div>
        <p class="muted">{{ $t('setup.motors.order') }}</p>
        <div class="buttons">
          <button v-for="s in steps" :key="s.seq" class="test" :aria-label="label(s)" :disabled="disabled" @click="test(s.seq)">
            <span class="letter">{{ s.letter }}</span>
            <span class="what">
              <span>{{ s.servo ? $t('setup.motors.servoShort') : s.motor ? $t('setup.motors.motorShort', { n: s.motor }) : $t('setup.motors.motor', { m: s.letter }) }}</span>
              <small>{{ s.output ? $t('setup.motors.outShort', { n: s.output }) : $t('setup.motors.noOut') }}</small>
            </span>
          </button>
        </div>
        <div class="buttons">
          <button :disabled="disabled" @click="test(1, steps.length)">{{ $t('setup.motors.all') }}</button>
          <button class="danger" :disabled="!v" @click="stop">{{ $t('setup.motors.stop') }}</button>
        </div>
        <p v-if="v?.armed" class="err">{{ $t('setup.motors.armed') }}</p>
        <p v-if="result" :class="result.ok ? 'ok-text' : 'err'">{{ result.text }}</p>
        <h3>{{ $t('setup.motors.outputs') }}</h3>
        <div class="outputs">
          <div v-for="s in steps" :key="s.seq" class="out">
            <span class="n">{{ s.letter }}</span>
            <span class="track"><span :style="{ width: `${pct(pwm(s))}%` }" /></span>
            <span class="us">{{ pwm(s) || '—' }}</span>
          </div>
        </div>
      </div>
      <div v-if="layout" class="diagram">
        <MotorDiagram :layout="layout" :outputs="outputs" :active="active" :clickable="!disabled" @select="test" />
        <a :href="MOTOR_DIAGRAMS_URL" target="_blank" rel="noopener" class="small">{{ $t('setup.motorDiagram.wiki') }}</a>
      </div>
      <div v-else class="diagram">
        <p class="muted small">{{ $t('setup.motorDiagram.none') }}</p>
        <a :href="MOTOR_DIAGRAMS_URL" target="_blank" rel="noopener" class="small">{{ $t('setup.motorDiagram.wiki') }}</a>
      </div>
    </div>
  </section>
</template>

<style scoped>
.warn-box {
  padding: 0.6rem 0.8rem;
  border-radius: 0.375rem;
  background: var(--warn-bg);
  color: var(--warn);
}
.layout {
  display: flex;
  flex-wrap: wrap;
  gap: 1rem 2rem;
  align-items: flex-start;
}
.main {
  flex: 1 1 26rem;
  min-width: 0;
}
.diagram {
  flex: 0 1 20rem;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.4rem;
  margin: 0.75rem auto 0;
}
.diagram p {
  text-align: center;
}
.small {
  font-size: 0.8rem;
}
.confirm {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  font-weight: 600;
  margin: 0.75rem 0;
}
.controls {
  display: flex;
  gap: 1.5rem;
  flex-wrap: wrap;
}
.controls label {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.875rem;
}
.controls input {
  width: 5rem;
}
.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin: 0.5rem 0;
}
.test {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  text-align: left;
  min-width: 8rem;
}
.test .letter {
  display: inline-grid;
  place-items: center;
  width: 1.6rem;
  height: 1.6rem;
  border-radius: 50%;
  background: var(--text);
  color: var(--card);
  font-weight: 700;
  flex: none;
}
.test .what {
  display: flex;
  flex-direction: column;
  line-height: 1.2;
}
.test small {
  color: var(--muted);
  font-size: 0.72rem;
}
h3 {
  font-size: 0.9rem;
  margin: 1rem 0 0.25rem;
}
.err {
  color: var(--error);
}
.ok-text {
  color: var(--ok);
}
.outputs {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
  gap: 0.35rem 1.5rem;
}
.out {
  display: grid;
  grid-template-columns: 1.5rem 1fr 3rem;
  gap: 0.5rem;
  align-items: center;
  font-size: 0.8rem;
}
.n,
.us {
  font-family: var(--mono);
}
.track {
  height: 0.7rem;
  background: var(--border);
  border-radius: 0.2rem;
  overflow: hidden;
}
.track > span {
  display: block;
  height: 100%;
  background: var(--accent);
}
</style>
