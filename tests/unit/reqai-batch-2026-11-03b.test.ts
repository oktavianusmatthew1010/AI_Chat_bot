import { describe, expect, it } from 'vitest';
import { asksForFreeCode, cantFindAppDownload, ANDROID_INSTALL_ALT_REPLY } from '../../src/pipeline/stages/conversation.js';
import { isLossComplaint } from '../../src/pipeline/stages/gate.js';

describe('TKT-0632 — "olats" (lost) is a loss vent', () => {
  it('olats wording', () => { for (const t of ['Olats pa din sa\'Yo', 'Olats na naman sa inyo']) expect(isLossComplaint(t), t).toBe(true); });
});

describe('TKT-0649 / TKT-0650 — asking to be given a code / one\'s own code → the Promotion-page screenshot ask', () => {
  it('requests', () => {
    for (const t of ['Penge free code haha', 'Free code ngani ang gusto ko.', 'I want to know my Redeem Free Code', 'Give me a redeem code', 'Gusto kopo ng secret code', 'I need redeem code']) expect(asksForFreeCode(t), t).toBe(true);
  });
  it('how-to, OTP, eligibility and deposit-to-unlock keep their own answers', () => {
    for (const t of ['paano makuha ang free code', 'I need the OTP code', 'ilang deposit para ma unlock ang secret code', 'am I eligible for the secret code', 'where do I enter the redeem code']) expect(asksForFreeCode(t), t).toBe(false);
  });
});

describe('TKT-0636 — an Android member who can\'t find the download option', () => {
  it('detects it', () => {
    for (const t of ['Wala po mai lumalabas sa akin na download apps', 'i cant see add to home screen']) expect(cantFindAppDownload(t), t).toBe(true);
    for (const t of ['how to download the app', 'if i dont download the app can i still play', 'Android']) expect(cantFindAppDownload(t), t).toBe(false);
  });
  it('the reply is the owner\'s install steps', () => {
    expect(ANDROID_INSTALL_ALT_REPLY.en).toMatch(/Three Dots \(⋮\)/);
    expect(ANDROID_INSTALL_ALT_REPLY.en).toMatch(/"Install app" or "Add to Home screen"/);
    expect(ANDROID_INSTALL_ALT_REPLY.en).toMatch(/default browser/);
  });
});
