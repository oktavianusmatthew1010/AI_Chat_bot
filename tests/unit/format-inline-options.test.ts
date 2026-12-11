import { expect, test } from 'vitest';
import { formatInlineOptions } from '../../src/pipeline/stages/gate.js';

// Conversation #12540: the clarify step wrote its options inline, so a bare
// "1"/"3" reply could not be matched to an option.
test('inline (1)/(2)/(3) options become one numbered option per line', () => {
  expect(formatInlineOptions('Hi! Do you want help with (1) understanding why you keep losing (RTP/randomness), (2) finding a specific game to try (Slots/Live/Fishing/Arcade/Sports), or (3) something else like reversing/withdrawing funds?'))
    .toBe('Hi! Do you want help with:\n1. understanding why you keep losing (RTP/randomness)\n2. finding a specific game to try (Slots/Live/Fishing/Arcade/Sports)\n3. something else like reversing/withdrawing funds');
});

test('Tagalog connectors ("o") and "n)" markers are handled', () => {
  expect(formatInlineOptions('Alin po dito: 1) deposit, 2) withdrawal, o 3) bonus?'))
    .toBe('Alin po dito:\n1. deposit\n2. withdrawal\n3. bonus');
});

test.each([
  ['already a list', 'Options:\n1) A\n2) B'],
  ['a single marker', 'Please send (1) screenshot of the receipt.'],
  ['out-of-order numbers', 'Pick (2) or (1).'],
  ['a stray amount', 'I deposited 500) and it is gone'],
  ['plain text', 'I fully understand that losing in a game can be a very disappointing experience.'],
])('leaves %s unchanged', (_label, text) => {
  expect(formatInlineOptions(text)).toBe(text);
});
