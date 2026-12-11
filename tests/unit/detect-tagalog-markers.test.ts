import { describe, expect, it, test } from 'vitest';
import { hasTagalogMarkers, looksClearlyEnglish, looksLikeIdentifierToken } from '../../src/pipeline/stages/detect.js';

// Regression for a live report: genuine Tagalog messages that happen not to
// contain any of the (curated, non-exhaustive) TL_MARKERS words were falling
// through to looksClearlyEnglish() and getting misclassified as English,
// which made resolveReplyLang() answer a Tagalog inquiry in English. These
// all use only common Tagalog function words that were previously missing
// from the marker list (na, pa, din/rin, siya/sila/niya/nila, kung, pero,
// alam, ayaw, huwag/wag, ganito/ganyan/ganoon, diyan/doon/dito, iyo/inyo/atin/amin).
test('genuine Tagalog messages without the old marker words are still detected as Tagalog', () => {
  const samples = [
    'sobra na to ha',
    'ganito palagi mangyayari sakin',
    'pa rin ba pending yung withdraw ko',
    'di ko alam kung bakit ganito',
    'huwag niyo akong ligawan',
    'pero bakit ganito palagi',
    'siya na lang gumawa nun',
    'sila ba responsable dito',
    'din naman dapat maayos agad',
  ];
  for (const s of samples) {
    expect(hasTagalogMarkers(s), s).toBe(true);
    expect(looksClearlyEnglish(s), s).toBe(false);
  }
});

// "to" is deliberately NOT a Tagalog marker even though it's a colloquial
// short form of "ito" — as a bare token it collides with the English
// preposition/infinitive marker far too often ("how TO reset", "want TO
// withdraw") for this PH support desk to treat it as a Tagalog signal.
test('English messages using "to" as a preposition/infinitive marker are unaffected', () => {
  const samples = [
    'how to wd',
    'i forgot my password, how to reset my password',
    'how do i deposit using paymaya',
    'i want to close my account',
  ];
  for (const s of samples) {
    expect(hasTagalogMarkers(s), s).toBe(false);
    expect(looksClearlyEnglish(s), s).toBe(true);
  }
});

// Regression for a live report: a bare username/member-ID reported in
// answer to the bot's own "may I have your username?" was flipping an
// ongoing Tagalog conversation's reply language to English, because a
// single Latin-alphabet token like "sonjay007" passes looksClearlyEnglish.
// These identifier-shaped tokens (real live examples) must be recognized so
// resolveReplyLang can treat them as carrying no language content.
test('bare usernames/member-IDs are recognized as identifier tokens, not language content', () => {
  const usernames = ['sonjay007', 'qwerty21', 'rhose98', 'abc1234', 'ukinnam2025', 'bheng19', 'member1234445', 'juan_dela.cruz'];
  for (const s of usernames) {
    expect(looksLikeIdentifierToken(s), s).toBe(true);
  }
});

// A plain English word (no digit/underscore/dot) is NOT an identifier token —
// it stays the documented, deliberate "gcash" exception (2026-09-15 policy):
// a real word still flips the reply language, only identifier-shaped input
// does not.
test('a plain English word is not mistaken for an identifier token', () => {
  const words = ['gcash', 'english', 'withdraw'];
  for (const s of words) {
    expect(looksLikeIdentifierToken(s), s).toBe(false);
  }
  // Multi-word text and empty input are never identifier tokens either.
  expect(looksLikeIdentifierToken('how to wd')).toBe(false);
  expect(looksLikeIdentifierToken('')).toBe(false);
  expect(looksLikeIdentifierToken('09171234567')).toBe(false); // pure digits, no letters — falls to normal detection
});

describe('Tagalog question words without older markers (QA 2026-09-28)', () => {
  it('"Gaano katagal bago pumasok?" is not clearly English', async () => {
    const { looksClearlyEnglish, hasTagalogMarkers } = await import('../../src/pipeline/stages/detect.js');
    expect(hasTagalogMarkers('Gaano katagal bago pumasok?')).toBe(true);
    expect(looksClearlyEnglish('Gaano katagal bago pumasok?')).toBe(false);
    expect(looksClearlyEnglish('How long does it take?')).toBe(true);
  });
});

describe('Tagalog glued to numbers / short forms (#31211, 2026-10-03)', () => {
  it('"10,000po deposit pag VIP" is Tagalog, not English', () => {
    expect(hasTagalogMarkers('10,000po deposit pag VIP')).toBe(true);
    expect(looksClearlyEnglish('10,000po deposit pag VIP')).toBe(false);
    expect(hasTagalogMarkers('500po na deposit ko')).toBe(true);
    expect(hasTagalogMarkers('sunod sunod na talo')).toBe(true);
  });
  it('plain English with numbers stays English', () => {
    for (const t of ['500pesos deposit', 'deposit 1000 via gcash', 'my username is okta22', 'How can I withdraw?', 'Free Spin promo']) {
      expect(looksClearlyEnglish(t)).toBe(true);
    }
  });
});

// #80876: "may patunay nako" (all Tagalog) read as English → the chat flipped.
test('patunay / nako are Tagalog markers', () => {
  expect(hasTagalogMarkers('may patunay nako')).toBe(true);
  expect(hasTagalogMarkers('naku wala pa')).toBe(true);
});

// #85352: Taglish with "poba" / "tig" read as English.
test('"I mean if end of the month may tig 100 bunos poba" has Tagalog markers', async () => {
  const { hasTagalogMarkers } = await import('../../src/pipeline/stages/detect.js');
  expect(hasTagalogMarkers('I mean if end of the month may tig 100 bunos poba')).toBe(true);
});
