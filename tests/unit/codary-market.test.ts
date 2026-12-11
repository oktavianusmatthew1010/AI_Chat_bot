import { describe, it, expect } from 'vitest';
import { classifyVariant, codaryTeamFor, isAgentFillIn } from '../../src/retrieval/codary-market.js';

const BD = ['BDJOSS', 'BDJOY', 'GOLDBD', 'GOODBD'];
const PK = ['PKJEET', 'PKNICE', 'PROPK', 'TEZPK'];

describe('codary market import — variant labels', () => {
  it('maps the market languages, whatever the editor typed', () => {
    expect(classifyVariant('Bengali', 'আমি কিভাবে', BD)).toEqual({ lang: 'bn', company: null });
    expect(classifyVariant('URDU Roman-2', 'Aap neechay diye gaye steps', PK)).toEqual({ lang: 'ur', company: null });
    expect(classifyVariant('Arabic urdu 4', 'میں ڈپازٹ', PK)?.lang).toBe('ur');
    expect(classifyVariant('spansih', '¿Cómo hago un depósito?', [])?.lang).toBe('es');
    expect(classifyVariant('English (EASYPAISA)', 'Open the Easypaisa app and tap the menu.', PK)?.lang).toBe('en');
  });

  it('a brand-named label is that brand’s copy, language from the text', () => {
    expect(classifyVariant('BDJOSS', 'অপেক্ষা করার জন্য ধন্যবাদ', BD)).toEqual({ lang: 'bn', company: 'BDJOSS' });
    expect(classifyVariant('PK JEET', 'Thank you for waiting.', PK)).toEqual({ lang: 'en', company: 'PKJEET' });
  });

  it('skips Tagalog leftovers, extra-miles closers, agent notes and other markets’ brands', () => {
    for (const l of ['Tagalog', 'TAGALOG', 'Extra miles', 'Extra miles-Urdu', 'DO NOT SEND', 'NOTE:', 'IF HAVE DUPLICATE', 'Formula', 'WINMAYA', ''])
      expect(classifyVariant(l, 'Some text here.', BD), l).toBeNull();
    // An "English" label holding a Tagalog body is a stale PH copy.
    expect(classifyVariant('English', 'Salamat po sa paghihintay ng iyong account.', BD)).toBeNull();
  });

  it('agent fill-ins stay out of AI answers', () => {
    expect(isAgentFillIn('Deposit via [PLACEHOLDER] is not available yet.')).toBe(true);
    expect(isAgentFillIn('Your bonus of ₱[XXX] was credited.')).toBe(true);
    expect(isAgentFillIn('Tap [Deposit] then choose GCash.')).toBe(false);
  });

  it('finds the Codary team by the market name', () => {
    const teams = [{ id: 5, name: 'PHP' }, { id: 6, name: 'BDT' }, { id: 7, name: 'PKR' }, { id: 13, name: 'MXN' }];
    expect(codaryTeamFor('BDT', teams)).toBe(6);
    expect(codaryTeamFor('mxn', teams)).toBe(13);
    expect(codaryTeamFor('MYR', teams)).toBeNull();
  });
});
