import { describe, it, expect } from 'vitest';
import { codeDepositConcern, codeFollowUpAfterAnswer, depositToUnlockScreen, isShareCodeScreen, shareTarget, statedDepositBelowMin, codeEligibilityReply, shareCodeReply } from '../../src/pipeline/stages/secret-code.js';
import { bareTopicOpener, topicProbe, bareSlowArrival, asksHowToSendScreenshot, sendScreenshotHowTo, noMoneyToDeposit, asksAmountBackNoKind, forgotPassword, asksWhereWithdrawalWent } from '../../src/pipeline/stages/clarify-first.js';
import { isLossComplaint } from '../../src/pipeline/stages/gate.js';
import { REFERRAL_LINK_REPLY } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0683/0685/0686/0687/0688/0692 — deposited but can\'t redeem the Secret Code', () => {
  it('a code AND a deposit (or a sub-₱100 amount) in one message', () => {
    for (const t of ['bakit hindi ko ma redeem kahit nag deposit na ako?', 'i deposited 50.00 so i can claim the reward for the code that shared to me but suddenly i cannot claim it',
      'Pwide naba ang 50 lang para ma claim sa redeem code?', 'about po sa bonus sicret code bakit di ako maka redeem nakapg deposit na po ko'])
      expect(codeDepositConcern(t), t).toBe(true);
    // A bare "referral code" now asks Refer & Earn or Secret Code first (TKT-0692 reopened).
    expect(codeDepositConcern('Oo nga Bago acc Kasi tapos 50 Ang na cash in ko tapos may referral code ako galing sa kaibigan ko')).toBe(false);
    for (const t of ['Get P 58.00 when you redeem this secret code! Steps: 1. Go to https://www.winmayam8.com/redeem-secret-code?r=2 deposit', 'nag deposit ako di pumasok', 'otp code di dumating after deposit', 'how to withdraw'])
      expect(codeDepositConcern(t), t).toBe(false);
  });
  it('the English 0687 text is a deposit concern (it outranks the which-code ask in the pipeline)', () => {
    const t = 'i deposited 50.00 so i can claim the reward for the code that shared to me but suddenly i cannot claim it';
    expect(codeDepositConcern(t)).toBe(true);
  });
  it('"napag deposit na po ako" right after our Secret Code answer', () => {
    const bot = 'Makakakuha po kayo ng secret code para sa promotion na ito mula sa isang kaibigan';
    for (const t of ['napag deposit na po ako', 'nag deposit naman ako', 'bakit nga hindi pwede?', 'I already deposited']) expect(codeFollowUpAfterAnswer(t, bot), t).toBe(true);
    for (const t of ['How can I deposit using GCash?', 'kylan papasok yung deposit ko po', 'Deposit', 'Cash in walang cash out la na bye']) expect(codeFollowUpAfterAnswer(t, bot), t).toBe(false);
    expect(codeFollowUpAfterAnswer('nag deposit naman ako', 'Hello po! Ano po ang maitutulong ko?')).toBe(false);
  });
  it('the redeem screen says "Deposit to unlock prize!"', () => {
    expect(depositToUnlockScreen('“Redeem Free Code” promotion screen with the code 90LUBB2Y and the message “Deposit to unlock prize!”', 'Yan po di ko ma apply')).toBe(true);
  });
  it('the requester\'s eligibility wording; < ₱100 says what is missing; else the username ask', () => {
    const r = codeEligibilityReply('en', {});
    expect(r).toMatch(/^We would like to inform you that to become eligible for the Secret Code promotion, you must belong to an eligible player group and complete a minimum first deposit of ₱100/);
    expect(r).toMatch(/send your username/);
    expect(codeEligibilityReply('en', { below: statedDepositBelowMin('i deposited 50.00 but i cant redeem the code') })).toMatch(/₱50 you mentioned is below the ₱100 minimum/);
    expect(codeEligibilityReply('tl', { username: 'nasher123' })).toMatch(/teammate na magche-check ng deposit at eligibility ng nasher123/);
  });
});

describe('TKT-0697 — the sharer\'s screen gets the sharer\'s steps', () => {
  const v = 'casino promotion/share-code screen. It shows “Share Free Code,” prize amount 108.00, “Redeemed 0/3,” time left “4D 01:54:34,” and the code “KSXTHIJJ”';
  it('reads the Share Free Code screen and its friend count', () => {
    expect(isShareCodeScreen(v)).toBe(true);
    expect(shareTarget(v)).toBe(3);
    expect(isShareCodeScreen('Promotion screen with Free Balls, Share Free Code, Free Spin, Daily Free, Redeem Free Code')).toBe(false);
  });
  it('Prize → Share Secret Code, N friends, once per account', () => {
    const r = shareCodeReply('en', 3);
    expect(r).toMatch(/1\. Click "Prize"\n2\. Go to "Share Secret Code"/);
    expect(r).toMatch(/Once 3 friends successfully redeem your code/);
    expect(r).toMatch(/only once per account/);
  });
});

describe('TKT-0682/0690/0694/0695/0702 — ask before answering', () => {
  it('a bare game name opener', () => {
    expect(bareTopicOpener('Animal race', 'BIGPH')).toBe('Animal Race');
    expect(topicProbe('en', 'Animal Race')).toMatch(/regarding Animal Race\?/);
    for (const t of ['Tagal po pumasok', 'arcade games', 'any fishing game', 'Elow poh', 'Walang bunos', 'fuck ur game', 'Juan Cruz', 'Mag diposit kami']) expect(bareTopicOpener(t, 'BIGPH'), t).toBeNull();
  });
  it('"Tagal po pumasok" asks what hasn\'t arrived', () => {
    expect(bareSlowArrival('Tagal po pumasok')).toBe(true);
    expect(bareSlowArrival('tagal pumasok ng deposit ko')).toBe(false);
  });
  it('"pano ko send s inyo" gets how to attach a picture', () => {
    for (const t of ['Mam na pic.ko napo pano ko send s inyo', 'where do I send the screenshot', 'Paano magsend ng screenshot?']) expect(asksHowToSendScreenshot(t), t).toBe(true);
    for (const t of ['How many times I will be able to send you the transaction receipt and my UN?', 'Pag kuhA ng free spin 0 dapat kahit pano']) expect(asksHowToSendScreenshot(t), t).toBe(false);
    expect(sendScreenshotHowTo('tl', 'telegram', true)).toMatch(/📎[\s\S]*concern/);
  });
  it('no money to deposit / money back with no kind', () => {
    expect(noMoneyToDeposit('Akalako wala pa ako pang deposit try Nyo ako para mag laro ko .support game')).toBe(true);
    expect(asksAmountBackNoKind('pwede pa ba maibalik yung 100?')).toBe('100');
    for (const t of ['Ibalek nyo ung 100 na ipanasok ko salaro', 'Boss Yung winifraw ko po na 1240 paki balik', 'Mabalik paba yong 50 ko na Hinde pomasok']) expect(asksAmountBackNoKind(t), t).toBeNull();
  });
});

describe('TKT-0684 — "700 n deposit ko wla talo prin" is a loss complaint', () => {
  it('deposited and still losing', () => {
    expect(isLossComplaint('700 n deposit ko wla talo prin tang ina ninyu')).toBe(true);
    expect(isLossComplaint('tingnan ninyu SA deposit ko kahpin talo nqayun n nmn talo pota ina')).toBe(true);
    expect(isLossComplaint('nag deposit ako 300 di pumasok')).toBe(false);
    expect(isLossComplaint('bali 900 yung widraw ko tas nag cash in ulit ako talo')).toBe(false);
  });
});

describe('TKT-0689 / TKT-0691 — the username first', () => {
  it('forgot password (no error on screen)', () => {
    for (const t of ['I forgot my password, how can I reset it?', 'nakalimutan ko password ko', 'reset password po']) expect(forgotPassword(t), t).toBe(true);
    expect(forgotPassword('wrong password daw lumalabas')).toBe(false);
  });
  it('where a withdrawal went, typos included', () => {
    expect(asksWhereWithdrawalWent('PWD ko ba malaman Kung saan napasok ang wdrawal ko na naka bind na # sa account ko')).toBe(true);
    expect(asksWhereWithdrawalWent('Pwede Makita kung anong number napag withdraw ko')).toBe(true);
    expect(asksWhereWithdrawalWent('anong nangyare bakit hindi pumasok sa account ko yung withdrawal ko')).toBe(false);
  });
});

describe('TKT-0698 — the requester\'s referral template', () => {
  it('steps + terms and conditions', () => {
    expect(REFERRAL_LINK_REPLY.en).toBe("To join the Referral Promotion, just follow these simple steps:\n\n1. Copy your referral link from the 'Refer' menu.\n2. Invite friends to register using your referral link.\n3. Claim your referral bonus from the 'Refer' page once qualified.\n\n✅ Terms and Conditions:\n1. Your friends must register using your referral link.\n2. Your friends must make at least one (1) deposit.\n3. Your bonus will be based on your friends' valid turnover.");
  });
});
