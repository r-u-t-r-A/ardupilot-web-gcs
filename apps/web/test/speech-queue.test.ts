import { expect, it } from 'vitest';
import { SpeechQueue } from '../src/speech-queue.ts';

function setup() {
  const log: string[] = [];
  const s = { t: 0, done: () => undefined as void };
  const q = new SpeechQueue({ speak: (text, done) => { log.push(text); s.done = done; }, cancel: () => log.push('(cancel)') }, () => s.t);
  return { q, log, s };
}

it('skips values while something is said, instead of queueing old ones', () => {
  const { q, log, s } = setup();
  q.say('14', 'value');
  q.say('15', 'value');
  s.done();
  expect(log).toEqual(['14']);
  q.say('16', 'value');
  expect(log).toEqual(['14', '16']);
});

it('a warning interrupts values; values never interrupt a warning', () => {
  const { q, log } = setup();
  q.say('14', 'value');
  q.say('Low speed, 9', 'lowSpeed');
  q.say('9', 'value');
  expect(log).toEqual(['14', '(cancel)', 'Low speed, 9']);
});

it('repeated low-speed warnings do not starve an alert, and old messages are dropped', () => {
  const { q, log, s } = setup();
  q.say('Low speed, 9', 'lowSpeed');
  q.say('RTL', 'announcement');
  q.say('Power check', 'alert');
  q.say('Low speed, 8', 'lowSpeed');
  s.done();
  expect(log).toEqual(['Low speed, 9', 'Power check']);
  s.t = 20_000;
  s.done();
  expect(log).toHaveLength(2);
});

it('recovers when the browser never reports the end, and ignores late reports', () => {
  const { q, log, s } = setup();
  q.say('a', 'alert');
  const late = s.done;
  s.t = 20_000;
  q.say('b', 'value');
  late();
  q.say('c', 'value');
  expect(log).toEqual(['a', '(cancel)', 'b']);
});
