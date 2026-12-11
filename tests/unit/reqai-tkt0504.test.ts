// ReqAI TKT-0504 / #91071 (PROPH): money gone from the account → username + last game asked together.
import { expect, test } from 'vitest';
import { reportsBalanceGoneFromAccount, balanceGoneReplyUsername, BALANCE_GONE_GAME_ASK } from '../../src/pipeline/stages/conversation.js';

test('gone from the account is a balance problem, not "deposit or withdrawal?"', () => {
  for (const t of ['nawala po yung pera ko sa acc', 'nawala ang balance ko sa account ko', 'ang 670 ko nga na pera biglang nawala sa account ko']) expect(reportsBalanceGoneFromAccount(t), t).toBe(true);
  for (const t of ['nawala yung deposit ko sa acc', 'natalo ako nawala pera ko sa acc', 'Tiningnan ko ang balance ko Wala na di man pumasok sa gcash ko', 'sinubukan ko mag withraw pero nawala Ang balance ko']) expect(reportsBalanceGoneFromAccount(t), t).toBe(false);
  expect(BALANCE_GONE_GAME_ASK.en).toMatch(/username and the following details/); // requester wording (TKT-0795)
});
test('only a clear username is taken from the reply, never a game name', () => {
  expect(balanceGoneReplyUsername('username: ianjag18')).toBe('ianjag18');
  expect(balanceGoneReplyUsername('ianjag18')).toBe('ianjag18');
  expect(balanceGoneReplyUsername('Sweet Bonanza')).toBeNull();
  expect(balanceGoneReplyUsername('super ace')).toBeNull();
});
