// ReqAI TKT-1012 / #146763: a code kind our platform does not offer.
import { describe, it, expect } from 'vitest';
import { namesUnofferedCode, unofferedCodeScreenshotAsk, UNOFFERED_CODE_ASK_RE } from '../../src/pipeline/stages/conversation.js';

describe('namesUnofferedCode', () => {
  it('Gift / Voucher code → its label', () => {
    expect(namesUnofferedCode('Gift code')).toBe('Gift Code');
    expect(namesUnofferedCode('Gift code and deposit code')).toBe('Gift Code');
    expect(namesUnofferedCode('paano ma claim yung giftcode')).toBe('Gift Code');
    expect(namesUnofferedCode('may voucher code po ba kayo')).toBe('Voucher Code');
  });
  it('our own codes and other words → null', () => {
    for (const t of ['secret code', 'free code', 'redeem code', 'What is my code?', 'gift', 'promo code', 'birthday gift']) expect(namesUnofferedCode(t)).toBeNull();
  });
  it('the ask is recognised in both languages', () => {
    expect(UNOFFERED_CODE_ASK_RE.test(unofferedCodeScreenshotAsk('en', 'Gift Code'))).toBe(true);
    expect(UNOFFERED_CODE_ASK_RE.test(unofferedCodeScreenshotAsk('tl', 'Gift Code'))).toBe(true);
  });
});
