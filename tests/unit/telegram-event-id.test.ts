import { afterEach, expect, test, vi } from 'vitest';
import { TelegramBotClient } from '../../src/connectors/telegram/client.js';

// Prod chat #41227 (2026-10-14): a user who had chatted with another brand's
// bot got none of the AI's replies in the console — outbound ids dropped the
// bot, collided on Telegram's per-chat message numbers, and the insert was
// skipped. Each bot's reply id must carry its bot, like inbound ids do.
afterEach(() => { vi.unstubAllGlobals(); });

test('the same message number from two bots to one user gives two different event ids', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, result: { message_id: 27, chat: { id: 8638151135 } } }))));
  const a = await new TelegramBotClient('631:x', 'http://tg.test').sendEvent({ chat_id: 'telegram:631:8638151135', event: { type: 'message', text: 'hi', visibility: 'all' } } as never);
  const b = await new TelegramBotClient('421:y', 'http://tg.test').sendEvent({ chat_id: 'telegram:421:8638151135', event: { type: 'message', text: 'hi', visibility: 'all' } } as never);
  expect(a.event_id).toBe('telegram:631:8638151135:27');
  expect(b.event_id).toBe('telegram:421:8638151135:27');
  // Sent to Telegram with the bare numeric chat id, as before.
  const body = JSON.parse(((fetch as unknown as { mock: { calls: Array<[string, { body: string }]> } }).mock.calls[0]![1]).body);
  expect(body.chat_id).toBe('8638151135');
});

test('a legacy single-bot chat key still gets a telegram: prefix', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, result: { message_id: 5, chat: { id: 77 } } }))));
  const r = await new TelegramBotClient('t', 'http://tg.test').sendEvent({ chat_id: 'telegram:77', event: { type: 'message', text: 'hi', visibility: 'all' } } as never);
  expect(r.event_id).toBe('telegram:77:5');
});
