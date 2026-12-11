// ReqAI TKT-0556..0572 + reopened 0524 (claimed 2026-11-01).
import { expect, test } from 'vitest';
import * as c from '../../src/pipeline/stages/conversation.js';
import { isNotificationsList } from '../../src/pipeline/stages/receipt.js';
import { WD_COMPLETED_SAID_RE, DEP_HISTORY_COMPLETED_NOT_CREDITED_RE, siteHistoryCompletedReply } from '../../src/pipeline/stages/deposit-check.js';
import { fixBotNameIntro } from '../../src/pipeline/index.js';

test('OTP details: the owner\'s 5-item list (0556)', () => {
  for (const l of ['en', 'tl']) expect(c.OTP_DETAILS_ASK[l]!.match(/^\d\. /gm)).toHaveLength(5);
  expect(c.OTP_DETAILS_ASK.en).toMatch(/Registered Full Name:[\s\S]*Telco Provider/);
});
test('a bare wish to deposit → the method ask (0564)', () => {
  expect(c.wantsToDeposit('Mag diposit kami')).toBe(true);
  expect(c.wantsToDeposit('I want to deposit')).toBe(true);
  expect(c.wantsToDeposit('gusto ko mag deposit po')).toBe(true);
  expect(c.wantsToDeposit('Nag deposit ako')).toBe(false);
  expect(c.wantsToDeposit('mag deposit gcash')).toBe(false);
  expect(c.wantsToDeposit('how to deposit')).toBe(false);
  expect(c.DEPOSIT_METHOD_ASK.en).toBe('To better assist you, may I know which deposit method you would like to use? GCash or PayMaya?');
});
test('"Cherry po ako" → "Ako po si Cherry" (0567)', () => {
  expect(fixBotNameIntro('Nandito lang ako para tumulong, Cherry po ako.', ['Cherry'])).toBe('Nandito lang ako para tumulong, ako po si Cherry.');
  expect(fixBotNameIntro('Cherry po ako! Ano po ang maitutulong ko?', ['Cherry'])).toBe('Ako po si Cherry! Ano po ang maitutulong ko?');
  expect(fixBotNameIntro('Ano po ako makakatulong?', ['Cherry'])).toBe('Ano po ako makakatulong?');
});
test('where to find the deposit transaction → the receipt guide (0571)', () => {
  expect(c.asksWhereReceipt('San makikita Yung deposit transmission')).toBe(true);
  expect(c.asksWhereReceipt('saan makikita deposit transaction')).toBe(true);
  expect(c.asksWhereReceipt('how much is the minimum deposit')).toBe(false);
});
test('the complaint restated is not a status question (0572)', () => {
  const t = 'I made a deposit but it has not been credited to my account.';
  expect(c.restatesMoneyConcern(t)).toBe(true);
  expect(c.asksPendingStatus(t)).toBe(false);
  expect(c.asksPendingStatus('has my deposit already been credited? any update?')).toBe(true);
  expect(c.restatesMoneyConcern('what is the status of my deposit, not credited')).toBe(false);
});
test('withdrawal Completed on the site history, then not in GCash (0570)', () => {
  for (const l of ['en', 'tl']) expect(WD_COMPLETED_SAID_RE.test(siteHistoryCompletedReply(l, { type: 'withdraw', amount: 300, datetime: '26-10-2026 16:51' }))).toBe(true);
  expect(WD_COMPLETED_SAID_RE.test(siteHistoryCompletedReply('en', { type: 'deposit', amount: 300, datetime: null }))).toBe(false);
  expect(DEP_HISTORY_COMPLETED_NOT_CREDITED_RE.test('Ito po yon Dito bawas na po Pero Hindi pumasok Sa gcash ko')).toBe(true);
});
test('"tangal" asks to remove (0558); too many deposit requests → screenshot ask (0565)', () => {
  expect(c.hasRemoveWord('pa tangal po')).toBe(true);
  expect(c.TOO_MANY_SCREENSHOT_ASK.en).toMatch(/screenshot/);
  expect(c.tooManyPendingDeposits('too many pending deposit requests')).toBe(true);
});
test('a GCash notifications list is not one receipt (0561, 0562)', () => {
  expect(isNotificationsList('This is the GCash Inbox notifications screen showing a list of transaction messages, including two payments.')).toBe(true);
  expect(isNotificationsList('A GCash receipt: Successful Payment via QR, Ref No. 123')).toBe(false);
});
test('"hayup kayu" counts as an insult, so three of them reach a live agent (0566)', async () => {
  const { hasInsult } = await import('../../src/pipeline/stages/gate.js');
  expect(hasInsult('Ubos pera ko sa link nyung hayup kayu')).toBe(true);
  expect(hasInsult('Putang Ina nyuu')).toBe(true);
});
test('"deposit transmission" is a where-is-my-receipt question even after a username miss (0571)', () => {
  expect(c.asksWhereReceipt('San makikita Yung deposit transmission')).toBe(true);
  expect(c.asksHowToDeposit('San makikita Yung deposit transmission')).toBe(false);
});
test('"Bakit wala pa" alone is too vague to assume a withdrawal (0574)', () => {
  expect(c.bareStillNothing('Bakit wala pa')).toBe(true);
  expect(c.bareStillNothing('bkt wala padin po')).toBe(true);
  expect(c.bareStillNothing('Bakit wala pa yung withdraw ko')).toBe(false);
});
