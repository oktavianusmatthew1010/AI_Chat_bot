// Codary side panel (ReqAI TKT-0490): brand default, language filter, insert.
import { describe, expect, it, test } from 'vitest';
import { appendToDraft, codaryBrandFor, codaryLangMatches } from '../../admin/lib/codary-panel';
import { favouriteUserKey } from '../../src/admin/codary-favourites';

const BRANDS = [{ id: 42, name: 'WINMAYA' }, { id: 46, name: 'BAYPH' }];

test('the chat brand picks its Codary brand; unknown or none → all brands', () => {
  expect(codaryBrandFor('WINMAYA', BRANDS)).toBe(42);
  expect(codaryBrandFor(' bayph ', BRANDS)).toBe(46);
  expect(codaryBrandFor('LUCKON', BRANDS)).toBeNull();
  expect(codaryBrandFor(null, BRANDS)).toBeNull();
});

test('English / Tagalog match Codary\'s loose language labels; All keeps everything', () => {
  expect(codaryLangMatches('en', 'English')).toBe(true);
  expect(codaryLangMatches('en', 'Tagalog')).toBe(false);
  expect(codaryLangMatches('tl', 'TAGALOG')).toBe(true);
  expect(codaryLangMatches('tl', 'EXTRA MILES')).toBe(false);
  expect(codaryLangMatches('all', 'EXTRA MILES')).toBe(true);
});

test('Insert into reply fills an empty box, or adds a new line under the draft', () => {
  expect(appendToDraft('', 'Hi po!')).toBe('Hi po!');
  expect(appendToDraft('   ', 'Hi po!')).toBe('Hi po!');
  expect(appendToDraft('Hello  \n', 'Hi po!')).toBe('Hello\nHi po!');
});

test('favourites belong to the console login', () => {
  expect(favouriteUserKey({ userId: 7, user: 'ana' })).toBe('u7');
  expect(favouriteUserKey({ user: 'admin' })).toBe('n:admin');
  expect(favouriteUserKey({})).toBeNull();
});

describe('Codary language filter follows the selected market (owner 2026-11-03)', () => {
  it('maps each market to its own language', async () => {
    const { marketLocalLang } = await import('../../admin/lib/codary-panel');
    expect(marketLocalLang('BDT', 'BDT').name).toBe('Bangla');
    expect(marketLocalLang('PK', 'PKR').name).toBe('Urdu');
    expect(marketLocalLang('MY', 'MXN').name).toBe('Spanish');
    expect(marketLocalLang('PH', 'PHP').name).toBe('Tagalog');
  });
  it('the market-language button matches Codary’s loose labels, never Tagalog outside PH', async () => {
    const { codaryLangMatches, marketLocalLang } = await import('../../admin/lib/codary-panel');
    const bd = marketLocalLang('BDT', 'BDT'), pk = marketLocalLang('PK', 'PKR'), mx = marketLocalLang('MY', 'MXN');
    expect(codaryLangMatches('tl', 'Bengali', bd)).toBe(true);
    expect(codaryLangMatches('tl', 'Tagalog', bd)).toBe(false);
    expect(codaryLangMatches('tl', 'URDU Roman-2', pk)).toBe(true);
    expect(codaryLangMatches('tl', 'Arabic urdu 4', pk)).toBe(true);
    expect(codaryLangMatches('tl', 'spansih', mx)).toBe(true);
    expect(codaryLangMatches('tl', 'TAGALOG', mx)).toBe(false);
    expect(codaryLangMatches('en', 'Download App-English', pk)).toBe(true);
    // PH unchanged
    expect(codaryLangMatches('tl', 'Tagalog')).toBe(true);
    expect(codaryLangMatches('en', 'English')).toBe(true);
  });
});
