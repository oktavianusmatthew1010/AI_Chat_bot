import { describe, expect, it } from 'vitest';
import { asksReferralLink, REFERRAL_LINK_REPLY, REFERRAL_LINK_REPLY_NO_IMAGE } from '../../src/pipeline/stages/conversation.js';
import { receiptShowsFailedNoDeduction, receiptShowsFailedPayment, saysMoneyDeducted, depFailedNoDeductionReply } from '../../src/pipeline/stages/deposit-check.js';
import { parsePaymentMessage } from '../../src/pipeline/stages/vision.js';
import { DEFAULT_CSAT_PROMPT } from '../../src/config/store.js';

describe('TKT-0586 / TKT-0587 — "How can I get my referral link?"', () => {
  it('the quick-menu question and its variants are a referral-link question', () => {
    for (const t of ['How can I get my referral link?', 'where do i find my referral link?', 'Paano makuha ang referral link ko?', 'Referral link pls',
      'Penge referral link', 'can you send me the referral link', 'saan makikita yung referal link', 'pano kopyahin link ko sa referral', 'referral link']) {
      expect(asksReferralLink(t), t).toBe(true);
    }
  });
  it('bonus / claim / broken-link / friend-registered questions keep their own handling', () => {
    for (const t of ['how to claim referral bonus', 'my referral link is not working', 'my friend registered using my referral link but no bonus',
      'What is the referral tier level?', 'paano mag refer', 'what is referral',
      'https://www.casinoplus.com.ph/share/login-invites?partnerId=1&linkCode=abc Tropa mo ang sagot', 'Paano mag share ng link?']) {
      expect(asksReferralLink(t), t).toBe(false);
    }
  });
  // Superseded by the requester's full template (TKT-0698): copying the link is step 1.
  it('the reply opens with copying the link from the Refer menu', () => {
    for (const r of [REFERRAL_LINK_REPLY, REFERRAL_LINK_REPLY_NO_IMAGE]) {
      expect(r.en).toMatch(/^To join the Referral Promotion[\s\S]*1\. Copy your referral link from the 'Refer' menu\./);
      expect(r.tl).toMatch(/1\. I-copy ang inyong referral link mula sa 'Refer' menu\./);
    }
    expect(REFERRAL_LINK_REPLY_NO_IMAGE.en).not.toMatch(/image/i);
  });
});

describe('TKT-0588 — a failed GCash payment with nothing deducted gets no ticket', () => {
  const failedShot = 'This is a payment-app screenshot from GCash showing a failed payment attempt. Screen title: "Payment"; status/error: "Transaction Failed" and "No amount was deducted from your GCash wallet. Please check your transaction history to confirm and try again."; amount shown is PHP 49.91.';
  it('failed + no deduction on screen → the failed-payment reply', () => {
    expect(receiptShowsFailedNoDeduction(failedShot)).toBe(true);
    const tl = depFailedNoDeductionReply('tl', 'GCash');
    expect(tl).toMatch(/hindi natuloy/); expect(tl).toMatch(/walang halagang nabawas/); expect(tl).not.toMatch(/\bTK\d/);
    expect(depFailedNoDeductionReply('en', 'GCash')).toMatch(/no ticket is needed/);
  });
  it('a failed status alone, a refund notice, a login error or a site history never counts', () => {
    for (const d of [
      'GCash receipt, status: Transaction Failed, amount PHP 500.00, reference 123.',
      'This is a GCash message screen showing a failed Cash In via PayMongo with InstaPay. Your funds will be returned in 3–5 business days.',
      'This is a casino login screen showing an error: “Sign in failed, please contact customer service.”',
      'Casino Transaction History: two failed deposits of P 290.00 (Timeout), one Completed.',
      'GCash Express Send receipt, Successful, Amount 100.00, no amount pending.',
    ]) expect(receiptShowsFailedNoDeduction(d), d).toBe(false);
  });
  it('a description that keeps only "Transaction Failed" triggers the closer read; the screen text then decides', () => {
    const shortDesc = 'App: GCash. Screen title: "Payment"; Status: "Transaction Failed". Amount: PHP 50.00; Ref. No.: 10000001; no recipient name is shown.';
    expect(receiptShowsFailedPayment(shortDesc)).toBe(true);
    expect(receiptShowsFailedNoDeduction(shortDesc)).toBe(false);
    const read = parsePaymentMessage('{"status": "Transaction Failed", "messages": ["No amount was deducted from your GCash wallet. Please check your transaction history to confirm and try again.", "Okay"]}');
    expect(receiptShowsFailedNoDeduction(`${shortDesc} | ${read}`)).toBe(true);
    // the closer read finds no such line → the normal flow (ticket)
    expect(receiptShowsFailedNoDeduction(`${shortDesc} | ${parsePaymentMessage('{"status": "Transaction Failed", "messages": ["Please try again later."]}')}`)).toBe(false);
    expect(parsePaymentMessage('not json')).toBe('');
  });
  it('a refund notice or a casino login error never triggers the closer read', () => {
    expect(receiptShowsFailedPayment('GCash message: Sorry, your Cash In failed. Your funds will be returned in 3–5 business days.')).toBe(false);
    expect(receiptShowsFailedPayment('Casino login screen: “Sign in failed, please contact customer service.”')).toBe(false);
    expect(receiptShowsFailedPayment('WINMAYA verification screen: “Request failed, please contact customer service.”')).toBe(false);
  });
  it('the member saying money left keeps the normal deposit flow', () => {
    expect(saysMoneyDeducted('nabawas na po sa gcash ko')).toBe(true);
    expect(saysMoneyDeducted('it was deducted')).toBe(true);
    expect(saysMoneyDeducted('Hindi po ako makag deposit.. Naka lagay transaction failed')).toBe(false);
  });
});

describe('TKT-0589 — the rating request follows the chat language', () => {
  it('the Tagalog default has no English sentence; the English default no Tagalog', () => {
    expect(DEFAULT_CSAT_PROMPT.tl).not.toMatch(/Before you go|how would you rate|A comment is welcome|excellent/i);
    expect(DEFAULT_CSAT_PROMPT.en).not.toMatch(/\b(po|Salamat|Bago)\b/);
  });
  it('a bare "5" after either prompt is still read as the rating (rate / ⭐ in both)', () => {
    for (const t of Object.values(DEFAULT_CSAT_PROMPT)) expect(/\b(rate|rating|⭐|star)\b/i.test(t)).toBe(true);
  });
});
