// ReqAI 2026-11-13 batch: TKT-1037…1047 (AI-error tickets, 5 chats).
import { describe, it, expect, vi, beforeEach } from 'vitest';

const verdict = { category: 'self_harm' as string | null, confidence: 0.85 };
vi.mock('../../src/llm/index.js', () => ({ llm: () => ({ classify: async () => ({ data: { ...verdict }, model: 'mock', usage: {} }) }) }));
vi.mock('../../src/llm/budget.js', () => ({ recordLlmCall: async () => {} }));
const { llmRiskJudge, isGameGripe } = await import('../../src/pipeline/stages/risk-gate.js');
const { isLossComplaint } = await import('../../src/pipeline/stages/gate.js');
const { asksToControlGame, asksBlockOwnAccount } = await import('../../src/pipeline/stages/conversation.js');

describe('TKT-1041/1043 #148864 "walang kwentang laruan" — the game is useless', () => {
  beforeEach(() => { verdict.category = 'self_harm'; verdict.confidence = 0.85; });
  it('is a game gripe and a loss vent (60-day replay wordings)', () => {
    for (const t of ['Wala ka talagng kwentang laruan big ph', 'Walang kuwentang laruan niyo', 'Wala kwentang laro', 'Bullshit wlang kwenta na laro putang ina', 'Wala kwenta slot na to pwede ko ipost sa mga friends ko']) {
      expect(isGameGripe(t)).toBe(true);
      expect(isLossComplaint(t)).toBe(true);
    }
    expect(isGameGripe('wala nang kwenta ang buhay ko')).toBe(false);
    expect(isGameGripe('walang kwentang customer service')).toBe(false);
  });
  it('the risk judge drops its self_harm verdict on the gripe', async () => {
    expect((await llmRiskJudge('PH', 1, "You're really a worthless toy, Big PH.", [], '', 'Wala ka talagng kwentang laruan big ph')).hit).toBe(false);
  });
  it('keeps it when the member also says self-harm', async () => {
    expect((await llmRiskJudge('PH', 1, 'Useless game, I want to die.', [], '', 'walang kwentang laro gusto ko na mamatay')).hit).toBe(true);
  });
});

describe('TKT-1044 #149402 a plea for the game to give a scatter', () => {
  it('is "we cannot control the game"', () => {
    expect(asksToControlGame('Paranas man po mag bigay super Ace yong anli sccater sana')).toBe(true);
    expect(asksToControlGame('Pwede po ba Mg bigay nmn kayo ng scatter')).toBe(true);
  });
  it('a complaint, a thanks or a free-scatter promo is not', () => {
    expect(asksToControlGame('Kunat ng site nyo magbigay dami ko na spin wala padin scatter na binigay')).toBe(false);
    expect(asksToControlGame('bakit d po mag bigay   ng scater')).toBe(false);
    expect(asksToControlGame('Salamat sa bigay nyo na scater nanalo ako')).toBe(false);
    expect(asksToControlGame('pwede po bigay free scatter sana')).toBe(false);
  });
});

describe('TKT-1046 #149419 blocking their own account', () => {
  it('is recognised in the members\' wordings', () => {
    for (const t of ['How to block my account?', 'I want to block may account', 'block nyo account ko', 'Lock my account', 'Please block my account.', 'Block me from all your sites']) expect(asksBlockOwnAccount(t)).toBe(true);
  });
  it('an account already banned / locked, or a recovery, is not', () => {
    for (const t of ['Since you ban my acc can i recover it', 'Na ban account ko pano mabalik', 'Para po kasing naka lock ang mga laro sa accnt ko', 'why is my account blocked']) expect(asksBlockOwnAccount(t)).toBe(false);
  });
});

describe('TKT-1063 #152329 a loss vent judged self_harm, no self-harm signal', () => {
  beforeEach(() => { verdict.category = 'self_harm'; verdict.confidence = 0.62; });
  const raw = 'Palage nlang talo ubos ang pinasadahan ko bis nag babakasali maka bili ng isang sakong bigas at wla';
  it('is a loss vent', () => {
    expect(isLossComplaint(raw)).toBe(true);
    expect(isLossComplaint('lage nlang talo')).toBe(true);
  });
  it('the self_harm verdict is dropped', async () => {
    const v = await llmRiskJudge('PH', 1, "Just say it—everything I worked for is gone; I'm left with nothing. I was hoping to buy a sack of rice, but there's none.", [], 'customer: Malas ka', raw);
    expect(v.hit).toBe(false);
  });
  it('a loss vent WITH a self-harm signal still escalates', async () => {
    const v = await llmRiskJudge('PH', 1, "I keep losing, I want to die", [], undefined, 'palagi nalang talo gusto ko nang mamatay');
    expect(v.hit).toBe(true);
    expect(v.category?.id).toBe('self_harm');
  });
});

describe('TKT-1042 re-test #154264 "Walang kwentang apps"', () => {
  it('the app / site / link is the game too', () => {
    for (const t of ['Walang kwentang apps', 'Walang kwentang site', 'wlang kwentang link ka', 'WALANG KWENTANG PLATFORM TO']) { expect(isGameGripe(t), t).toBe(true); expect(isLossComplaint(t), t).toBe(true); }
    expect(isGameGripe('walang kwenta ang buhay ko')).toBe(false);
  });
});
