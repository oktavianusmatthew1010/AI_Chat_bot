// ReqAI TKT-0506 / #91172 (LUCKON): "Hindi ko ma open Isa ko account" → forgot username / password, or an error + screenshot.
import { expect, test } from 'vitest';
import { cantOpenAccount, CANT_OPEN_ACCOUNT_ASK } from '../../src/pipeline/stages/conversation.js';

test("can't get into the account", () => {
  for (const t of ['Hindi ko ma open Isa ko account', 'di ko maopen acc ko', 'Why i cannot open my acc', 'Ayaw ma open ng account ko', 'Di mabuksan account ko']) expect(cantOpenAccount(t), t).toBe(true);
  expect(CANT_OPEN_ACCOUNT_ASK.en).toMatch(/^May I confirm if you have forgotten your username or password, or are you experiencing an error when trying to open your account\?/);
});
test('opening a new account, or an e-mail account, is not', () => {
  for (const t of ['open my account', 'paano mag open ng account', 'I cannot open another account?', "I can't open my email acc", 'hindi ko ma open ang new account']) expect(cantOpenAccount(t), t).toBe(false);
});
