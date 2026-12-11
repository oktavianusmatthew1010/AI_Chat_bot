// ReqAI batch 2026-11-05 #5: TKT-0822/0826, 0824, 0825, 0830, 0831 (0823 / 0832 route-level).
import { describe, it, expect } from 'vitest';
import { ownWdHowSolve, moneyGoneAfterWithdraw, bareCodeMention, SUSPENDED_FOLLOWUP_HANDOFF, WD_USERNAME_REASK } from '../../src/pipeline/stages/conversation.js';

describe('batch 5 detectors', () => {
  it('TKT-0831 own withdrawal, how will you solve it', () => {
    expect(ownWdHowSolve('Ung witdrawal ko paano nyo m sosolve')).toBe(true);
    expect(ownWdHowSolve('paano mag withdraw')).toBe(false);
  });
  it('TKT-0830 money gone after a withdrawal + play again', () => {
    expect(moneyGoneAfterWithdraw('Paanu ko mg lalaro ulit wla nmn n un pera ko at ng wthdraw n nga aq')).toBe(true);
    expect(moneyGoneAfterWithdraw('paano maglaro')).toBe(false);
  });
  it('TKT-0825 greeting before a bare code mention', () => {
    expect(bareCodeMention('hi po redeem code sana')).toBe('secret');
    expect(bareCodeMention('hello, secret code po')).toBe('secret');
  });
  it('wordings', () => {
    expect(SUSPENDED_FOLLOWUP_HANDOFF.en).toMatch(/suspended.*teammate/);
    expect(WD_USERNAME_REASK.en).toMatch(/username first/);
  });
});
