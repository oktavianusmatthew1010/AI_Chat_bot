// AI Error review 2026-11-06: withdrawal rules / how-to sent for a withdrawal PROBLEM → username ask.
import { describe, it, expect } from 'vitest';
import { isWithdrawalRulesReply, reportsWithdrawalProblem } from '../../src/pipeline/stages/conversation.js';

describe('withdrawal rules reply', () => {
  it('recognises the rules and the how-to steps, not a username ask', () => {
    expect(isWithdrawalRulesReply('The minimum withdrawal amount is PHP 100, and the available withdrawal methods are GCash or PayMaya.')).toBe(true);
    expect(isWithdrawalRulesReply('Please kindly refer to the following steps to perform a withdrawal via GCash or Paymaya: 1. Tap on the ‘Profile’ menu and then select ‘Withdraw’.')).toBe(true);
    expect(isWithdrawalRulesReply("I'm sorry for the delay with your withdrawal. May I kindly request your Username for verification?")).toBe(false);
  });
});
describe('withdrawal problem report', () => {
  it('matches problems, not rules / how-to / finding the button', () => {
    for (const t of ['good morning maam bakit ndi pa naka rating un withdraw ko', 'Withdrawal problem', 'ilang araw na withdraw ko wala parin..', 'bakit hindi ako maka withdraw', 'follow up withdrawal']) expect(reportsWithdrawalProblem(t), t).toBe(true);
    for (const t of ['How can I withdraw?', 'what is the minimum withdrawal amount?', 'i cant find the wd function', 'where is the withdraw button', 'pero pangalawa withdraw pumasok nmn ang 300']) expect(reportsWithdrawalProblem(t), t).toBe(false);
  });
});

import { isDepositHowToReply, reportsDepositProblem } from '../../src/pipeline/stages/conversation.js';
describe('deposit how-to for a deposit PROBLEM', () => {
  it('recognises the how-to reply and the problem, not how-to / promo / loss vents', () => {
    expect(isDepositHowToReply("Here's steps on how to Deposit via GCash: 1. Go to Deposit and select GCash.")).toBe(true);
    expect(isDepositHowToReply('To help us check your deposit concern, may I kindly have your username first?')).toBe(false);
    for (const t of ['dipa pumapasok deposit ko', 'nag deposit napo ako bakit ang tagal pumasok?', 'how come po na hindi pumasok yung cash in ko']) expect(reportsDepositProblem(t), t).toBe(true);
    for (const t of ['how can i deposit using gcash?', 'magkano minimum deposit', 'ilang bisis naako nag deposit pero wla paring nanalo', 'deposit to unlock the code']) expect(reportsDepositProblem(t), t).toBe(false);
  });
});
