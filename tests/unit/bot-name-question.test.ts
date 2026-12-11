import { expect, test } from 'vitest';
import { isBotNameQuestion, botNameReply } from '../../src/pipeline/index.js';

// Regression for 2026-09-15 (L-079): "what is your name?" was answered from a
// stale trained correction ("I'm Lorriane...") instead of the live ai_name
// dashboard setting. isBotNameQuestion gates the deterministic fast path that
// now answers this directly from config instead of ever going through
// retrieval/trained content.
test('recognizes a bare identity question, EN + TL, with an optional greeting prefix', () => {
  for (const t of ["what is your name?", "what's your name", 'Hi, who are you?', 'may I know your name?', 'sino ka', 'ano ang pangalan mo?', 'kumusta, sino po kayo?']) {
    expect(isBotNameQuestion(t), t).toBe(true);
  }
});

test('does not fire when the identity question rides along with something else', () => {
  for (const t of ["what's your name and how do I deposit?", 'who are you, can you help me withdraw', 'what is the minimum deposit amount?']) {
    expect(isBotNameQuestion(t), t).toBe(false);
  }
});

test('botNameReply answers from the persona/name setting, never a hardcoded identity', () => {
  expect(botNameReply('en', 'female', 'Jess')).toMatch(/\bJess\b/);
  expect(botNameReply('tl', 'male', 'Jess')).toMatch(/\bJess\b/);
  // 'ai' persona never claims a human name, even if one happens to be set.
  expect(botNameReply('en', 'ai', 'Jess')).not.toMatch(/\bJess\b/);
  expect(botNameReply('en', 'ai', 'Jess')).toMatch(/AI/i);
  // No name configured for a female/male persona: don't invent one.
  expect(botNameReply('en', 'female', '')).not.toMatch(/\bLorriane\b/);
});
