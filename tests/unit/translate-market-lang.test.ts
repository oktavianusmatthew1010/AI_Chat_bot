import { describe, it, expect } from 'vitest';
import { localLangFor } from '../../src/admin/translate.js';
// The console module is .tsx (Next.js); the server tsconfig has no JSX, so it is
// loaded at run time (vitest handles .tsx) instead of a static import.
type LocalLang = { code: 'tl' | 'bn' | 'ur' | 'es'; name: string };
const ui = (await import('../../admin/components/' + 'translate.js')) as {
  isLocalLang: (t: string, l?: LocalLang) => boolean; targetFor: (t: string, l?: LocalLang) => 'en' | 'tl';
  targetName: (t: 'en' | 'tl', n?: string) => string; chatTarget: (m: Array<{ role?: string; text?: string | null }>, l?: LocalLang) => 'en' | 'tl';
};
const { isLocalLang, targetFor, targetName, chatTarget } = ui;
const TAGALOG: LocalLang = { code: 'tl', name: 'Tagalog' };

describe('console translation follows the chat market (staging, owner 2026-11-03)', () => {
  it.each([
    ['PH', 'PHP', 'tl', 'Tagalog'],
    ['BDT', 'BDT', 'bn', 'Bangla'],
    ['PK', 'PKR', 'ur', 'Urdu'],
    ['MY', 'MXN', 'es', 'Spanish'], // staging's Mexico market has code MY — the name decides
    ['ZZ', 'Somewhere', 'id', 'Indonesian'], // unknown → Indonesian (owner 2026-11-17)
  ])('%s / %s → %s', (code, name, want, label) => {
    expect(localLangFor(code, name)).toEqual({ code: want, name: label });
  });
});

describe('console language detection per market', () => {
  it('PH keeps Tagalog detection', () => {
    expect(isLocalLang('Bakit po hindi pa pumasok', TAGALOG)).toBe(true);
    expect(targetName('tl', TAGALOG.name)).toBe('Tagalog');
    expect(targetName('tl')).toBe('Indonesian'); // default (owner 2026-11-17)
  });
  it.each([
    ['bn', 'Bangla', 'আমার টাকা এখনো আসেনি', 'Amar taka ekhono ashe nai'],
    ['ur', 'Urdu', 'میرا پیسہ نہیں آیا', 'mera paise abhi tak nahi aaya'],
    ['es', 'Spanish', '¿Dónde está mi retiro?', 'quiero hacer un deposito'],
  ] as const)('%s', (code, name, script, roman) => {
    const local: LocalLang = { code, name };
    expect(isLocalLang(script, local)).toBe(true);
    expect(isLocalLang(roman, local)).toBe(true);
    expect(isLocalLang('My withdrawal is still pending', local)).toBe(false);
    expect(targetFor(script, local)).toBe('en');
    expect(targetFor('My withdrawal is still pending', local)).toBe('tl');
    expect(targetName('tl', name)).toBe(name);
    // the #4069 transcript: a Spanish and an English line → English, not Tagalog
    expect(chatTarget([{ role: 'customer', text: script }, { role: 'customer', text: 'My withdrawal is still pending' }], local)).toBe('en');
  });
});
