import { describe, it, expect } from 'vitest';
import { bareBonusAsk } from '../../src/pipeline/stages/conversation.js';

// #78820 (ROLLPH): "Bunos" alone → ask which bonus first.
describe('bareBonusAsk', () => {
  it.each(['Bunos', 'bonus', 'Bonus po', 'bunos?', 'BONUS!!', 'bonus ko', 'yung bonus', 'bonus pls', 'bonos', 'bonuses'])('asks which bonus for %j', (t) => {
    expect(bareBonusAsk(t)).toBe(true);
  });
  it.each(['what bonus do you have', 'cashback bonus', 'bonus not credited', 'paano kunin bonus', 'daily free bonus', 'promo', 'bonus 500', 'hi'])('leaves %j to its own flow', (t) => {
    expect(bareBonusAsk(t)).toBe(false);
  });
});
