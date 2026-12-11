import { expect, test } from 'vitest';
import { fallbackOpener, needsEmpathy, opensWithEmpathy, prependOpener, validateOpener } from '../../src/pipeline/stages/empathy.js';

// Owner request 2026-10-12: frustrated / dissatisfied / disappointed members
// get their feelings acknowledged BEFORE the solution or next instruction.

test.each([
  { emotional: true, sentiment: 'frustrated', sentimentScore: -0.5 },
  { emotional: false, sentiment: 'frustrated', sentimentScore: -0.3 }, // mild disappointment
  { emotional: true, sentiment: 'angry', sentimentScore: -0.85 },
  { emotional: true, sentiment: 'critical', sentimentScore: -1 },
  { emotional: true, sentiment: 'neutral', sentimentScore: -0.2 }, // fields disagree → still acknowledge
] as const)('needs empathy: %o', (e) => {
  expect(needsEmpathy(e)).toBe(true);
});

test.each([
  { emotional: false, sentiment: 'neutral', sentimentScore: 0 },
  { emotional: false, sentiment: 'positive', sentimentScore: 0.8 },
  { emotional: true, sentiment: 'positive', sentimentScore: 0.9 }, // excited, not upset
] as const)('no empathy needed: %o', (e) => {
  expect(needsEmpathy(e)).toBe(false);
});

test.each([
  "I'm sorry for the delay with your withdrawal. In order to check the status, may I have your username?",
  'I understand how frustrating this is. Here are the steps: 1. Log in.',
  'I completely understand — let me explain how it works.',
  'Paumanhin po sa pagkaantala ng inyong withdrawal. Upang masuri…',
  'Naiintindihan ko po kung gaano ito nakakainis. Pakibigay po ang username.',
  'Pasensya na po talaga sa abala — narito po ang steps.',
])('already opens with empathy: %s', (t) => {
  expect(opensWithEmpathy(t)).toBe(true);
});

test.each([
  'To deposit, log in, tap Deposit, choose GCash. Sorry for the trouble!', // apology buried at the end
  'Thanks for reaching out! Let me connect you with a teammate who can help.',
  'Games are based on RNG and are not manipulated.',
  'To understand the issue better, please send a screenshot.', // "understand" without "I"
  'Para po masuri ang katayuan ng inyong transaksyon, maaari ko po bang hingin ang inyong username?',
])('does NOT open with empathy: %s', (t) => {
  expect(opensWithEmpathy(t)).toBe(false);
});

test.each([
  "I'm sorry you're going through this — I understand how frustrating it is.",
  'Naiintindihan ko po ang inyong pagkadismaya, at pasensya na po.',
])('valid opener: %s', (t) => {
  expect(validateOpener(t)).toEqual({ ok: true });
});

test.each([
  ['', 'empty'],
  ["I'm sorry, your withdrawal will arrive within 5 minutes.", 'has-number'],
  ["I'm sorry — you'll get a refund for this.", 'promise'],
  ["As a VIP member, I'm sorry for this.", 'tier-leak'],
  ["I'm sorry, that was our mistake.", 'fault-admission'],
  ["I'm sorry — can you tell me more?", 'asks-question'],
  ["I'm sorry, see https://example.com.", 'has-link'],
  ['Here is how to deposit.', 'not-empathetic'],
  ['I understand. '.repeat(30), 'too-long'],
])('rejects opener %s → %s', (t, why) => {
  expect(validateOpener(t)).toEqual({ ok: false, why });
});

test('fallback opener: right language, disappointment-aware, never repeats the last bot opening', () => {
  const en = fallbackOpener('en', 'this is so slow', 0);
  expect(opensWithEmpathy(en)).toBe(true);
  expect(validateOpener(en).ok).toBe(true);
  expect(fallbackOpener('en', 'honestly I am disappointed', 0)).toMatch(/disappoint/i);
  expect(fallbackOpener('tl', 'nakakadismaya kayo', 0)).toMatch(/dismaya/i);
  expect(fallbackOpener('tl', 'ang tagal', 1)).toMatch(/po/);
  const again = fallbackOpener('en', 'still slow', 0, `${en} Here are the steps.`);
  expect(again).not.toBe(en);
});

test('every fallback opener passes its own validator', () => {
  for (const lang of ['en', 'tl']) {
    for (const txt of ['annoyed', 'disappointed']) {
      for (let seed = 0; seed < 3; seed++) expect(validateOpener(fallbackOpener(lang, txt, seed))).toEqual({ ok: true });
    }
  }
});

test('prependOpener keeps prose flowing and gives a list its own paragraph', () => {
  expect(prependOpener('I hear you.', 'To deposit, log in.')).toBe('I hear you. To deposit, log in.');
  expect(prependOpener('I hear you.', '1. Log in\n2. Tap Deposit')).toBe('I hear you.\n\n1. Log in\n2. Tap Deposit');
});
