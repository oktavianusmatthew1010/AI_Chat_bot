import { describe, it, expect } from 'vitest';
import { WANTS_HUMAN_RE } from '../../src/pipeline/index.js';

describe('WANTS_HUMAN_RE', () => {
  it.each([
    'gusto ko po makausap ang agent', 'tao po please, agent', 'tao po', 'agent', 'agent po', 'live agent please',
    'pa-connect po sa agent', 'i want an agent', 'can i get a real person', 'kailangan ko ng tao',
    'talk to a live agent', 'makausap ko po yung customer service',
  ])('%s → human', (t) => expect(WANTS_HUMAN_RE.test(t)).toBe(true));

  it.each([
    'how to apply as agent', 'what is agent commission', 'do u have job openings? i want to apply as agent',
    'what is your name agent?', 'i am an agent of winmaya', 'how to become an agent',
  ])('%s → not human', (t) => expect(WANTS_HUMAN_RE.test(t)).toBe(false));
});
