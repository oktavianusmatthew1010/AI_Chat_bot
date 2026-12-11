// ReqAI TKT-0575..0579 (claimed 2026-11-01). 0579 lives in risk-judge-insult.test.ts.
import { expect, test } from 'vitest';
import { asksAboutOthersAccount } from '../../src/pipeline/stages/conversation.js';
import { hasTagalogMarkers, looksClearlyEnglish, shortWithoutEnglishGrammar } from '../../src/pipeline/stages/detect.js';
import { pickUsernameClaim, topicEdgeKind } from '../../src/pipeline/stages/withdrawal-check.js';
import { dropUnaskedFreeCode } from '../../src/pipeline/index.js';

test('"Robilyn withdraw" → username Robilyn, a withdrawal (0575)', () => {
  expect(pickUsernameClaim({ username: 'Robilyn withdraw' })).toBe('Robilyn');
  expect(pickUsernameClaim({ username: 'wd Robilyn' })).toBe('Robilyn');
  expect(pickUsernameClaim({ username: 'juan dela' })).toBe('juan dela');
  expect(pickUsernameClaim({ username: 'wd delay' })).toBeUndefined();
  expect(topicEdgeKind('Robilyn withdraw')).toBe('withdraw');
  expect(topicEdgeKind('juan123 deposit')).toBe('deposit');
  expect(topicEdgeKind('Robilyn')).toBeNull();
  expect(topicEdgeKind('Paano maibalik nkalagay sa gcash ko')).toBeNull();
});
test('a complaint about players\' deposits is not someone else\'s account (0576)', () => {
  expect(asksAboutOthersAccount('Binabawas nyo pala ang cashback sa deposit ng player ay talagang scamer kayo nakakatakot kayo')).toBe(false);
  expect(asksAboutOthersAccount('balance of user maria_77')).toBe(true);
  expect(asksAboutOthersAccount('account ng player juan23')).toBe(true);
  expect(asksAboutOthersAccount('give me the balance of member rico')).toBe(true);
});
test('a guessed free-code screenshot ask is dropped when the member never mentioned one (0577)', () => {
  const reply = 'Naiintindihan ko po na nakakainis talaga kapag parang useless ang links at support 😔 Kung concern n’yo po ay tungkol sa free code, pakipadala muna ang screenshot ng promotion page para mas ma-check namin nang maayos. Nandito lang po ako para tumulong.';
  const vent = 'Grabi 37 pisos ko\nMga walang kwentan egent at ang mga platform at link na na inyo';
  expect(dropUnaskedFreeCode(reply, vent)).toBe('Naiintindihan ko po na nakakainis talaga kapag parang useless ang links at support 😔 Nandito lang po ako para tumulong.');
  expect(dropUnaskedFreeCode(reply, 'paano mag redeem ng free code')).toBe(reply);
  const answer = 'To get the Free Code for this promotion, you need it from an eligible friend.';
  expect(dropUnaskedFreeCode(answer, 'how to get')).toBe(answer);
});
test('a short Tagalog-chat line keeps Tagalog (0578)', () => {
  expect(hasTagalogMarkers('Scom den kayu')).toBe(true);
  expect(looksClearlyEnglish('Scom den kayu')).toBe(false);
  expect(shortWithoutEnglishGrammar('Sorry God bay')).toBe(true);
  expect(shortWithoutEnglishGrammar('how to wd')).toBe(false);
  expect(shortWithoutEnglishGrammar('I need help')).toBe(false);
  expect(shortWithoutEnglishGrammar('r u robot')).toBe(false);
  expect(shortWithoutEnglishGrammar('my deposit is not credited yet')).toBe(false);
});

test('a site history with a Timeout deposit row → receipt ask; "will my deposit still come in" stays on it (0563 reopened)', async () => {
  const { historyShowsTimeoutDeposit, asksIfDepositComesIn } = await import('../../src/pipeline/stages/deposit-check.js');
  const retest = 'Site: WINMAYA. It shows an account transaction/history page with several entries: Promotion “VIP Cashback Bonus” completed for P +0.03, and Deposit entries of P +50.00 marked “Completed” and “Timeout”.';
  expect(historyShowsTimeoutDeposit(retest)).toBe(true);
  expect(historyShowsTimeoutDeposit('A game screen showing a "Connection Timeout" error while loading the deposit history')).toBe(false);
  expect(historyShowsTimeoutDeposit('GCash transaction history with a Send Money entry of PHP 50.00')).toBe(false);
  expect(asksIfDepositComesIn('50 lng na deposit ko mglabas pba?')).toBe(true);
  expect(asksIfDepositComesIn('papasok pa ba yung deposit ko')).toBe(true);
  expect(asksIfDepositComesIn('pwede na ba mag withdraw ng deposit ko')).toBe(false);
  expect(asksIfDepositComesIn('ilang turnover bago lumabas ang deposit')).toBe(false);
});
