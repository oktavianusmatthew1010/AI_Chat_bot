// ReqAI TKT-0502 / #91005 (PROPH): a bare "Paano maglaro" → the basic steps to start, not the Free Ball steps.
import { expect, test } from 'vitest';
import { bareHowToPlay, HOW_TO_START_PLAYING } from '../../src/pipeline/stages/conversation.js';

const HI = 'Hi! 😊 How can I help you today?';
test('a bare how-to-play after a greeting gets the start steps', () => {
  for (const t of ['Paano maglaro', 'paano po maglaro?', 'How to play', 'pano mag laro dito']) expect(bareHowToPlay(t, HI), t).toBe(true);
  expect(HOW_TO_START_PLAYING.en).toMatch(/^To get started, you first need to register an account on our website\./);
});
test('after a promo answer, or with a game named, it keeps the normal answer', () => {
  expect(bareHowToPlay('Paano maglaro', 'Para maglaro … i-tap ang Free Ball')).toBe(false);
  expect(bareHowToPlay('paano maglaro ng sabong', HI)).toBe(false);
  expect(bareHowToPlay('paano maglaro para manalo', HI)).toBe(false);
});
