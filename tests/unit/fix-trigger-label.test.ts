import { describe, it, expect } from 'vitest';
import { fixTriggerEligible } from '../../src/pipeline/stages/gate.js';

describe('fixTriggerEligible — bare labels and comparisons', () => {
  it('a definition label answers "what is", not "how to claim"', () => {
    expect(fixTriggerEligible('Free Ball (English)', 'what is free ball?')).toBe(true);
    expect(fixTriggerEligible('Free Ball (English)', 'free ball')).toBe(true);
    expect(fixTriggerEligible('Free Ball (English)', 'how to claim free ball')).toBe(false);
    expect(fixTriggerEligible('Free Balls Tagalog', 'paano kunin ang free ball')).toBe(false);
  });
  it('a comparison question skips a one-topic correction', () => {
    expect(fixTriggerEligible('Free Ball (English)', 'difference between free ball and refer and earn?')).toBe(false);
    expect(fixTriggerEligible('Refer and Earn', 'refer and earn vs free ball')).toBe(false);
  });
  it('an action label still answers its how-to', () => {
    expect(fixTriggerEligible('Download the App', 'how to download the app')).toBe(true);
    expect(fixTriggerEligible('How to withdraw', 'how to withdraw')).toBe(true);
  });
});
