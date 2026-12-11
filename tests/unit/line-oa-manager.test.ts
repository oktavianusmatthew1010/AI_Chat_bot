// chat.line.biz send helpers (owner 2026-11-13, staging).
import { describe, expect, it } from 'vitest';
import { newSendId, parseOaChatLink, isOaId } from '../../src/connectors/line/oa-manager.js';

const BOT = 'U57028e9403db4020fe3b64869a9c5046';
const CHAT = 'Ub434c46411bf0730e2a9379a4bc3ebdf';

describe('chat.line.biz helpers', () => {
  it('sendId = <chatId>_<ms>_<8 digits>, new every time', () => {
    const a = newSendId(CHAT, 1794397992531);
    expect(a).toMatch(new RegExp(`^${CHAT}_1794397992531_\\d{8}$`));
    const many = new Set(Array.from({ length: 50 }, () => newSendId(CHAT)));
    expect(many.size).toBe(50);
  });
  it('parses a chat link or a bare chat id; rejects anything else', () => {
    expect(parseOaChatLink(`https://chat.line.biz/${BOT}/chat/${CHAT}`)).toEqual({ botId: BOT, chatId: CHAT });
    expect(parseOaChatLink(` https://chat.line.biz/${BOT}/chat/${CHAT}?tab=1 `)).toEqual({ botId: BOT, chatId: CHAT });
    expect(parseOaChatLink(CHAT)).toEqual({ botId: null, chatId: CHAT });
    expect(parseOaChatLink(`https://evil.example/${BOT}/chat/${CHAT}`)).toBeNull();
    expect(parseOaChatLink('Uabc')).toBeNull();
    expect(isOaId(BOT)).toBe(true);
    expect(isOaId('U97847')).toBe(false);
  });
});
