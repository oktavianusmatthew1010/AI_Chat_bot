import { describe, it, expect } from 'vitest';
import { surveyQuestion, pickOption } from '../../src/connectors/whatsapp/wa-survey.js';
import { defaultSurvey } from '../../src/feedback/survey.js';

describe('WhatsApp feedback survey (JavaFX QA ADMWA-015)', () => {
  const card = defaultSurvey('finance', 'id');
  it('numbers the web card options', () => {
    const q = surveyQuestion(card, 'rating', 'id');
    expect(q.startsWith(card.titles.rating)).toBe(true);
    expect(q).toContain(`1. ${card.ratingOptions[0]!.icon} ${card.ratingOptions[0]!.label}`);
    expect(q).toContain('Balas dengan angka');
  });
  it('takes a digit, an icon or the label', () => {
    expect(pickOption('2', card.ratingOptions)).toBe(card.ratingOptions[1]!.value);
    expect(pickOption(' 1. ', card.resolvedOptions)).toBe('yes');
    expect(pickOption(card.ratingOptions[0]!.icon, card.ratingOptions)).toBe('excellent');
    expect(pickOption(card.resolvedOptions[1]!.label, card.resolvedOptions)).toBe('no');
  });
  it('anything else is not an answer', () => {
    expect(pickOption('9', card.ratingOptions)).toBeNull();
    expect(pickOption('saya mau tanya deposit', card.ratingOptions)).toBeNull();
  });
});
