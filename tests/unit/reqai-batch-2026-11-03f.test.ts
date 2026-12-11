import { describe, it, expect } from 'vitest';
import { bareHelpRequest, otherCasinoScreen } from '../../src/pipeline/stages/conversation.js';
import { nonReceiptScreen } from '../../src/pipeline/stages/deposit-check.js';
import { tooManyPendingDeposits } from '../../src/pipeline/stages/conversation.js';

const OURS = ['WINMAYA', 'YESPH', 'LUCKON', 'LUCKPH', 'BAYPH', 'ROLLPH', 'SPINHQ', 'BIGPH', 'PROPH', 'ACEMAYA', 'FUNHQ', 'ROLLMAYA', 'WOWHQ'];

describe('TKT-0663 — a bare help request as the first message gets "how can I help", not a screenshot ask', () => {
  it.each(['Plsss assist me', 'pa help po', 'patulong naman po', 'Please help me', 'hi can you help me', 'pa assist nmn po mam', 'help'])('bare: %s', (t) => expect(bareHelpRequest(t)).toBe(true));
  it.each(['pls help me to log in', 'please help my deposit', 'pls assist my otp', 'adik na ako sa sugal, tulungan nyo ako', 'wala ka naman naitulong eh gago', 'Pa help po sa pag rehistro'])('has a topic / not a request: %s', (t) => expect(bareHelpRequest(t)).toBe(false));
});

describe('TKT-0664 — a game screen from another casino site', () => {
  it('WOWPLAYPH.NET in a PROPH chat is another site', () => {
    expect(otherCasinoScreen('This is a casino game result screen from WOWPLAYPH.NET showing a “MEGA WIN” and a win amount of 45.37, with the bottom “WIN” value still at ₱0.00. No recipient name, transaction number, or error message is shown.', 'PROPH', OURS)).toBe('wowplayph.net');
  });
  it.each([
    ['our own brand site', 'This is a casino game screen from PROPH5.COM showing a big win.', 'PROPH'],
    ['a sister brand', 'This is a casino game screen from luckon.net showing a slot.', 'WINMAYA'],
    ['a misread brand name', 'This is a casino game screen from lockon.net showing a slot.', 'LUCKON'],
    ['our race-event host', 'This is a casino game race page on luckoh-race.playfb.online.', 'LUCKON'],
    ['a receipt', 'This is a GCash receipt for a casino deposit to jl3377.com, amount 500.', 'YESPH'],
  ])('not another site: %s', (_n, v, brand) => expect(otherCasinoScreen(v, brand, OURS)).toBeNull());
});

describe('already fixed — checked again', () => {
  it('TKT-0668: a GCash checkout ("Payment") screen is not a deposit receipt', () => {
    expect(nonReceiptScreen('This is a payment-app checkout screen for **GCash** showing a payment of **PHP 59.99**. The screen header says **“Payment”** and the main item/reference number shown is **17784351**; no recipient name is shown.')).not.toBeNull();
  });
  it('TKT-0669: the site\'s "too many deposit requests" message is recognised', () => {
    expect(tooManyPendingDeposits('"Hi. I have too many deposit requests. Please assist me." Username: someone')).toBe(true);
  });
});
