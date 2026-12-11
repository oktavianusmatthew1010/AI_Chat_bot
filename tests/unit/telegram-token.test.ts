import { describe, it, expect } from 'vitest';
import { extractTelegramToken } from '../../src/admin/brands.js';

// QA 2026-12-08: linking a per-brand Telegram bot failed when the token was pasted with text around it.
const T = '7123456789:AAHk3vXq9mZ_pL0w-Rt5yU2iOa8sDfGhJkL';
describe('extractTelegramToken', () => {
  it('plain, padded, prefixed, URL and BotFather message', () => {
    expect(extractTelegramToken(T)).toBe(T);
    expect(extractTelegramToken(`  ${T}\n`)).toBe(T);
    expect(extractTelegramToken(`bot${T}`)).toBe(T);
    expect(extractTelegramToken(`https://api.telegram.org/bot${T}/getMe`)).toBe(T);
    expect(extractTelegramToken(`Done! Congratulations on your new bot.\nUse this token to access the HTTP API:\n${T}\nKeep your token secure`)).toBe(T);
  });
  it('rejects non-tokens', () => {
    expect(extractTelegramToken('hello')).toBeNull();
    expect(extractTelegramToken('123:short')).toBeNull();
    expect(extractTelegramToken('')).toBeNull();
  });
});
