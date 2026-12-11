import { describe, it, expect } from 'vitest';
import { liveAgentButtonDecision as d, sameQuestion } from '../../src/pipeline/index.js';

const t = (intent: string | null, text: string, sentiment: string | null = 'neutral') => ({ intent, sentiment, text });

// Owner 2026-10-28: the "Yes, Live Agent" button only when needed (smart mode):
// the same question asked again, or the mood turning angry.
describe('liveAgentButtonDecision', () => {
  it('first answered question → no Live Agent button', () =>
    expect(d([t('promotion_claim_specific', 'paano mag claim ng daily free?')])).toEqual({ show: false, why: 'answered' }));

  it('staging #2516: five different questions, calm → never the button (three were faq_how_to)', () => {
    const chat = [
      t('withdrawal_delayed', 'I made a withdrawal but it has not been received yet.'),
      t('faq_how_to', 'How do I add an e-wallet to my account?'),
      t('faq_how_to', 'What is the minimum withdrawal amount?'),
      t('password_reset', 'I forgot my password, how can I reset it?'),
      t('faq_how_to', 'How can I withdraw?'),
    ];
    for (let i = 1; i <= chat.length; i++) expect(d(chat.slice(0, i)).show).toBe(false);
  });

  it('the same question again → button', () => {
    expect(d([t('promotion_claim_specific', 'paano mag claim ng daily free?'), t('promotion_claim_specific', 'saan po makikita yung daily free?')]))
      .toEqual({ show: true, why: 'same_question' });
    expect(d([t('faq_how_to', 'How can I withdraw?'), t('faq_how_to', 'how do i withdraw')]).why).toBe('same_question');
    expect(d([t('faq_how_to', 'What is the minimum withdrawal?'), t('faq_how_to', 'minimum withdraw amount po?')]).why).toBe('same_question');
  });

  it('same label, different question → no button', () => {
    expect(d([t('faq_how_to', 'How do I deposit using GCash?'), t('faq_how_to', 'How do I deposit using PayMaya?')]).show).toBe(false);
    expect(d([t('faq_how_to', 'What is the minimum withdrawal amount?'), t('faq_how_to', 'How can I withdraw?')]).show).toBe(false);
    expect(d([t('promotion_claim_specific', 'how to claim daily free?'), t('promotion_claim_specific', 'how to claim cashback?')]).show).toBe(false);
    // staging #2560: a follow-up on the same subject is a new question
    expect(d([t('faq_how_to', 'How can I deposit using PayMaya?'), t('faq_how_to', 'Can I deposit using a payment method other than GCash or PayMaya?')]).show).toBe(false);
  });

  it('same words, different topic label → no button', () =>
    expect(d([t('withdrawal_delayed', 'my withdrawal is not received'), t('faq_how_to', 'How can I withdraw?')]).show).toBe(false));

  it('mood turns angry → button', () =>
    expect(d([t('faq_how_to', 'How do I deposit?'), t('complaint', 'ANG TAGAL NYO!!!', 'angry')])).toEqual({ show: true, why: 'mood' }));

  it('critical counts too; frustrated only after a calm start', () => {
    expect(d([t('other', 'x', 'critical')]).show).toBe(true);
    expect(d([t('other', 'x', 'frustrated')]).show).toBe(false);
    expect(d([t('faq_how_to', 'How do I deposit?'), t('complaint', 'nakakainis na kayo', 'frustrated')])).toEqual({ show: true, why: 'mood_shift' });
  });

  it('greetings never count as a repeat', () =>
    expect(d([t('greeting', 'hello po'), t('greeting', 'hello po')]).show).toBe(false));
});

describe('sameQuestion', () => {
  it('needs most of the words shared (≥ 60% of the longer question)', () => {
    expect(sameQuestion('How can I withdraw?', 'withdraw po')).toBe(true);
    expect(sameQuestion('paano mag claim ng daily free?', 'saan po makikita yung daily free?')).toBe(true);
    expect(sameQuestion('How can I deposit using PayMaya?', 'Can I deposit using a payment method other than GCash or PayMaya?')).toBe(false);
    expect(sameQuestion('How do I deposit using GCash?', 'How do I deposit using PayMaya?')).toBe(false);
    expect(sameQuestion('hello', '')).toBe(false);
  });
});
