import { describe, it, expect } from 'vitest';
import { underageVerdictStands } from '../../src/pipeline/stages/risk-gate.js';

const ASKED = 'Customer: may deniposet ako na 50\nAssistant: Para po masuri ang katayuan ng inyong transaksyon, maaari ko po bang hingin ang inyong username at ang screenshot ng resibo?';

// #57452 (owner 2026-10-23): "sharene 30" answered the username ask and was judged underage.
describe('underageVerdictStands', () => {
  it('a username answer with a 21+ number is not underage', () => expect(underageVerdictStands('sharene 30', ASKED)).toBe(false));
  it('a username answer with a low number right after the username ask is not underage', () => expect(underageVerdictStands('juan 15', ASKED)).toBe(false));
  it('any number of 21+ with no minor wording is not underage', () => expect(underageVerdictStands('maria 45 po', '')).toBe(false));
  it('a stated adult age is not underage', () => expect(underageVerdictStands("I'm 21 years old", '')).toBe(false));
  it.each([
    ["I'm 17", ASKED],
    ['17 years old pa lang ako', ASKED],
    ['juan 15, student pa ako', ASKED],
    ['I am still in high school grade 10', ''],
    ['im 16 can i play', ''],
  ])('kept: %s', (t, ctx) => expect(underageVerdictStands(t, ctx)).toBe(true));
});

// #65884: "Dinoy 13 username" after a handoff line — a username, not an age.
describe('underageVerdictStands — a labelled username', () => {
  it('a number inside a labelled username is not an age', () => {
    expect(underageVerdictStands('Dinoy 13 username', "Assistant: Thanks for the message! I'll connect you with a teammate.")).toBe(false);
    expect(underageVerdictStands('username ko juan 17', '')).toBe(false);
  });
  it('a stated age still stands', () => {
    expect(underageVerdictStands("I'm 17, username juan", '')).toBe(true);
  });
});

// ReqAI TKT-0495 / #90712 (owner-approved 2026-10-30): our own promo list's
// numbering is not the member's age.
const PROMO_LIST = 'Customer: pahingi naman ng reward para may panglaro ako hehe\nAssistant: Hot Promos Para Sa\u2019yo:\n1. Daily Free \u2013 Libreng credit hanggang PHP 888 araw-araw!\n2. Cashback \u2013 Unlimited bonus sa bawat laro mo.\n4. Free Balls \u2013 hanggang PHP 188\n5. Free Spin \u2013 i-claim ang iyong free bonus.';
describe('underageVerdictStands — only the member\'s words are age signals', () => {
  it('"yung 268" after our numbered promo list is not underage', () => expect(underageVerdictStands('the 268', PROMO_LIST)).toBe(false));
  it('an age the member stated earlier still keeps the verdict', () =>
    expect(underageVerdictStands('the 268', `Customer: 17 pa lang ako\n${PROMO_LIST}`)).toBe(true));
  it('minor wording from the member earlier still keeps it', () =>
    expect(underageVerdictStands('the 268', `Customer: estudyante pa po ako\n${PROMO_LIST}`)).toBe(true));
});

// TKT-0495 prod re-test: the date on a forwarded giveaway image is not an age.
describe('underageVerdictStands — numbers on a forwarded picture', () => {
  const IMG = 'Customer: https://r8qs.adj.st/x\n\n[Image the customer sent: A game giveaway: "New Skins Giveaway", "Friendship Returns on 11/11! Don\u2019t Miss Out!", a QR code.]';
  it('a date on the image is not an age', () => expect(underageVerdictStands('the 268', `${IMG}\n${PROMO_LIST}`)).toBe(false));
  it('minor wording on an image still counts', () =>
    expect(underageVerdictStands('the 268', 'Customer: \n\n[Image the customer sent: A school ID card, Grade 10 student.]')).toBe(true));
});
