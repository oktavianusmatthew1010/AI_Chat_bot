// ReqAI 2026-11-16 batch 3: TKT-1087 (#156079), TKT-1089/1090 (#156361).
import { describe, it, expect } from 'vitest';
import { unclearAckOpener, asksBankLaunchTiming, BANK_LAUNCH_UNKNOWN } from '../../src/pipeline/stages/clarify-first.js';

describe('TKT-1087 #156079 an "ok / sige" opener that answers nothing → ask what they mean', () => {
  it('unclear openers', () => {
    for (const t of ['Ok Hanggang u. Lng kyo', 'Cge pasa u s akin', 'Ok lang kung ayw']) expect(unclearAckOpener(t)).toBe(true);
  });
  it('not thanks, goodbyes, waiting, received, a question or a named concern', () => {
    for (const t of ['ok gud am...tenk u❤️', 'ok napo ba', 'Cge poh man salamt', 'Ok mg hihintay ako nng 3 to 5 days', 'Ok na po nakuha Kona po',
      'OK po.. Sana manali ako😊', 'SIGE PO SEE U TOMORROW', 'ok po', 'Ok', 'ok po deposit ko', 'sige po paano mag withdraw', 'ok hindi pumasok', 'Ok hanggang kailan?'])
      expect(unclearAckOpener(t)).toBe(false);
  });
});

describe('TKT-1089/1090 #156361 when will bank deposits / withdrawals come → no date, e-wallet only', () => {
  const afterBank = 'You can deposit quickly and easily using GCash or PayMaya. Deposits via other banks are not available yet, but they will be introduced soon.';
  it('asked right after our bank answer, or with the bank named', () => {
    expect(asksBankLaunchTiming('What month it should be', afterBank)).toBe(true);
    expect(asksBankLaunchTiming('Lsunching of bank deposit or withdrawal', 'Which month are you asking about?')).toBe(true);
    expect(asksBankLaunchTiming('kailan magkakaroon ng bank deposit?', '')).toBe(true);
  });
  it('not the member\'s own transaction, a complaint, or "when" with no bank in sight', () => {
    expect(asksBankLaunchTiming('Hnggng kailan aq maghhntay. Nakafloating sa bank niu', '')).toBe(false);
    expect(asksBankLaunchTiming('i really dont understand why you still have issue when deposit', afterBank)).toBe(false);
    expect(asksBankLaunchTiming('when will my bank withdrawal arrive', '')).toBe(false);
    expect(asksBankLaunchTiming('What month it should be', 'The Daily Free promotion runs every day.')).toBe(false);
  });
  it('the reply gives no month', () => {
    expect(BANK_LAUNCH_UNKNOWN.en).toMatch(/unable to determine when/);
    expect(BANK_LAUNCH_UNKNOWN.en).not.toMatch(/\bsoon\b|January|February|December|month/i);
  });
});
