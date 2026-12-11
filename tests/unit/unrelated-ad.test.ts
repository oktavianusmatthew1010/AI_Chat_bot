import { describe, it, expect, test } from 'vitest';
import { looksLikeUnrelatedAd, unrelatedAdReply, namesUnrelatedSite, askedFamiliarWithBrand, familiarYesReply, isFreeCodeReceiverScreen, FREE_CODE_RECEIVER_REPLY } from '../../src/pipeline/stages/conversation.js';

const IPTV = `👌IPTV Player is an advanced IPTV player (with M3U support) for Windows, offering a top-tier experience for watching IPTV streams. Whether you are looking for a player for your Windows PC or an Android smartphone, IPEXO ensures smooth playback and intuitive navigation. Watch live TV channels, movies, and series using M3U playlists or XC/XUI APIs..

VIP❤️❤️❤️
1. Unlimited usage.
2. Support casting to TV.
3. No ads.
— feature-rich solution;
Windows XP/7/8/8.1/10, MacOS, iOS, Linux
✍️Discount$!2026!$ ✍️`;

// Owner 2026-10-27 (#78415): a pasted ad for an unrelated product.
describe('looksLikeUnrelatedAd', () => {
  it('the IPTV ad', () => expect(looksLikeUnrelatedAd(IPTV)).toBe(true));
  it.each([
    'What are the VIP benefits? Do VIP members get faster withdrawals and exclusive bonuses and a birthday bonus every year? I am VIP 5 now and want to know what I get when I level up to VIP 6 please explain all the perks',
    'hindi pa pumasok yung deposit ko kanina pa, I used GCash and the QR code expired then I paid again using the new QR code, please check my account username juan23 the amount is 500 pesos',
    'Can I play on my laptop with Windows 10 or only on my phone? I want to play slots on a bigger screen and also ask if my bonus will still work there — my username is maria88',  // own concern
  ])('not an ad: %s', (t) => expect(looksLikeUnrelatedAd(t)).toBe(false));
  it('names the brand', () => expect(unrelatedAdReply('en', 'BayPH')).toBe('You are now connected with the Customer Support service of BAYPH. May I kindly ask if you are already familiar with the BAYPH platform?'));
});

// Owner report 2026-10-28 (#83900 BIGPH): a link to another site got "Which exact
// issue are you seeing on PH117.COM?". Cases are real prod messages.
describe('namesUnrelatedSite', () => {
  test.each([
    ['https://d2mf.fexaro628.com/?a=NN3R3HA PH117.COM', 'BigPH', 'd2mf.fexaro628.com'],
    ['hb888.jl9090.com - New member first deposit maximum bonus: ₱258', 'BigPH', 'hb888.jl9090.com'],
    ['https://www.casinoplus.com.ph/home/?vipInvitationCode=cg', 'YesPH', 'www.casinoplus.com.ph'],
    ['https://t.me/JILINo1FreeBonusBot', 'RollPH', 't.me/JILINo1FreeBonusBot'],
    ['https://www.yesphv1.com/r/7d769ae7?next=%2Fcashback', 'Luckon', 'www.yesphv1.com'],
    ['PH117.COM', 'BigPH', 'ph117.com'],
  ])('%s on %s → %s', (text, brand, site) => {
    expect(namesUnrelatedSite(text, brand)).toBe(site);
  });
  test.each([
    ['https://www.bigphv2.net/r/ffb8bfb2', 'BigPH'],
    ['https://www.prophm3.com/r/c24128a7?next=%2Fcashback', 'ProPH'],
    ['BayPH.com cashback', 'BayPH'],
    ['Okay username rickygerona95@gmail.com', 'Winmaya'],
    ['https://youtube.com/watch?v=4IY6FlPuuH8', 'LuckPH'],
    ['nag send ako sa gcash.com', 'BigPH'],
    ['https://m.me/bigph', 'BigPH'],
    ['how do I deposit?', 'BigPH'],
    ['https://d2mf.fexaro628.com/?a=NN3R3HA', null],
  ])('not another site: %s (%s)', (text, brand) => {
    expect(namesUnrelatedSite(text, brand)).toBeNull();
  });
  test('the familiar question is recognised and "yes" gets the brand', () => {
    expect(askedFamiliarWithBrand(unrelatedAdReply('en', 'BigPH'))).toBe(true);
    expect(askedFamiliarWithBrand(unrelatedAdReply('tl', 'BigPH'))).toBe(true);
    expect(familiarYesReply('en', 'BigPH')).toBe('Great! How can I help you with BIGPH today?');
  });
});

// Owner 2026-10-28 (#85086): the "Redeem Free Code" (receiver) page, read from real prod vision wording.
describe('isFreeCodeReceiverScreen', () => {
  test.each([
    'This is a casino/promo app screen, not a payment receipt or ID: BIGPH / bigphm1.com on a “Redeem Free Code” page. No transaction number, amount, date, recipient name, or error message is shown; it just has an “Enter Free Code” field and a “Redeem” button.',
    'It shows a RollPH promotion page titled “Redeem Free Code,” not a payment receipt or ID. The screen says “PSTT... GOT A SECRET CODE?” and “Deposit to unlock prize!”',
    'This is a casino/promo webpage screenshot from LuckPH (“luckphv1.com”) on a “Redeem Free Code” screen. It shows an entered code “HTTPSWWW” with an error message in red: “Paki-enter ang valid na code,”',
    'This is a casino/promo webpage screen, not a payment receipt or ID. It shows “Redeem Free Code” with a free-code input field labeled “Ilagay ang Libreng Code” and a “Redeem” button',
  ])('receiver page: %s', (v) => expect(isFreeCodeReceiverScreen(v)).toBe(true));
  test.each([
    'This is a casino app “Promotion” screen, not a payment receipt or ID document. It shows promotion items like Cashback, Refer & Earn, Free Balls, Share & Earn, Redeem Free Code',
    'This is a casino/promo app screen, not a payment receipt: “Share Free Code” with a prize amount of 126.00 and a countdown timer 12:57:16. It shows the code 4M93I964, “Redeemed 0/5,”',
    'Profile page screenshot showing the username wdpending01 and balance P 161.50/300.00.',
  ])('not the receiver page: %s', (v) => expect(isFreeCodeReceiverScreen(v)).toBe(false));
  test('the owner wording is verbatim', () => {
    expect(FREE_CODE_RECEIVER_REPLY.en).toBe("You can get the Free Code for this promotion from a friend who is eligible to receive this offer. However, if you currently don't have a friend with a secret code for this promotion, you won't be able to proceed with claiming the bonus.\n\nAs additional information, selected members who are eligible for this promotion will have a secret code that they can share with up to 3 friends to allow them to claim the bonus.");
  });
});

// Owner 2026-10-29 (#86322): a bare code mention → the Promotion page screenshot.
describe('bareCodeMention', () => {
  test.each([['Secret code', 'secret'], ['Yung secret code po', 'secret'], ['Redeem code', 'secret'], ['Redemption code po', 'secret'], ['Free code', 'free'], ['Redeem Free Code', 'secret']])(
    '%s → %s', async (t, k) => {
      const { bareCodeMention } = await import('../../src/pipeline/stages/conversation.js');
      expect(bareCodeMention(t)).toBe(k);
    });
  test.each(['Paano magiging eligible sa secret code', 'how to get a secret code?', 'otp code', 'code'])('not bare: %s', async (t) => {
    const { bareCodeMention } = await import('../../src/pipeline/stages/conversation.js');
    expect(bareCodeMention(t)).toBeNull();
  });
});
