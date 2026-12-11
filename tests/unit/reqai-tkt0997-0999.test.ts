// ReqAI TKT-0997 (#144227), 0998 (#144502), 0999 (#144637).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { bareBonusAsk, asksOwnFreeCode, ambiguousCodeAsk } from '../../src/pipeline/stages/conversation.js';
import { isLossComplaint } from '../../src/pipeline/stages/gate.js';

describe('TKT-0997 "kunat" — the games never pay', () => {
  it('is the losing-game vent, in its spellings', () => {
    expect(isLossComplaint('Kkonat app nyo')).toBe(true);
    expect(isLossComplaint('Ppdala ako lalong conat')).toBe(true);
    expect(isLossComplaint('Wla ehhh green shot lalong komonat')).toBe(true);
    expect(isLossComplaint('Ang kunat naman ng site nyo')).toBe(true);
    expect(isLossComplaint('How do I download the app?')).toBe(false);
  });
});

describe('TKT-0998 "Paano magkabunos" — how to get a bonus', () => {
  it('is a bare bonus question (which bonus?)', () => {
    expect(bareBonusAsk('Paano magkabunos')).toBe(true);
    expect(bareBonusAsk('How to bunos')).toBe(true);
    expect(bareBonusAsk('pano mag ka bonus po')).toBe(true);
    expect(bareBonusAsk('How to claim the cashback bonus')).toBe(false);
  });
  it('the risk judge drops a self-harm verdict on a bonus / money question with no self-harm words', () => {
    const src = readFileSync(new URL('../../src/pipeline/stages/risk-gate.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/cat\.id === 'self_harm' && MONEY_TOPIC_RE\.test\(rawText \?\? ''\) && \(rawText \?\? ''\)\.trim\(\)\.length <= 80/);
    const money = new RegExp(src.match(/const MONEY_TOPIC_RE = \/(.*)\/i;/)![1]!, 'i');
    const sh = new RegExp(src.match(/const SELF_HARM_SIGNAL_RE = \/(.*)\/i;/)![1]!, 'i');
    expect(money.test('Paano magkabunos') && !sh.test('Paano magkabunos\nHow to get rid of it?')).toBe(true);
    // A real self-harm line keeps its escalation even with a money word.
    expect(sh.test('lost my deposit, i want to die')).toBe(true);
  });
});

describe('TKT-0999 "What is my code?" — which code first', () => {
  it('a code with no kind is not the Free Code ask; a named kind still is', () => {
    expect(ambiguousCodeAsk('Anong code ko maam')).toBe(true);
    expect(asksOwnFreeCode('Anong code ko maam')).toBe(false);
    expect(asksOwnFreeCode('What is my code?')).toBe(false);
    expect(asksOwnFreeCode('What is my secret code?')).toBe(true);
    expect(asksOwnFreeCode('Di man Po lumalabas.. Yung niredeem code ko')).toBe(true);
  });
});
