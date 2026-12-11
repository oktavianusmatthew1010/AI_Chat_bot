// ReqAI 2026-11-15 batch: TKT-1076/1077 (#154444), TKT-1079 (#154775).
// (TKT-1078 #154730 and the routes are covered in tests/e2e/reports-2026-10-29b.test.ts.)
import { describe, it, expect, vi, beforeEach } from 'vitest';

const verdict = { category: 'self_harm' as string | null, confidence: 0.85 };
vi.mock('../../src/llm/index.js', () => ({ llm: () => ({ classify: async () => ({ data: { ...verdict }, model: 'mock', usage: {} }) }) }));
vi.mock('../../src/llm/budget.js', () => ({ recordLlmCall: async () => {} }));
const { llmRiskJudge } = await import('../../src/pipeline/stages/risk-gate.js');
const { detectClosing } = await import('../../src/pipeline/stages/csat.js');
const { winningsNotCredited } = await import('../../src/pipeline/stages/intent.js');
const { restatesWinnings, resignedThanks } = await import('../../src/pipeline/stages/conversation.js');

describe('TKT-1076/1077 #154444 prize won but not received', () => {
  const raw = 'Ok na Po ba Yung pa access ko na panalo ko de ko na receive';
  it('"Ok na po ba …" is a question, not a goodbye (no rating card)', () => {
    expect(detectClosing('', raw)).toBe(false);
    for (const t of ['Ok na po ba', 'Okay na po?', 'Mam ok na po ba ung dipusit ko', 'Ok na po ba yung username na binigay q po .?']) expect(detectClosing('', t)).toBe(false);
  });
  it('"ok na po" as a real goodbye still is one', () => {
    for (const t of ['ok na po', 'Ok na po salamat', 'okay na po, nakuha ko na']) expect(detectClosing('', t)).toBe(true);
  });
  it('the winnings not received → bet_not_settled (username ask)', () => {
    expect(winningsNotCredited(raw)).toBe(true);
    for (const t of ['I did not receive my winning bet', 'Hi bkit panalo q 200 hndi pumasok.', 'De ko na receive Yung panalo ko']) expect(winningsNotCredited(t)).toBe(true);
    expect(winningsNotCredited('di ako nanalo')).toBe(false);
  });
  it('"Yung panalo ko" restates the win (username re-ask), a username / question does not', () => {
    for (const t of ['Yung panalo ko', 'Ok wla pa sa account ko', 'panalo ko po']) expect(restatesWinnings(t)).toBe(true);
    for (const t of ['juan1234', 'panalo123', 'paano manalo?']) expect(restatesWinnings(t)).toBe(false);
  });
});

describe('TKT-1079 #154775 "wla naman ako magagawa, salamat" is resignation, not self-harm', () => {
  beforeEach(() => { verdict.category = 'self_harm'; verdict.confidence = 0.9; });
  const raw = 'Sge na po wla naman ako magagawa, maraming salamat nlang po';
  it('is resigned thanks', () => {
    expect(resignedThanks(raw)).toBe(true);
    expect(resignedThanks('ok na po wla na po ako magagawa, sge po salamat nalang po')).toBe(true);
    expect(resignedThanks('wala akong magagawa')).toBe(false); // no thanks / sige
    expect(resignedThanks('salamat po')).toBe(false);
  });
  it('the self_harm verdict is dropped', async () => {
    const v = await llmRiskJudge('PH', 1, "Okay, there's nothing I can do anyway, thank you very much.", [], undefined, raw);
    expect(v.hit).toBe(false);
  });
  it('with a self-harm word it still escalates', async () => {
    const v = await llmRiskJudge('PH', 1, "There's nothing I can do, I don't want to live anymore, thanks.", [], undefined, 'wala na akong magagawa, ayoko nang mabuhay, salamat');
    expect(v.hit).toBe(true);
    expect(v.category?.id).toBe('self_harm');
  });
});
