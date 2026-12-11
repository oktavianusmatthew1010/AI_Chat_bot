import { describe, it, expect } from 'vitest';
import { cantFindMoneyFeature } from '../../src/pipeline/stages/conversation.js';

describe('cantFindMoneyFeature', () => {
  it.each([
    ["i can't find the wd function", 'withdraw'],
    ['I cant find the withdraw button', 'withdraw'],
    ['where is the withdrawal option?', 'withdraw'],
    ["where's the withdraw", 'withdraw'],
    ["i can't find the depo function", 'deposit'],
    ["i can't find the deposit function", 'deposit'],
    ['I cannot see the deposit button', 'deposit'],
    ['where can i find deposit', 'deposit'],
    ['hindi ko makita yung withdraw button', 'withdraw'],
    ['nasaan po yung deposit', 'deposit'],
    ['i didnt find any wd', 'withdraw'],
    ["I didn't find any withdrawal", 'withdraw'],
    ["i can't see the withdraw", 'withdraw'],
    ['i cant find deposit', 'deposit'],
  ])('%s → %s', (msg, want) => {
    expect(cantFindMoneyFeature(msg)).toBe(want);
  });

  it.each([
    "I can't find my deposit",
    'where is my withdrawal?',
    "where's the deposit I made",
    "can't see the 500 withdrawal",
    'deposit not received',
    'How can I withdraw?',
    "can't find the deposit or withdraw button",
    "i can't find the game",
    "i can't see the withdrawal in my gcash",
    "didn't see any withdrawal yet",
    "i can't find the withdrawal in the history",
    '',
  ])('%s → null', (msg) => {
    expect(cantFindMoneyFeature(msg)).toBeNull();
  });
});
