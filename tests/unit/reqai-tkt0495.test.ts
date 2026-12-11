// ReqAI TKT-0495 / #90712 (WINMAYA): a Mobile Legends invite link, then "yung 268" after our promo list.
import { expect, test } from 'vitest';
import { namesUnrelatedSite, picksUnlistedAmount, unrelatedAdReply } from '../../src/pipeline/stages/conversation.js';

const ML = 'https://r8qs.adj.st/appinvites/UIBespeakShare?adjust_t=q0le9d_ynoul8&adjust_deeplink=mobilelegends%3a%2f%2fappinvites%2fUIBespeakShare';

test('a link of any ending is another site; an app link names its app', () => {
  expect(namesUnrelatedSite(ML, 'WINMAYA')).toBe('mobilelegends');
  expect(namesUnrelatedSite('https://bngo.plus/c/guWhWFVe2s', 'YESPH')).toBe('bngo.plus');
  expect(unrelatedAdReply('tl', 'WINMAYA', namesUnrelatedSite(ML, 'WINMAYA'))).toMatch(/^Ang inyong ipinadala ay mula sa mobilelegends, na hindi po konektado sa WINMAYA/);
});

test('our own links and common services are still left alone', () => {
  expect(namesUnrelatedSite('https://winmaya.st/promo', 'WINMAYA')).toBeNull();
  expect(namesUnrelatedSite('https://www.winmaya.com', 'WINMAYA')).toBeNull();
  expect(namesUnrelatedSite('https://m.gcash.com/x', 'WINMAYA')).toBeNull();
  expect(namesUnrelatedSite('nag deposit ako 500.00', 'WINMAYA')).toBeNull();
});

const LIST = 'Hot Promos Para Sa’yo:\n1. Daily Free – Libreng credit hanggang PHP 888 araw-araw!\n2. Cashback – Unlimited bonus sa bawat laro mo.\n3. Refer & Earn\n4. Free Balls – hanggang PHP 188\n5. Free Spin – i-claim ang iyong free bonus.';

test('"yung 268" after our promo list is an amount none of the listed promos shows', () => {
  expect(picksUnlistedAmount('yung 268', LIST)).toBe(true);
  expect(picksUnlistedAmount('yung 1,000 na bonus', LIST)).toBe(true);
});

test('a pick from our list, or the same words without our list, is not', () => {
  expect(picksUnlistedAmount('yung 2', LIST)).toBe(false);
  expect(picksUnlistedAmount('888 po', LIST)).toBe(false);
  expect(picksUnlistedAmount('yung 268', 'Para po ma-check, pakibigay ang username.')).toBe(false);
});
