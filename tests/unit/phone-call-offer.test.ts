import { describe, it, expect } from 'vitest';
import { reportsPhoneCallOffer, phoneCallOfferReply } from '../../src/pipeline/stages/conversation.js';

// #79793 (WINMAYA): a phone call promising a 500 bonus is not ours.
describe('reportsPhoneCallOffer', () => {
  it.each([
    'May tumawag KC Sakin na Makaka kuha kao ng 500',
    'May tawag KC sakin na may makuha daw ako sa account ko confirm ko kung Anu Yun',
    'someone called me saying I won a bonus',
    'tinawagan ako sabi nanalo daw ako ng 1000',
    'nakatanggap ako ng text na may libre daw akong 300',
  ])('%j', (t) => { expect(reportsPhoneCallOffer(t)).toBe(true); });
  it.each(['Paano maka kuha ng bonus', 'hindi ko natanggap OTP', 'bonus 500', 'pwede ba tumawag sa inyo?'])('%j is not', (t) => {
    expect(reportsPhoneCallOffer(t)).toBe(false);
  });
});
describe('phoneCallOfferReply', () => {
  it('denies the claimed amount and never mentions codes', () => {
    const r = phoneCallOfferReply('tl', 'May tumawag KC Sakin na Makaka kuha kao ng 500');
    expect(r).toMatch(/wala po kaming 500 bonus promotion/);
    expect(r).not.toMatch(/secret|redeem/i);
    expect(phoneCallOfferReply('en', 'someone called me')).toMatch(/we do not have this bonus promotion/);
  });
});
