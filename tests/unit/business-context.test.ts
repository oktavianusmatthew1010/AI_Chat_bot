// Company type → prompts (owner 2026-11-17: "What is RRFX?" judged off-topic by
// a judge told the customer was a casino's).
import { describe, it, expect } from 'vitest';
import { rewriteForBusiness, applyBusiness } from '../../src/llm/business.js';

const D = 'RRFX, a futures and forex brokerage';
describe('business description in prompts', () => {
  it('replaces every casino phrasing the stage prompts use', () => {
    expect(rewriteForBusiness('You check a reply sent to a customer of an online casino.', D)).toBe(`You check a reply sent to a customer of ${D}.`);
    expect(rewriteForBusiness('for a Philippines iGaming brand. ', D)).toBe(`for ${D}. `);
    expect(rewriteForBusiness('for a Philippines online gaming/betting brand.', D)).toBe(`for ${D}.`);
    expect(rewriteForBusiness("an online casino's customer-service AI", D)).toBe(`${D}'s customer-service AI`);
    expect(rewriteForBusiness('for a Philippines online-gaming support desk', D)).toBe(`for ${D} support desk`);
    expect(rewriteForBusiness('You are a friendly iGaming support agent.', D)).toBe('You are a friendly customer support agent.');
    expect(rewriteForBusiness('from an online gaming brand (e.g.', D)).toBe(`from ${D} (e.g.`);
  });
  it('leaves prompts untouched outside a business turn', () => {
    expect(applyBusiness('a customer of an online casino')).toBe('a customer of an online casino');
  });
});
