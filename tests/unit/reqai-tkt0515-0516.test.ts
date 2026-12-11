// ReqAI TKT-0515 / #91696 (a bank app screen as deposit proof) and TKT-0516 / #91721 (a PH Bingo advert).
import { expect, test } from 'vitest';
import { bankAppScreen, BANK_RECEIPT_HANDOFF } from '../../src/pipeline/stages/deposit-check.js';
import { looksLikeUnrelatedAd, advertSourceName, unrelatedAdReply } from '../../src/pipeline/stages/conversation.js';

test('TKT-0515: a bank app screen is not a GCash / PayMaya receipt', () => {
  expect(bankAppScreen('This looks like a bank app transaction history screen, titled “Deposit accounts,” with account number 2819194966 … InstaPay Transfer')).toBe(true);
  expect(bankAppScreen('a GCash Transaction Details screen showing InstaPay Transfer')).toBe(false);
  expect(bankAppScreen('This is a casino transaction history screen from PROPH, not a bank app.')).toBe(false);
  expect(bankAppScreen('a Spinwheel winner announcement, not a payment receipt or bank app screen')).toBe(false);
  expect(BANK_RECEIPT_HANDOFF.en).toMatch(/not a GCash or PayMaya receipt, so I'm connecting you with a teammate/);
});
test('TKT-0516: another app\'s referral advert → the unrelated template naming it', () => {
  const ad = '🎰 I’m playing on PH Bingo – Philippines’ #1 Slots App! No top-up needed, just play & start winning Real Cash Prizes! 💸 Join now and spin your way to big wins! ₱163 Free Joining Bonus 100% Cashback on First Deposit';
  expect(looksLikeUnrelatedAd(ad)).toBe(true);
  expect(advertSourceName(ad)).toBe('PH Bingo');
  expect(unrelatedAdReply('en', 'YESPH', 'PH Bingo')).toMatch(/^The content you shared is from PH Bingo, which is not related to YESPH\./);
  expect(looksLikeUnrelatedAd('How much is the cashback for slots? I deposited 500 and played all day.')).toBe(false);
});
