// Rating form per market (owner 2026-12-05): follows the business type and
// language; editable with guards (src/feedback/survey.ts).
import { describe, it, expect } from 'vitest';
import { businessKind, defaultSurvey, sanitizeSurvey, optionLabel, slugOf, surveyLangOf } from '../../src/feedback/survey.js';
import { feedbackSurveyConfig } from '../../src/config/store.js';
import { menuNeedsEnglish } from '../../src/lib/quick-menu-l10n.js';

describe('defaults per business type and language', () => {
  it('maps the Markets business descriptions', () => {
    expect(businessKind('')).toBe('casino');
    expect(businessKind('OptiShop, an online shop (e-commerce)')).toBe('shop');
    expect(businessKind('Demo Toko3, a restaurant and food & beverage business')).toBe('fnb');
    expect(businessKind('RRFX, a futures and forex brokerage')).toBe('finance');
    expect(businessKind('RR Express, a logistics, courier and delivery company')).toBe('logistics');
    expect(businessKind('We sell flowers')).toBe('general');
  });
  it('casino (English) keeps exactly the original card options', () => {
    const c = defaultSurvey('casino', 'en'); const old = feedbackSurveyConfig();
    for (const k of ['ratingOptions', 'resolvedOptions', 'featureOptions', 'positiveOptions'] as const) expect(c[k]).toEqual(old[k]);
    expect(c.titles.rating).toBe('How would you rate this chat?');
  });
  it('an online shop gets shop options, no casino wording', () => {
    const c = defaultSurvey('shop', 'id');
    const text = JSON.stringify(c);
    expect(text).not.toMatch(/Gaming|Deposit|Bonus/i);
    expect(c.featureOptions.map((o) => o.label)).toContain('Pengiriman cepat');
    expect(c.titles.rating).toMatch(/penilaian/);
    expect(c.submit).toBe('Kirim');
  });
  it('an English F&B market gets English F&B options', () => {
    const c = defaultSurvey('fnb', 'en');
    expect(c.featureOptions.map((o) => o.label)).toEqual(['Food taste', 'Service', 'Prices & promos', 'Delivery']);
    expect(c.ratingOptions.map((o) => o.value)).toEqual(['excellent', 'good', 'average']);
  });
  it('language: Indonesian markets → id, everything else → en', () => {
    expect(surveyLangOf('id')).toBe('id'); expect(surveyLangOf('en')).toBe('en'); expect(surveyLangOf('tl')).toBe('en');
  });
});

describe('sanitizeSurvey (guard, rule 4c)', () => {
  const base = defaultSurvey('shop', 'id');
  it('rating / resolved values stay fixed — only icon + label change', () => {
    const r = sanitizeSurvey({ ...base, ratingOptions: [{ value: 'hacked', icon: '⭐', label: 'Top' }, { value: 'excellent', icon: '🌟', label: 'Mantap' }] }, base);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.card.ratingOptions.map((o) => o.value)).toEqual(['excellent', 'good', 'average']);
      expect(r.card.ratingOptions[0]).toEqual({ value: 'excellent', icon: '🌟', label: 'Mantap' });
    }
  });
  it('custom options get stable slug values, deduplicated', () => {
    const r = sanitizeSurvey({ ...base, featureOptions: [{ value: '', icon: '🧁', label: 'Kue Enak!' }, { value: '', icon: '', label: 'Kue enak' }, { value: 'x', icon: '', label: 'Lain' }] }, base);
    expect(r.ok && r.card.featureOptions.map((o) => o.value)).toEqual(['kue_enak', 'kue_enak_2', 'x']);
    expect(slugOf('Harga & Promo')).toBe('harga_promo');
  });
  it('a shown question needs 2+ options; an empty title hides it', () => {
    expect(sanitizeSurvey({ ...base, featureOptions: [{ value: 'a', icon: '', label: 'A' }] }, base).ok).toBe(false);
    const hidden = sanitizeSurvey({ ...base, titles: { ...base.titles, feature: '' }, featureOptions: [] }, base);
    expect(hidden.ok && hidden.card.featureOptions).toEqual([]);
  });
  it('blank required texts fall back to the default', () => {
    const r = sanitizeSurvey({ ...base, titles: { ...base.titles, rating: '  ' }, submit: '' }, base);
    expect(r.ok && r.card.titles.rating).toBe(base.titles.rating);
    expect(r.ok && r.card.submit).toBe('Kirim');
  });
  it('optionLabel: unknown values → null (stored as null, never a 400)', () => {
    expect(optionLabel(base.featureOptions, 'fast_delivery')).toBe('Pengiriman cepat');
    expect(optionLabel(base.featureOptions, 'gaming_experience')).toBeNull();
  });
});

describe('quick menu: English market detection', () => {
  it('flags an Indonesian starter-pack menu, not an English one', () => {
    expect(menuNeedsEnglish([{ label: 'Menu', subs: [{ label: 'Lihat Menu', text: 'Apa saja menu yang tersedia?' }] }])).toBe(true);
    expect(menuNeedsEnglish([{ label: 'Menu', subs: [{ label: 'See menu', text: 'What is on the menu?' }] }])).toBe(false);
  });
});
