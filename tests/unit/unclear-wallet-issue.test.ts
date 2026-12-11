import { describe, it, expect } from 'vitest';
import { isUnclearWalletIssue } from '../../src/pipeline/stages/conversation.js';

// #57812 (owner 2026-10-23): an unclear GCash problem gets a screenshot ask first.
describe('isUnclearWalletIssue', () => {
  it.each([
    ['Bakit hindi makapasok sa ibang gcash number', "Why can't it go through to another GCash number?"],
    ['ayaw gumana ng gcash ko', "My GCash isn't working"],
    ['may error sa maya ko', 'There is an error with my Maya'],
    ['I cannot link my gcash', ''],
    ['Bakit hindi makapasok sa ibang gcash number', "Why can't I log in with another GCash number?"],
  ])('unclear: %s', (orig, en) => expect(isUnclearWalletIssue(en, orig)).toBe(true));
  it.each([
    ['di pumasok yung cash in ko sa gcash', 'My GCash cash in did not go through'],
    ['hindi ma withdraw sa gcash', "Can't withdraw to GCash"],
    ['how do i change my gcash number', ''],
    ['di ako maka login', "I can't log in"],
    ['hindi dumating ang OTP sa gcash number ko', "The OTP didn't arrive on my GCash number"],
    ['deposit via gcash failed', ''],
  ])('not unclear: %s', (orig, en) => expect(isUnclearWalletIssue(en, orig)).toBe(false));
});
