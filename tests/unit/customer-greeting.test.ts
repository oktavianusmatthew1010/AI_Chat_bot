import { describe, it, expect } from 'vitest';
import { customerGreetingReply } from '../../src/pipeline/index.js';

const banner = '✨Welcome to WINMAYA 24/7 Live Chat!\n\n❤️ We\'re always here to assist you.';

describe('customerGreetingReply — no repeated welcome banner (owner 2026-10-21, #50881)', () => {
  it('web widget: the banner is already on screen → a short "how can I help?"', () => {
    expect(customerGreetingReply({ chatId: '__sandbox__:PH:Winmaya:abc', botTurns: 0, lang: 'en', greeting: banner })).toBe('Hi! 😊 How can I help you today?');
  });
  it('LiveChat after the opening line → short reply, Tagalog too', () => {
    expect(customerGreetingReply({ chatId: 'LC123', botTurns: 1, lang: 'tl', greeting: banner })).toBe('Hello po! 😊 Ano po ang maitutulong ko sa inyo ngayon?');
  });
  it('first contact (e.g. Telegram "hi"): the welcome, ending with the question', () => {
    expect(customerGreetingReply({ chatId: 'tg:1', botTurns: 0, lang: 'en', greeting: banner })).toBe(`${banner}\n\nHow can I help you today?`);
  });
  it('a greeting that already asks something is kept as is', () => {
    const g = 'Hello po! Kumusta? Anong maitutulong ko sa inyo ngayon? 🙂';
    expect(customerGreetingReply({ chatId: 'tg:1', botTurns: 0, lang: 'tl', greeting: g })).toBe(g);
  });
});
