import { describe, expect, it } from 'vitest';
import { ambiguousNumberChange, reportsPendingOnly, gameUnchangedComplaint, reportsCantPlay } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0603 — "Walang pagbabago sa laro nyo" is a game complaint, not a change-number request', () => {
  it('the negation "no" is never read as "no." (number)', () => {
    for (const t of ['Walang pagbabago sa laro nyo', 'No change in your games', 'There is no change in your game', 'No update', 'still no update on my change']) {
      expect(ambiguousNumberChange(t), t).toBe(false);
    }
  });
  it('a real unnamed number change still gets the which-number ask', () => {
    for (const t of ['change my number', 'Can I change my number?', 'pwede po ba palitan no. ko', 'change no.', 'change my no', 'palitan ang no ko']) {
      expect(ambiguousNumberChange(t), t).toBe(true);
    }
  });
});

describe('TKT-0603 — the games-never-change complaint goes to the complaint flow', () => {
  it('Tagalog and English variants', () => {
    for (const t of ['Walang pagbabago sa laro nyo', 'wala pa rin pagbabago sa mga laro', 'hindi nagbabago ang laro nyo', 'No change in your games', 'nothing has changed in your games']) {
      expect(gameUnchangedComplaint(t), t).toBe(true);
    }
  });
  it('a broken game, money, a number or a password keep their own flows', () => {
    for (const t of ['hindi ako makapag laro', 'walang pagbabago sa balance ko', 'no change in the game after deposit 500', 'walang pagbabago sa number ko', 'no change in your password']) {
      expect(gameUnchangedComplaint(t), t).toBe(false);
    }
    expect(reportsCantPlay('Walang pagbabago sa laro nyo')).toBe(false);
  });
});

describe('TKT-0604 — a bare "Pending" after a deposit turn is a stuck deposit', () => {
  it('short pending reports', () => {
    for (const t of ['Pending', "It's still pending", 'pending pa po', 'Hello bkit pending padin pls check asap', 'naka pending']) expect(reportsPendingOnly(t), t).toBe(true);
  });
  it('questions about the word, pending bonuses / KYC and long sentences keep their own handling', () => {
    for (const t of ['what does pending mean?', 'ano ibig sabihin ng pending', 'how long is pending', 'pending bonus', 'pending verification po',
      'pending', 'my account has been pending for a very long time and nobody is answering my emails at all']) {
      expect(reportsPendingOnly(t), t).toBe(t === 'pending');
    }
  });
});
