import { describe, it, expect } from 'vitest';
import {
  parseSelfIntro, selfIntroAckReply, isIdentityOnlyAsk, reportsAccountProblem, classifyPendingTurn,
  isRecallQuestion, looksCompoundQuestion, unsupportedMethodsNamed, unsupportedMethodNote,
} from '../../src/pipeline/stages/conversation.js';

// QA report 2026-09-28 — each case below is a message from that run.

describe('parseSelfIntro', () => {
  it('reads a bare username statement', () => {
    expect(parseSelfIntro('My username is johnny123')).toEqual({ kind: 'username', value: 'johnny123', correction: false });
  });
  it('tolerates greeting/help filler around it', () => {
    expect(parseSelfIntro('Hi, I need help. My username is johnny123')?.value).toBe('johnny123');
  });
  it('reads a typo correction', () => {
    expect(parseSelfIntro("Sorry typo, it's actually johnny321")).toEqual({ kind: 'username', value: 'johnny321', correction: true });
  });
  it('reads a name introduction', () => {
    expect(parseSelfIntro("Hi, I'm Budi")).toMatchObject({ kind: 'name', value: 'Budi' });
  });
  it('is not bare when a problem rides along', () => {
    expect(parseSelfIntro('My username is qa_tester77. My GCash deposit of 1000 PHP is not credited')).toBeNull();
    expect(parseSelfIntro('my username is johnny123 and I cannot log in')).toBeNull();
  });
  it('never treats a complaint word as the username', () => {
    expect(parseSelfIntro('my username is wrong')).toBeNull();
    expect(parseSelfIntro('my account is locked')).toBeNull();
    expect(parseSelfIntro("sorry, it's actually fine")).toBeNull();
  });
  it('ignores questions', () => {
    expect(parseSelfIntro('Do you still need my username?')).toBeNull();
  });
  it('acks without promising anything', () => {
    const r = selfIntroAckReply({ kind: 'username', value: 'johnny321', correction: true }, 'en');
    expect(r).toContain('johnny321');
    expect(r).toMatch(/help/i);
  });
});

describe('reportsAccountProblem', () => {
  it.each([
    'nanalo ako sa spin wheel pero hindi pa pumasok yung bonus ko',
    'my deposit is not credited',
    'I have not received my withdrawal',
    'my withdrawal is still pending',
  ])('problem: %s', (q) => expect(reportsAccountProblem(q)).toBe(true));
  it.each([
    'Hello po, paano mag withdraw?',
    'Gaano katagal bago pumasok sa GCash ko?',
    'How do I withdraw?',
  ])('how-to: %s', (q) => expect(reportsAccountProblem(q)).toBe(false));
});

describe('isIdentityOnlyAsk', () => {
  it('flags the Tagalog owner correction that answered "paano mag withdraw?"', () => {
    expect(isIdentityOnlyAsk('Bakit Hindi ako maka withdraw gamit gcash? Paumanhin po. Upang masuri ang iyong account, maaari ko bang hilingin ang iyong Username para sa pag-verify?')).toBe(true);
  });
  it('flags the English ask', () => {
    expect(isIdentityOnlyAsk('In order to check your account, may I kindly request your Username for verification?')).toBe(true);
  });
  it('does not flag a numbered how-to that mentions username', () => {
    expect(isIdentityOnlyAsk('1. Tap Login.\n2. Enter your username and password.\n3. Tap Submit.')).toBe(false);
  });
  it('does not flag an ordinary answer', () => {
    expect(isIdentityOnlyAsk('The minimum withdrawal amount is PHP 100 via GCash or PayMaya.')).toBe(false);
  });
});

describe('classifyPendingTurn', () => {
  it('meta question about the ask', () => {
    expect(classifyPendingTurn('Do you still need my username?')).toBe('meta');
    expect(classifyPendingTurn('what else do you need')).toBe('meta');
  });
  it('a new question', () => {
    expect(classifyPendingTurn('Separately, how do I withdraw?')).toBe('question');
    expect(classifyPendingTurn('ok also I want to withdraw after that. what do you need from me?')).toBe('question');
    expect(classifyPendingTurn('Which username do you have for me now?')).toBe('question');
  });
  it('a reply to the ask', () => {
    expect(classifyPendingTurn("I can't find the receipt")).toBe('reply');
    expect(classifyPendingTurn("don't have it")).toBe('reply');
    expect(classifyPendingTurn('ok wait')).toBe('reply');
  });
});

describe('isRecallQuestion', () => {
  it.each([
    "By the way, what's my name?",
    'How much did I say I deposited, and via which method?',
    'Which username do you have for me now?',
    'Which username do you have on file for me now?',
  ])('recall: %s', (q) => expect(isRecallQuestion(q)).toBe(true));
  it.each([
    'what is my name on my account?',
    'What is the minimum deposit?',
    'how much is the maximum withdrawal?',
  ])('not recall: %s', (q) => expect(isRecallQuestion(q)).toBe(false));
});

describe('looksCompoundQuestion', () => {
  it('splits register + welcome bonus', () => {
    expect(looksCompoundQuestion('How do I register, and is there a welcome bonus for new players?')).toBe(true);
  });
  it('two question marks', () => {
    expect(looksCompoundQuestion('What is the minimum deposit? And how long does it take?')).toBe(true);
  });
  it.each([
    'How long does it usually take?',
    "I have two problems: my deposit didn't go through and I can't log in",
    'What is the minimum for GCash and Maya?',
  ])('single: %s', (q) => expect(looksCompoundQuestion(q)).toBe(false));
});

describe('unsupported payment methods', () => {
  const PH = [{ name: 'GCash', aliases: ['g-cash'] }, { name: 'PayMaya', aliases: ['maya'] }];
  it('BCA is not a PH method', () => {
    expect(unsupportedMethodsNamed("What's the minimum withdrawal via BCA bank transfer?", PH)).toEqual(['BCA']);
  });
  it('supported methods and brand names are not flagged', () => {
    expect(unsupportedMethodsNamed('minimum deposit via GCash?', PH)).toEqual([]);
    expect(unsupportedMethodsNamed('how to deposit with maya', PH)).toEqual([]);
    expect(unsupportedMethodsNamed('how to deposit on Winmaya', PH)).toEqual([]);
  });
  it('needs a payment context', () => {
    expect(unsupportedMethodsNamed('is BCA a bank?', PH)).toEqual([]);
  });
  it('no configured list → no note', () => {
    expect(unsupportedMethodsNamed('withdraw via BCA', [])).toEqual([]);
  });
  it('note names both the method and what we support', () => {
    const n = unsupportedMethodNote(['BCA'], PH, 'en');
    expect(n).toContain('BCA');
    expect(n).toContain('GCash and PayMaya');
  });
});

// Round 2 (QA re-test 2026-09-28).
import { splitCompoundQuestion, looksLikeQuestion, decideUsernameIntro, usernameConflictQuestion, resolveUsernameChoice } from '../../src/pipeline/stages/conversation.js';
import { fixTriggerEligible, asksHowLong } from '../../src/pipeline/stages/gate.js';

describe('splitCompoundQuestion', () => {
  it('splits at the joiner that starts the second question', () => {
    expect(splitCompoundQuestion('How do I register, and is there a welcome bonus?')).toEqual(['How do I register?', 'Is there a welcome bonus?']);
  });
  it('splits on two question marks', () => {
    expect(splitCompoundQuestion('What is the minimum deposit? How long does it take?')).toHaveLength(2);
  });
  it('leaves a single question alone', () => {
    expect(splitCompoundQuestion('How long does it take?')).toEqual([]);
  });
});

describe('looksLikeQuestion', () => {
  it('question vs correction', () => {
    expect(looksLikeQuestion('Which username do you have for me now?')).toBe(true);
    expect(looksLikeQuestion("Sorry typo, it's actually johnny321")).toBe(false);
  });
});

describe('fixTriggerEligible — round 2 sub-question pairs', () => {
  it('a minimum correction never answers a maximum question', () => {
    expect(fixTriggerEligible('What is the minimum withdrawal amount?', 'What is the maximum deposit amount?')).toBe(false);
    expect(fixTriggerEligible('What is the minimum withdrawal amount?', 'What is the minimum withdrawal?')).toBe(true);
  });
  it('a non-timing correction never answers a timing question', () => {
    expect(fixTriggerEligible('What is the minimum withdrawal amount?', 'Gaano katagal bago pumasok?')).toBe(false);
    expect(fixTriggerEligible('What is the minimum withdrawal amount?', 'How long does a withdrawal take?')).toBe(false);
  });
  it('a general intro never answers a requirement question', () => {
    expect(fixTriggerEligible('tell me about refer and earn', 'Does my friend need to deposit first to get the referral bonus?')).toBe(false);
    expect(fixTriggerEligible('free balls need to deposit?', 'do I need to deposit for free balls?')).toBe(true);
  });
  it('asksHowLong', () => {
    expect(asksHowLong('How long does it take?')).toBe(true);
    expect(asksHowLong('Gaano katagal bago pumasok sa GCash ko?')).toBe(true);
    expect(asksHowLong('How do I withdraw?')).toBe(false);
  });
});

// docs/chat_issue.md re-validation 2026-09-28.
import { promoFamiliesAsked, headingOutOfPromoScope, replyAsksQuestion } from '../../src/pipeline/stages/conversation.js';

describe('promotion scope', () => {
  it('a referral question drops Mega Share / Free Ball chunks, keeps referral + neutral ones', () => {
    const asked = promoFamiliesAsked('Does my friend need to deposit first?', 'Does my friend need to deposit first to get the referral bonus?');
    expect([...asked]).toEqual(['referral']);
    expect(headingOutOfPromoScope('WHAT IS MEGA SHARE DAY? — CLAIM BONUS - FOR FRIEND — ENG', asked)).toBe(true);
    expect(headingOutOfPromoScope('WHAT IS FREE BALL ? — HOW TO CLAIM REFER BALL ? — ENG', asked)).toBe(true);
    expect(headingOutOfPromoScope('BONUS AFTER REFERRING FRIEND — HOW TO CLAIM REFERRAL BONUS — ENG', asked)).toBe(false);
    expect(headingOutOfPromoScope('how much commission per invite', asked)).toBe(false);
    expect(headingOutOfPromoScope('DEPOSIT GENERAL — HOW TO DEPOSIT GCASH — ENG', asked)).toBe(false);
  });
  it('no promo named → nothing filtered', () => {
    expect(headingOutOfPromoScope('WHAT IS MEGA SHARE DAY?', promoFamiliesAsked('how do I withdraw?'))).toBe(false);
  });
});

describe('replyAsksQuestion', () => {
  it('question replies vs answers', () => {
    expect(replyAsksQuestion('To better assist you, may I know which Deposit method you would like to use? GCash or Paymaya?')).toBe(true);
    expect(replyAsksQuestion('I’m sorry to hear that you’re having a frustrating experience. Could you please let me know what happened or what issue you’re experiencing? I’ll be happy to help.')).toBe(true);
    expect(replyAsksQuestion('Withdrawals normally take up to 10 minutes to complete, po. 🙂')).toBe(false);
  });
});

describe('speed words are timing questions', () => {
  it('asksHowLong covers faster/slow', () => {
    expect(asksHowLong('how can i making more fast for deposit')).toBe(true);
    expect(asksHowLong('why is your deposit slow?')).toBe(true);
    expect(fixTriggerEligible('how to deposit', 'how can i making more fast for deposit')).toBe(false);
  });
});

import { weakFixSharesTopic } from '../../src/pipeline/stages/gate.js';
describe('weak owner-correction topic overlap', () => {
  it('rejects a same-shape, different-topic correction', () => {
    expect(weakFixSharesTopic("I can't remember my username. Where can I find it?", "Let's start with the second one", "I can't log in—please help me with the login issue")).toBe(false);
  });
  it('keeps a correction that shares the topic', () => {
    expect(weakFixSharesTopic('how to withdraw', 'Separately, how do I withdraw?')).toBe(true);
    expect(weakFixSharesTopic('i keep losing', 'i keep lose money')).toBe(true);
  });
});

describe('stated-username state (bea_21 then bea_17, owner report 2026-09-30)', () => {
  it('saves when none on record, acknowledges the same one, asks on a different one', () => {
    expect(decideUsernameIntro(null, 'bea_21', false)).toBe('save');
    expect(decideUsernameIntro('bea_21', 'BEA_21', false)).toBe('same');
    expect(decideUsernameIntro('bea_21', 'bea_17', false)).toBe('conflict');
    expect(decideUsernameIntro('bea_21', 'bea_17', true)).toBe('save');
  });
  it('asks which username is the account', () => {
    expect(usernameConflictQuestion('bea_21', 'bea_17', 'en'))
      .toBe('You mentioned bea_21 earlier. Which username is your account: bea_21 or bea_17?');
    expect(usernameConflictQuestion('bea_21', 'bea_17', 'tl')).toContain('bea_21 o bea_17');
  });
  it('resolves the customer\'s pick', () => {
    expect(resolveUsernameChoice('bea_17', 'bea_21', 'bea_17')).toBe('bea_17');
    expect(resolveUsernameChoice('it\'s bea_21 po', 'bea_21', 'bea_17')).toBe('bea_21');
    expect(resolveUsernameChoice('my username is bea_17.', 'bea_21', 'bea_17')).toBe('bea_17');
    expect(resolveUsernameChoice('bea_17 not bea_21', 'bea_21', 'bea_17')).toBe('bea_17');
    expect(resolveUsernameChoice('the first one', 'bea_21', 'bea_17')).toBe('bea_21');
    expect(resolveUsernameChoice('the second one', 'bea_21', 'bea_17')).toBe('bea_17');
    expect(resolveUsernameChoice('bea_21 or bea_17', 'bea_21', 'bea_17')).toBeNull();
    expect(resolveUsernameChoice('how do i deposit', 'bea_21', 'bea_17')).toBeNull();
    expect(resolveUsernameChoice('bea_171', 'bea_21', 'bea_17')).toBeNull();
  });
});
