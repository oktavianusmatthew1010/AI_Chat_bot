// ReqAI TKT-0908 (free deposit money → Daily Free) and TKT-0909 (close chat → confirm).
import { describe, it, expect } from 'vitest';
import { asksForFreeMoney, FREE_MONEY_ALTERNATIVE_REPLY, asksToCloseChat, CLOSE_CHAT_CONFIRM } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0908 asking for free deposit money', () => {
  it('matches the ask and the "you said you would give" complaint', () => {
    expect(asksForFreeMoney('Hello poh Boss phingi naman pang depusit kahit 100 lang 09268175467 #ko poh Yan gcash.')).toBe(true);
    expect(asksForFreeMoney('Bkit poh sabih ninyu sah lahib mu mag bbigay kayu kaya Ako nag register')).toBe(true);
    for (const t of ['paano mag deposit', 'pahingi ng secret code', 'ibalik nyo pera ko withdraw']) expect(asksForFreeMoney(t), t).toBe(false);
    expect(FREE_MONEY_ALTERNATIVE_REPLY.en).toMatch(/Daily Free.*₱888/s);
  });
});
describe('TKT-0909 closing the chat', () => {
  it('matches a close-chat request, not an account closure', () => {
    for (const t of ['Go close', 'close chat', 'No, close chat', 'isara na', 'end chat please']) expect(asksToCloseChat(t), t).toBe(true);
    for (const t of ['close my account', 'pa close ng account ko', 'how to close the app']) expect(asksToCloseChat(t), t).toBe(false);
    expect(CLOSE_CHAT_CONFIRM.en).toBe('May I kindly confirm if you would still like to continue with our assistance, or would you prefer to close the chat? We are happy to assist you if you need any further help. 😊');
  });
});
