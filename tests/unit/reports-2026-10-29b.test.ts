// A vague complaint calling us scammers gets an apology, reassurance and a
// "what happened?" — not the bare probe (WINMAYA #87885, owner 2026-10-29).
import { expect, test } from 'vitest';
import { accusesScam, scamConcernReply } from '../../src/pipeline/stages/gate.js';
import { opensWithEmpathy } from '../../src/pipeline/stages/empathy.js';
import { looksLikeUnrelatedAd, unrelatedAdReply } from '../../src/pipeline/stages/conversation.js';

test('scam accusations are recognised; "fake bonus" and plain vents are not', () => {
  for (const t of ['King inang flatform to scammer report na to para mahuli na kayo mga gahaman', 'Scamer', 'Putang ina mo..scammer', 'Pitang ina Nyo manloloko', 'Bayph scamer site', 'magnanakaw  scammer', 'this is a scam'])
    expect(accusesScam(t), t).toBe(true);
  for (const t of ['your bonus is fake', 'walang kwenta', 'worst service', 'hindi totoo yan'])
    expect(accusesScam(t), t).toBe(false);
});

test('the reply apologises first, reassures, and asks what happened — in Tagalog and English', () => {
  for (const lang of ['tl', 'en']) {
    const r = scamConcernReply(lang);
    expect(opensWithEmpathy(r)).toBe(true); // no extra empathy opener gets stacked on top
    expect(r).toMatch(/licensed|lisensyado/);
    expect(r.trim().endsWith('?')).toBe(true);
    expect(r).not.toMatch(/paghihirap|difficulties you are/);
  }
});

// BAYPH #87856 (owner 2026-10-29).
test('an advert with glued product names ("IPTVone", "AtlasVPN", "BRABO-TV_IPTV", repacks, registry) is an unrelated ad', () => {
  const ad = 'Wise Care 365 v8.0\nOver 200 Million Downloads Worldwide\nEasily clean up your Windows PC and fix registry issues—for free.\nLots of repacks-release in our channel\nIPTVone+VPNboost_Unlimited\nBRABO-TV_IPTV\nAtlasVPN+IPTVPlayer';
  expect(looksLikeUnrelatedAd(ad)).toBe(true);
  // one product written several ways still counts once
  expect(looksLikeUnrelatedAd('IPTVone IPTVPlayer BRABO-TV_IPTV '.repeat(8))).toBe(false);
  // a member's own concern is never an ad
  expect(looksLikeUnrelatedAd(ad + '\nmy deposit is not credited')).toBe(false);
});
test('the unrelated template names the source site when there is one', () => {
  expect(unrelatedAdReply('en', 'BayPH', 'www.x-iptv.net')).toBe('The content you shared is from x-iptv.net, which is not related to BAYPH. You are now connected with the Customer Support service of BAYPH. May I kindly ask if you are already familiar with the BAYPH platform?');
  expect(unrelatedAdReply('tl', 'BayPH', 'x-iptv.net')).toMatch(/^Ang inyong ipinadala ay mula sa x-iptv\.net, na hindi po konektado sa BAYPH\. Kayo po ay nakakonekta/);
  expect(unrelatedAdReply('en', 'BayPH', null)).toBe(unrelatedAdReply('en', 'BayPH'));
});

// ROLLPH #82358 again (owner 2026-10-29): 1 in 3 reads of the member's own
// login screenshot said "Username/phone number field: 09…" and the username
// was missed.
test('a combined "Username/phone number field:" label on a login screen is still the username', async () => {
  const { loginScreenUsername } = await import('../../src/pipeline/stages/conversation.js');
  expect(loginScreenUsername('This is a casino login screen for ROLLPH / rollphm5.com, showing a phone-number login. Username/phone number field: 09753719586; a password is shown ([hidden]).')).toBe('09753719586');
  expect(loginScreenUsername('Casino login screen. Phone number/username field: rollqa77; a password is shown.')).toBe('rollqa77');
  expect(loginScreenUsername('This is a casino login screen for ROLLPH. Username field: 09753719586; a password is shown.')).toBe('09753719586');
  expect(loginScreenUsername('This is a casino login screen for RollPH/ROLLPH.NET, not a payment receipt or game error. It shows the username/account field value as 09753719586 and a password is shown.')).toBe('09753719586');
  expect(loginScreenUsername('This is a casino login screen. The username field is empty.')).toBeNull();
  // an OTP screen keeps its own flow
  expect(loginScreenUsername('Login screen with Get Code button. Username/phone number field: 09753719586')).toBeNull();
});

// WINMAYA #82288 (owner 2026-10-29): "Pakipasok po ng deposit ko 100" was
// filed "other" by the prod model and handed to a human.
test('asking us to put in / credit the member\'s own deposit is a deposit not credited', async () => {
  const { depositNotInMeansNotCredited } = await import('../../src/pipeline/stages/intent.js');
  for (const t of ['Pakipasok po ng deposit ko 100', 'Ang deposit ko ipasok nyo', 'Ipasok nyo kc cash in ko', 'please credit my deposit 200', 'paki credit po deposit ko'])
    expect(depositNotInMeansNotCredited(t), t).toBe(true);
  for (const t of ['paano mag deposit', 'pakipasok po ng withdraw ko', 'how to credit my deposit?'])
    expect(depositNotInMeansNotCredited(t), t).toBe(false);
});

// Owner reports 2026-10-29 (c): #82222, #87846, #87848, #87895, #87927, #87942, #88013.
test('#87895 / #87942 the withdrawal amount the member already wrote is read, dates and times left out', async () => {
  const { statedWdAmount, aboutHeldWithdrawal, mwdAskHistoryReply } = await import('../../src/pipeline/stages/withdrawal-check.js');
  expect(statedWdAmount(['What is the minimum withdrawal amount?', 'Hellow', 'Yung widraw ko na 1700 dipa po dumadating', 'Jomarie1993'])).toBe(1700);
  expect(statedWdAmount(['gud eve. may concern ako regarding sa pag withraw ko ng balance ko 2000 last oct 24, 2026', 'Ferzival'])).toBe(2000);
  expect(statedWdAmount(['withdraw ko 24-10-2026 7:39 pm 1,500 pesos'])).toBe(1500);
  expect(statedWdAmount(['What is the minimum withdrawal amount?', 'ferzival'])).toBeNull();
  expect(statedWdAmount(['withdraw ko 2 days na'])).toBeNull(); // under ₱100 → not an amount
  expect(statedWdAmount(['deposit ko 500'])).toBeNull(); // not a withdrawal
  // during the 5-minute hold: about the withdrawal → holding reply; a new question → not
  for (const t of ['yan po Ang screenshot oct 24', 'Ayan 1700', 'wala pa rin po', 'update po?', '']) expect(aboutHeldWithdrawal(t), t).toBe(true);
  expect(aboutHeldWithdrawal('may NBA po ba tayo dito?')).toBe(false);
  // the history ask names the e-wallet profile (full name + account number) and the inbox / transaction history, never limits
  for (const l of ['en', 'tl']) {
    const r = mwdAskHistoryReply(l, 2000);
    expect(r).toMatch(/account number/);
    expect(r).toMatch(/inbox/);
    expect(r).toMatch(/transaction history/);
    expect(r).not.toMatch(/limit/i);
  }
});

test('#82222 naming the other money kind while our ask is open is a switch', async () => {
  const { switchesMoneyKind } = await import('../../src/pipeline/stages/conversation.js');
  expect(switchesMoneyKind('I made a deposit but it has not been credited to my account.', 'withdrawal_delayed')).toBe('deposit');
  expect(switchesMoneyKind('yung withdraw ko po pala', 'deposit_not_credited')).toBe('withdraw');
  expect(switchesMoneyKind('nag deposit ako tapos nag withdraw', 'withdrawal_delayed')).toBeNull();
  expect(switchesMoneyKind('wala parin po', 'withdrawal_delayed')).toBeNull();
});

test('#87846 "Open my account" is asked about first; the answer picks register or existing', async () => {
  const { ambiguousOpenAccount, openAccountAnswer } = await import('../../src/pipeline/stages/conversation.js');
  for (const t of ['Open my account', 'open account', 'pa open po ng account ko', 'buksan account ko']) expect(ambiguousOpenAccount(t), t).toBe(true);
  for (const t of ['how to open an account?', "I can't open my account", 'open my account balance history']) expect(ambiguousOpenAccount(t), t).toBe(false);
  expect(openAccountAnswer('1')).toBe('new');
  expect(openAccountAnswer('register po')).toBe('new');
  expect(openAccountAnswer('2')).toBe('existing');
  expect(openAccountAnswer('hindi ako maka login')).toBe('existing');
  expect(openAccountAnswer('ok')).toBeNull();
});

test('#87927 the code gave nothing; #87848 a promotion screen; #88013 the other site in a banner caption', async () => {
  const { codeRewardNotReceived, isPromoScreen, namesUnrelatedSite } = await import('../../src/pipeline/stages/conversation.js');
  for (const t of ['nilagay ko code ng kaibigan ko wala akong nakuha na free 64', 'kinuha ko code ng iba tas nag depo ako hindi ko nakuha ang P64', 'I used the free code but did not get anything'])
    expect(codeRewardNotReceived(t), t).toBe(true);
  expect(codeRewardNotReceived('hindi ko natanggap ang otp code')).toBe(false);
  expect(codeRewardNotReceived('what is the secret code?')).toBe(false);
  expect(isPromoScreen('This is a game/reward screen from PH Mini Games … “You won ₱7”, “Your pumpkin had 4 treats”')).toBe(true);
  expect(isPromoScreen('This is a GCash app profile screen showing the name and phone number.')).toBe(false);
  expect(namesUnrelatedSite('[EVENT] RED ENVELOPE RAIN … ➡️⭐: @PH_GXGX_BOT ➡️🎖:  GXGX.VIP', 'LuckPH')).toMatch(/^gxgx\.vip$/i);
});

test('#87927 a promotion code that did not come is not an OTP', async () => {
  const { otpNotArriving } = await import('../../src/pipeline/stages/conversation.js');
  expect(otpNotArriving("I didn't get the share free code")).toBe(false);
  expect(otpNotArriving('di ko nakuha ang code ng kaibigan ko')).toBe(false);
  expect(otpNotArriving("I didn't receive the code")).toBe(true);
  expect(otpNotArriving('hindi dumating ang otp code')).toBe(true);
});

test('#88150 daring the site to eat the new deposit is a loss complaint; a missing deposit is not', async () => {
  const { isLossComplaint } = await import('../../src/pipeline/stages/gate.js');
  expect(isLossComplaint('nag cash in ulit ako kainin nyo ulit')).toBe(true);
  expect(isLossComplaint('nag deposit ako ng 100 tpos kakainin nyo lang 100 ko')).toBe(true);
  expect(isLossComplaint('nag cash in ako hindi pumasok')).toBe(false);
});

test('2026-10-30: "LuckyPH" names LuckPH; "new member" is registering; the completed-WD reply', async () => {
  const { namesOtherBrand } = await import('../../src/pipeline/stages/other-brand.js');
  expect(namesOtherBrand('Sa Inyo din ba so LuckyPH', 'SpinHQ', ['LuckPH', 'SpinHQ'])).toBe('LuckPH');
  expect(namesOtherBrand('nag deposit ako sa lucky ph', 'SpinHQ', ['LuckPH'])).toBe('LuckPH');
  expect(namesOtherBrand('lucky po ako ngayon', 'SpinHQ', ['LuckPH'])).toBeNull();
  const { otpPurposeAnswer } = await import('../../src/pipeline/stages/conversation.js');
  expect(otpPurposeAnswer('No code received. New member')).toBe('register');
  const { wdCompletedReply } = await import('../../src/pipeline/stages/withdrawal-check.js');
  const r = wdCompletedReply('tl', 1700, '2026-10-29T11:39:00Z');
  expect(r).toMatch(/₱1,700/);
  expect(r).toMatch(/Oct 29, 2026, 7:39 PM/);
  expect(r).not.toMatch(/ticket/i);
});

test('#89443 "with drawal" written apart and "nd" (not) still read as a withdrawal not received', async () => {
  const { reportsWdNotReceived } = await import('../../src/pipeline/stages/conversation.js');
  expect(reportsWdNotReceived('Yung 200 na with drawal nd pumasok sa account ko yawa mo')).toBe(true);
  expect(reportsWdNotReceived('Nag withdraw po Ako ng 150 pero hnd pumasok sa gcash')).toBe(true);
  expect(reportsWdNotReceived('paano mag with draw')).toBe(false);
});

// ReqAI TKT-0443 / #88223 (LUCKON, 2026-10-30).
test('TKT-0443 the site\'s "too many deposit requests … Username: X" message: the username is read to save; the error is recognised', async () => {
  const { labelledUsername, tooManyPendingDeposits } = await import('../../src/pipeline/stages/conversation.js');
  const msg = '"Hi. I have too many deposit requests. Please assist me."\n\nUsername: trabaho2';
  expect(labelledUsername(msg)).toBe('trabaho2');
  expect(tooManyPendingDeposits(msg)).toBe(true);
  expect(labelledUsername('My username is osesang')).toBe('osesang');
  expect(labelledUsername('my deposit was not credited username juan88')).toBe('juan88');
  for (const t of ["aren't you going to get my username first?", 'qwerty21 ayan ang aking user name thankyou', 'my username ferrari'])
    expect(labelledUsername(t), t).toBeNull();
});

// ReqAI TKT-0454 / #87942: the date the member wrote picks the withdrawal.
test('TKT-0454 the withdrawal date the member wrote is read (Manila day)', async () => {
  const { statedWdDate } = await import('../../src/pipeline/stages/withdrawal-check.js');
  const now = new Date('2026-10-29T12:00:00Z');
  expect(statedWdDate(['gud eve. may concern ako regarding sa pag withraw ko ng balance ko 2000 last oct 24, 2026', 'Ferzival'], now)).toBe('2026-10-24');
  expect(statedWdDate(['withdraw ko nung October 24 di pa pumasok'], now)).toBe('2026-10-24');
  expect(statedWdDate(['wd ko 24-10-2026 05:34 di pumasok'], now)).toBe('2026-10-24');
  expect(statedWdDate(['withdrawal ko sa 24 oktubre'], now)).toBe('2026-10-24');
  expect(statedWdDate(['withdraw ko dec 30'], now)).toBe('2025-12-30'); // still ahead this year → last year
  expect(statedWdDate(['withdraw ko 2000 di pumasok'], now)).toBeNull();
  expect(statedWdDate(['deposit ko oct 24'], now)).toBeNull(); // not a withdrawal message
});

test('TKT-0454 replay: a misspelled withdrawal with GCash named is a withdrawal, not an unclear e-wallet problem', async () => {
  const { isUnclearWalletIssue, reportsWdNotReceived } = await import('../../src/pipeline/stages/conversation.js');
  for (const t of ['withraw ko 500 last oct 30, 2026 nd pumasok sa gcash ko', 'widraw ko di pumasok sa gcash', 'with drawal ko hindi pumasok sa maya']) {
    expect(isUnclearWalletIssue(t), t).toBe(false);
    expect(reportsWdNotReceived(t), t).toBe(true);
  }
  expect(isUnclearWalletIssue('Bakit hindi makapasok sa ibang gcash number')).toBe(true); // the #57812 case keeps the screenshot ask
});
