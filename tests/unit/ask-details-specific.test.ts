// stages/clarify.ts alreadySpecific — chat #4516 (2026-12-15).
import { describe, expect, it } from 'vitest';
import { alreadySpecific } from '../../src/pipeline/stages/clarify.js';

const CHAT_4516 = `Hello, I am a new client from Indonesia. Before I register and upload my KYC documents, please confirm in writing:

1. Is the $30 No Deposit Bonus currently active in December 2026 for residents of Indonesia?
2. Can you send me the official terms and conditions link for this bonus?
3. Do I need to make any deposit to withdraw the profit, or can I withdraw profit with zero deposit?
4. What is the exact trading volume requirement, maximum withdrawable profit, and bonus validity period?
5. Which account type must I open, and how do I claim or activate the bonus?
6. If I make profit without depositing, what withdrawal methods are available for Indonesia?
7. Which RaiseFX entity and regulator will my account be under as an Indonesian client?

Thank you.`;

describe('alreadySpecific', () => {
  it('the #4516 message (seven numbered questions) is specific', () => expect(alreadySpecific(CHAT_4516)).toBe(true));
  it('numbered or bulleted lists of real questions are specific', () => {
    expect(alreadySpecific('1) What is the minimum deposit for gold?\n2) How long does a withdrawal take?')).toBe(true);
    expect(alreadySpecific('- spread on EURUSD for the pro account\n- commission per lot on the pro account')).toBe(true);
  });
  it('two questions with enough words are specific', () =>
    expect(alreadySpecific('Is the welcome bonus available for Indonesian clients this month? And what is the turnover requirement for it?')).toBe(true));
  it('a long detailed message is specific', () =>
    expect(alreadySpecific('I opened a standard account last week and I want to understand how the cashback promotion works for gold trades, specifically how many lots I need each month and whether the cashback is paid in USD or IDR into the same trading account or a separate wallet.')).toBe(true));
  it('short or vague messages are not (the bot may still ask once)', () => {
    for (const t of ['is the bonus still active?', 'how about the promo?', 'it does not work', 'help', 'what about withdrawals? and deposits?', '1. bonus\n2. promo', ''])
      expect(alreadySpecific(t), t).toBe(false);
  });
});
