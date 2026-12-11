// ReqAI TKT-1093 (#156500): "Hindi totoo napPanulunin mo ko" judged self_harm P0 → crisis hotline.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const verdict = { category: 'self_harm' as string | null, confidence: 0.9 };
vi.mock('../../src/llm/index.js', () => ({ llm: () => ({ classify: async () => ({ data: { ...verdict }, model: 'mock', usage: {} }) }) }));
vi.mock('../../src/llm/budget.js', () => ({ recordLlmCall: async () => {} }));
const { llmRiskJudge } = await import('../../src/pipeline/stages/risk-gate.js');
const { winDisbelief, doubtsWeLetWin, NO_WIN_EMPATHY } = await import('../../src/pipeline/stages/gate.js');

describe('TKT-1093 not believing one can win is disappointment, not self-harm', () => {
  beforeEach(() => { verdict.category = 'self_harm'; verdict.confidence = 0.9; });
  const raw = 'Hindi totoo napPanulunin mo ko';
  it('is a win-disbelief vent (any spelling), not the member\'s own missing winnings', () => {
    for (const t of [raw, 'Putangina niyo hindi talaga kami panalunin', 'Galing wala man kayo pinapanalo ano', 'Di nga nanalo', 'never win here'])
      expect(winDisbelief(t)).toBe(true);
    for (const t of ['Wla parin yong panalo ko', 'panalo ko hindi pumasok', 'Hindi winmaya. Ibang flatform', 'Bkt hndi na aq mka pasok ulit sa winmaya', 'paano manalo?', 'hindi ko ma-claim ang panalo sa event'])
      expect(winDisbelief(t)).toBe(false);
  });
  it('only the "you don\'t let me win" form gets the requester\'s reply', () => {
    expect(doubtsWeLetWin(raw)).toBe(true);
    expect(doubtsWeLetWin('Galing wala man kayo pinapanalo ano')).toBe(true);
    expect(doubtsWeLetWin('Di nga nanalo')).toBe(false);
    expect(NO_WIN_EMPATHY.en).toMatch(/^We understand how disappointing it can be when you do not receive a win\./);
  });
  it('the self_harm verdict is dropped', async () => {
    const v = await llmRiskJudge('PH', 1, "It's not true that you'll make me win.", [], undefined, raw);
    expect(v.hit).toBe(false);
  });
  it('also when the translation misreads "panulunin" as "kill me" (the member never wrote it)', async () => {
    const v = await llmRiskJudge('PH', 1, 'It’s not true—don’t kill me.', [], undefined, raw);
    expect(v.hit).toBe(false);
  });
  it('with a self-harm word it still escalates', async () => {
    const v = await llmRiskJudge('PH', 1, "I never win, I want to die.", [], undefined, 'hindi ako nanalo, gusto ko nang mamatay');
    expect(v.hit).toBe(true);
    expect(v.category?.id).toBe('self_harm');
  });
});
