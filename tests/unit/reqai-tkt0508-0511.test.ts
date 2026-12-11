// ReqAI TKT-0508..0511 (ROLLPH / BAYPH, 2026-10-30 night).
import { expect, test } from 'vitest';
import { bareStillNothing, gmailRegisterTrouble, GMAIL_REGISTER_SCREENSHOT_ASK } from '../../src/pipeline/stages/conversation.js';
import { DEP_HISTORY_COMPLETED_NOT_CREDITED_RE, depHistoryCompletedHandoffReply } from '../../src/pipeline/stages/deposit-check.js';

test('TKT-0511: "Wala Hanggang ngayon" as an opener has nothing to go on', () => {
  for (const t of ['Wala Hanggang ngayon', 'wala pa rin po', 'still nothing']) expect(bareStillNothing(t), t).toBe(true);
  for (const t of ['wala', 'wala po akong username', 'wala pa rin yung withdrawal ko']) expect(bareStillNothing(t), t).toBe(false);
});
test('TKT-0509: Gmail registration not working → the screenshot ask', () => {
  for (const t of ['Bakit hindi nagana Mag register sa Gmail account', 'cannot sign up with google']) expect(gmailRegisterTrouble(t), t).toBe(true);
  expect(gmailRegisterTrouble('paano mag register gamit gmail')).toBe(false);
  expect(GMAIL_REGISTER_SCREENSHOT_ASK.en).toMatch(/^To better assist you, may I kindly request that you provide a screenshot of the issue you encountered while trying to register using your Gmail account\?/);
});
test('TKT-0508: a Completed deposit row the member says is not in the balance → a teammate', () => {
  expect(DEP_HISTORY_COMPLETED_NOT_CREDITED_RE.test('Di lumabas deposit ko')).toBe(true);
  expect(DEP_HISTORY_COMPLETED_NOT_CREDITED_RE.test('Ito po')).toBe(false);
  expect(depHistoryCompletedHandoffReply('en', { amount: 100 })).toMatch(/shows "Completed" on the site, but since it isn't showing in your balance yet, I'm connecting you with a teammate/);
});
