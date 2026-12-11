// ReqAI TKT-0503 / #91009 (LUCKPH): a Secret / Free Code redeem screen sent alone → thanks + a teammate.
import { expect, test } from 'vitest';
import { isCodeRedeemForm, CODE_SCREEN_THANKS_HANDOFF } from '../../src/pipeline/stages/conversation.js';

test('the redeem form or a code error is a code screen', () => {
  expect(isCodeRedeemForm('This is a casino promo/redeem screen on luckphm5.com (Facebook Lite) asking for a “secret code.” the form says “Enter Fee Code” with a “Redeem” button')).toBe(true);
  expect(isCodeRedeemForm('a casino promo redeem code screen showing an error banner: “This code has reached its redemption limit.”')).toBe(true);
  expect(CODE_SCREEN_THANKS_HANDOFF.en).toBe("Thank you for the attachment you provided. I'm connecting you with a teammate who will check your concern now. Please allow us a moment. 🙏");
});
test('the Promotion page listing every offer is not', () => {
  expect(isCodeRedeemForm('This is a casino app “Promotion” screen. It shows promotion items like Cashback, Refer & Earn, Redeem Free Code, Secret Code')).toBe(false);
  expect(isCodeRedeemForm('a screenshot of a casino app’s **Promotion** page showing offers like Cashback, Redeem Free Code')).toBe(false);
});
