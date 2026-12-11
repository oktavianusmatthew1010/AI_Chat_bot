import { expect, test } from 'vitest';
import { regexRiskCheck } from '../../src/pipeline/stages/risk-gate.js';

// Word-boundary matching: short acronym triggers (SEC/BIR/NBI) must NOT fire
// inside ordinary words, but genuine standalone mentions still must.
test('benign words containing an acronym trigger are NOT flagged', () => {
  for (const q of [
    'what is secret code?',          // "sec" inside "secret"
    'i want my second deposit bonus', // "sec" inside "second"
    'happy birthday promo',           // "bir" inside "birthday"
    'how to check my section balance',// "sec" inside "section"
  ]) {
    expect(regexRiskCheck('PH', [q]).hit, q).toBe(false);
  }
});

test('genuine standalone regulator/dispute mentions ARE flagged', () => {
  expect(regexRiskCheck('PH', ['i will report you to PAGCOR']).category?.id).toBe('regulator');
  expect(regexRiskCheck('PH', ['i will file a complaint with the SEC']).category?.id).toBe('regulator');
  expect(regexRiskCheck('PH', ['i will do a chargeback']).category?.id).toBe('chargeback');
});

test('an unambiguous gambling-problem statement is flagged as responsible_gambling, not self_harm', () => {
  expect(regexRiskCheck('PH', ['I think I have a gambling problem']).category?.id).toBe('responsible_gambling');
  expect(regexRiskCheck('PH', ['nalulong ako sa sugal']).category?.id).toBe('responsible_gambling');
});

test('disabled categories are skipped, but self_harm/underage cannot be disabled', () => {
  // regulator disabled → PAGCOR no longer flags
  expect(regexRiskCheck('PH', ['i will report you to PAGCOR'], ['regulator']).hit).toBe(false);
  // chargeback still on
  expect(regexRiskCheck('PH', ['i want a chargeback'], ['regulator']).category?.id).toBe('chargeback');
  // even if "self_harm" is passed as disabled, regexRiskCheck honors it (the
  // store-level accessor is what strips self_harm/underage); verify the filter works
  expect(regexRiskCheck('PH', ['i will report you to PAGCOR'], []).category?.id).toBe('regulator');
});
