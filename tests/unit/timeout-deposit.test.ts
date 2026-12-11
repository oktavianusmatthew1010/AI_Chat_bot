import { describe, it, expect } from 'vitest';
import { asksAboutTimeoutDeposit } from '../../src/pipeline/stages/conversation.js';

// Owner 2026-10-27 (#78402): a question about a "Timeout" deposit.
describe('asksAboutTimeoutDeposit', () => {
  it.each([
    'Hndi naba mglabas kapag mg timeout deposit?',
    'nag timeout yung deposit ko',
    'my deposit says timeout what happen',
    'what does timeout mean on my deposit',
    'expired na yung qr ng deposit ko',
  ])('timeout deposit: %s', (t) => expect(asksAboutTimeoutDeposit(t)).toBe(true));

  it.each([
    'my withdrawal timed out',          // WD flow
    'the game keeps timing out',        // no deposit word
    'how to deposit?',                  // how-to
    'nag timeout yung laro',            // game, no deposit word
  ])('not: %s', (t) => expect(asksAboutTimeoutDeposit(t)).toBe(false));
});
