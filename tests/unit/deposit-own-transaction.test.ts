import { describe, it, expect } from 'vitest';
import { asksHowToDeposit, asksHowToWithdraw } from '../../src/pipeline/stages/conversation.js';

// Owner 2026-10-27 (#77902): the member's own unprocessed deposit is an issue, not a how-to.
describe('own transaction is not a how-to', () => {
  it.each([
    'Hindi na process Yung na deposit kung 50',
    'hindi pa naprocess yung deposit ko',
    'di na-process ang deposit kong 100',
    'my deposit was not processed, how?',
    'nag deposit ako paano na',
    'I deposited 200 how do i check',
  ])('deposit issue: %s', (t) => expect(asksHowToDeposit(t)).toBe(false));

  it.each([
    'hindi na process yung withdraw ko paano',
    'nag withdraw ako paano na po',
  ])('withdrawal issue: %s', (t) => expect(asksHowToWithdraw(t)).toBe(false));

  it.each([
    'how to deposit?',
    'paano mag deposit',
    'what is the process to deposit',
  ])('still a how-to: %s', (t) => expect(asksHowToDeposit(t)).toBe(true));

  it.each(['how to withdraw', 'paano mag withdraw'])('still a WD how-to: %s', (t) => expect(asksHowToWithdraw(t)).toBe(true));
});
