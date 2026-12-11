import { describe, it, expect } from 'vitest';
import { asOneQuestion } from '../../src/pipeline/stages/contextualize.js';

describe('asOneQuestion', () => {
  it('flattens a multi-line numbered list and drops "something else"', () => {
    expect(asOneQuestion('What do you mean by “Ferrari”?\n1. A specific game or slot titled Ferrari\n2. A promotion/bonus related to Ferrari\n3. Something else (please describe)'))
      .toBe('What do you mean by “Ferrari” — a specific game or slot titled Ferrari or a promotion/bonus related to Ferrari?');
  });
  it('flattens an inline numbered list', () => {
    expect(asOneQuestion('Which one do you mean? 1. Cashback 2. Daily Free'))
      .toBe('Which one do you mean — Cashback or Daily Free?');
  });
  it('leaves a natural question alone', () => {
    const q = 'Just to check, do you mean the Ferrari slot game or a Ferrari promo? 😊';
    expect(asOneQuestion(q)).toBe(q);
  });
});
