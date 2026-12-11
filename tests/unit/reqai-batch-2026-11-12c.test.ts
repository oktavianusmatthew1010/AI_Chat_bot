// ReqAI TKT-1028 / TKT-1029 / TKT-1030 (2026-11-12).
import { expect, test } from 'vitest';
import { slowNoKind, asksDeleteOwnAccount, bareCodeMention, ACCOUNT_DELETION_POLICY } from '../../src/pipeline/stages/conversation.js';

test('TKT-1028 a slow transaction with no deposit / withdrawal named', () => {
  for (const t of ['Tagal po mag process', 'Tagal po', 'Ang tagal naman', 'Bagal ng prosesing nyo']) expect(slowNoKind(t), t).toBe(true);
  for (const t of ['ang tagal nyo sumagot', 'Ang tagal nyo balik', 'tagal mag load ng game', 'Tagal mag scatter', 'tagal ng deposit ko', 'Ang tagal na nuon paano ko hahanapin', 'My prize is delay']) expect(slowNoKind(t), t).toBe(false);
});
test('TKT-1029 own account deletion → the policy reply; duplicate / old / e-wallet accounts are not', () => {
  expect(asksDeleteOwnAccount('Subrang wild kayo mag bigay ng panalo paano deactivate ang account ko dito ayaw kuna ulit maglaro na')).toBe(true);
  expect(asksDeleteOwnAccount('delete my account')).toBe(true);
  for (const t of ['Pakic-close na po yung vhen30 account kasi dalawang account ko', 'remove gcash account', 'paano po mag delete account pra magamit ko ulit ung gcash number ko sa new account?', 'delete account number sa gcash']) expect(asksDeleteOwnAccount(t), t).toBe(false);
  expect(ACCOUNT_DELETION_POLICY.en).toContain('account deletion is currently unavailable in accordance with our platform policy');
  expect(ACCOUNT_DELETION_POLICY.en).toContain('six (6) months will be automatically deactivated');
});
test('TKT-1030 "Redeem cude" / "Free cod" are code mentions too', () => {
  expect(bareCodeMention('Redeem cude')).toBe('secret');
  expect(bareCodeMention('Free cod')).toBe('free');
  expect(bareCodeMention('redeem coins')).toBeNull();
});
