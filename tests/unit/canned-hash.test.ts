// Typing "#holding" in the reply box lists matching canned responses (owner request 2026-10-15).
import { describe, expect, it } from 'vitest';
import { hashTokenAt, hashSuggestions } from '../../admin/lib/canned-hash';

describe('hashTokenAt', () => {
  it('finds the "#word" right before the caret', () => {
    expect(hashTokenAt('#holding', 8)).toEqual({ start: 0, query: 'holding' });
    expect(hashTokenAt('Hi po #hold', 11)).toEqual({ start: 6, query: 'hold' });
    expect(hashTokenAt('line one\n#', 10)).toEqual({ start: 9, query: '' });
  });
  it('ignores a # inside a word, after a space, or before the caret', () => {
    expect(hashTokenAt('ticket#123', 10)).toBeNull();
    expect(hashTokenAt('#holding now', 12)).toBeNull();
    expect(hashTokenAt('no hash here', 12)).toBeNull();
  });
});

describe('hashSuggestions', () => {
  it('lists each language of a bilingual response as its own row', () => {
    const rows = hashSuggestions([
      { id: 1, company: null, title: 'Holding', body: 'Please hold', variants: [{ lang: 'en', text: 'Please hold' }, { lang: 'tl', text: 'Sandali lang po' }] },
      { id: 2, company: 'BayPH', title: 'Holding Spiel', body: 'One moment', variants: [] },
    ]);
    expect(rows.map((r) => `${r.title}/${r.lang}`)).toEqual(['Holding/en', 'Holding/tl', 'Holding Spiel/en']);
    expect(rows[1]!.text).toBe('Sandali lang po');
  });
});
