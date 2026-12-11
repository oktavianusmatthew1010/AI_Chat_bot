import { describe, it, expect } from 'vitest';
import { deductedNotInWallet, DEDUCTED_NOT_IN_WALLET_HANDOFF, reportsWdNotReceived } from '../../src/pipeline/stages/conversation.js';
import { asksOtherPlatform, otherPlatformReply } from '../../src/pipeline/stages/other-brand.js';
import { saidWdMissing } from '../../src/pipeline/stages/withdrawal-check.js';
import { wdCompletedNotReceivedAsk } from '../../src/pipeline/index.js';

describe('TKT-0677 — a link / platform OTHER than our brand gets a reconfirm + the Alliance feature', () => {
  it.each([
    ['May ibang link ba kayu maliban sa winmaya?', 'WINMAYA'],
    ['other site besides YesPH?', 'YesPH'],
    ['may ibang platform po ba kayo?', 'LuckPH'],
  ])('other platform: %s', (t, b) => expect(asksOtherPlatform(t, b)).toBe(true));
  it.each([
    ['may iba pa bang link ng winmaya', 'WINMAYA'],   // another link TO our site
    ['ano link nyo', 'WINMAYA'],
    ['other brand better then yours', 'Acemaya'],      // a complaint, not a request
    ['how do I unregister my account, I am moving to a different platform', 'Acemaya'],
  ])('not asking for another platform: %s', (t, b) => expect(asksOtherPlatform(t, b)).toBe(false));
  it('the reply reconfirms and explains Alliance, with no link', () => {
    const r = otherPlatformReply('en', 'Winmaya');
    expect(r).toMatch(/different platform other than WINMAYA/);
    expect(r).toMatch(/Alliance feature/);
    expect(r).not.toMatch(/https?:\/\//);
    expect(otherPlatformReply('tl', 'Winmaya')).toMatch(/maliban sa WINMAYA/);
  });
});

describe('TKT-0679 — "Completed" in the site history after the member said it was not received', () => {
  it('the member already said so → no "it was already sent" answer', () => {
    expect(saidWdMissing(['Ano hindi nyo ibalik yung 200', 'I made a withdrawal but it has not been received yet.', ''], reportsWdNotReceived)).toBe(true);
  });
  it('acknowledges the screenshots and asks the username — never "already sent"', () => {
    const en = wdCompletedNotReceivedAsk('en', -200);
    expect(en).toMatch(/₱200\.00 withdrawal/);
    expect(en).toMatch(/Username/);
    expect(en).not.toMatch(/already|check your GCash/i);
    expect(wdCompletedNotReceivedAsk('tl', null)).toMatch(/Username/);
  });
  it('a plain status question keeps the Completed answer (owner 2026-10-20)', () => {
    expect(saidWdMissing(['status ng withdraw ko po', ''], reportsWdNotReceived)).toBe(false);
  });
});

describe('TKT-0680 — deducted but never reached the e-wallet → a teammate', () => {
  it.each(['Deduction 200 nd nman pumasok sa gcash', 'ito po yon dito bawas na po pero hindi pumasok sa gcash ko', 'nabawasan ako 500 pero di dumating sa maya'])('hit: %s', (t) => expect(deductedNotInWallet(t)).toBe(true));
  it.each([
    'nag withraw ako ng 2000 nag deduct sa balance ko pero wala akong natanggap pumasok sa gcash ko', // a withdrawal word → missing-WD flow
    'nabawas sa gcash pero di pumasok sa account ko',   // a deposit: into the account, not the wallet
    'nag deposit ako nabawas gcash ko hindi pumasok',
    'pumasok na sa gcash salamat',
  ])('not this: %s', (t) => expect(deductedNotInWallet(t)).toBe(false));
  it('hands off in both languages', () => {
    expect(DEDUCTED_NOT_IN_WALLET_HANDOFF.en).toMatch(/teammate/);
    expect(DEDUCTED_NOT_IN_WALLET_HANDOFF.tl).toMatch(/teammate/);
  });
});
