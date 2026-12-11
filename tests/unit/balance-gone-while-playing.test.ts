import { describe, it, expect } from 'vitest';
import { reportsBalanceGoneWhilePlaying } from '../../src/pipeline/stages/conversation.js';

// Owner 2026-10-27 (#77582): money that disappeared while playing → ask the game name first.
describe('reportsBalanceGoneWhilePlaying', () => {
  it.each([
    "When I deposit 100 it's all ready ok but when I play the slot game my money is gone",
    'my balance disappeared while playing super ace',
    'I was playing slots and suddenly my credits vanished',
    'nawala yung pera ko habang naglalaro ako',
    'naglaro lang ako tapos nawala balance ko',
    'my money is missing after I played the game',
  ])('asks the game name: %s', (t) => expect(reportsBalanceGoneWhilePlaying(t)).toBe(true));

  it.each([
    'i keep losing my money on slots',            // loss vent → loss reply
    'puro talo, nawala pera ko sa laro',           // loss vent (talo)
    'my withdrawal is gone, i played all day',     // WD flow
    'my deposit is not credited yet',              // deposit flow (no play, no gone)
    'my money is gone',                            // no game context → normal path
    'how do i play super ace?',                    // how-to
    'the game is gone from the app',               // no money word
  ])('leaves alone: %s', (t) => expect(reportsBalanceGoneWhilePlaying(t)).toBe(false));
});
