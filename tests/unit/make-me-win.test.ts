import { describe, it, expect } from 'vitest';
import { asksToBeMadeWin, makeMeWinReply } from '../../src/pipeline/stages/conversation.js';

// #79767 (BAYPH): "Panalunin niyo ako" → direct answer + Slothack offer.
describe('asksToBeMadeWin', () => {
  it.each(['Panalunin niyo ako', 'panalunin nyo naman ako', 'panalunin mo ako', 'pa panalunin nyo ko', 'ipanalo nyo ako', 'let me win', 'make me win pls', 'pa-win naman', 'panalunin naman'])('%j', (t) => {
    expect(asksToBeMadeWin(t)).toBe(true);
  });
  it.each(['paano manalo', 'how to win', 'talo ako lagi', 'nanalo ako 500 pero di ko ma withdraw', 'I won but cannot withdraw', 'panalo ko'])('%j is not', (t) => {
    expect(asksToBeMadeWin(t)).toBe(false);
  });
});
describe('makeMeWinReply', () => {
  it('is the owner text and drops Slothack where the brand has none', () => {
    expect(makeMeWinReply('tl', true)).toMatch(/^Nauunawaan ko po ang inyong hangarin na manalo\..*\n\nGusto mo bang malaman pa ang mga detalye tungkol sa Slothack\?$/s);
    expect(makeMeWinReply('tl', false)).not.toMatch(/slothack/i);
    expect(makeMeWinReply('en', true)).toMatch(/Would you like to know more about Slothack\?$/);
  });
});
