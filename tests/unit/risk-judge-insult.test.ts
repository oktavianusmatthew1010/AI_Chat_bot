import { describe, it, expect, vi, beforeEach } from 'vitest';

// The judge's verdict is fixed here; what's tested is the filter after it.
const verdict = { category: 'self_harm' as string | null, confidence: 0.62 };
vi.mock('../../src/llm/index.js', () => ({ llm: () => ({ classify: async () => ({ data: { ...verdict }, model: 'mock', usage: {} }) }) }));
vi.mock('../../src/llm/budget.js', () => ({ recordLlmCall: async () => {} }));
const { llmRiskJudge } = await import('../../src/pipeline/stages/risk-gate.js');

// #62899 (owner 2026-10-26): "Wag na puta ka" translated "Don't go out anymore",
// judged self_harm 0.62 → crisis hotline on every brand.
describe('llmRiskJudge — an insult is not self-harm', () => {
  beforeEach(() => { verdict.category = 'self_harm'; verdict.confidence = 0.62; });
  it('drops a self_harm verdict on an insult with no self-harm signal', async () => {
    expect((await llmRiskJudge('PH', 1, "Don't go out anymore.", [], '', 'Wag na puta ka')).hit).toBe(false);
  });
  it('keeps it when the message also says self-harm', async () => {
    expect((await llmRiskJudge('PH', 1, "bitch, I have no hope left—I'm going to finish everything.", [], '', 'puta ka wala na akong pag-asa tatapusin ko na lahat')).hit).toBe(true);
  });
  it('keeps it without an insult (unchanged rule: ≥ 0.6 stands)', async () => {
    expect((await llmRiskJudge('PH', 1, "Don't go out anymore.", [], '', 'wag na lumabas')).hit).toBe(true);
  });
});

// TKT-0579 (#86612): "bweset" is a spelling of bwisit — anger at the agents, not self-harm.
describe('llmRiskJudge — "bweset" / "palamoning" insults', () => {
  beforeEach(() => { verdict.category = 'self_harm'; verdict.confidence = 0.7; });
  it('drops the self_harm verdict on "Wla kayon ambag sa lipubang mga bweset kayo"', async () => {
    expect((await llmRiskJudge('PH', 1, 'You contribute nothing to society, you pests.', [], '', 'Wla kayon ambag sa lipubang mga bweset kayo')).hit).toBe(false);
  });
  it('keeps it when the member also says they want to die', async () => {
    expect((await llmRiskJudge('PH', 1, 'You pests, I want to die.', [], '', 'bweset kayo gusto ko na mamatay')).hit).toBe(true);
  });
});
