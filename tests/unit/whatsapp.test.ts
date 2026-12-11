import { describe, it, expect, vi, afterEach } from 'vitest';
import { normalizeWahaMessage, waChatKey, waCompanyIdOf, waMarketIdOf, waIdOf, waNumberIdOf, isPersonalChat, pickNumbered, numberedOptions, WA_MEDIA_PREFIX } from '../../src/connectors/whatsapp/normalize.js';
import { verifyWahaHmac, signWahaBody } from '../../src/connectors/whatsapp/verify.js';
import { toWhatsAppText, splitWaText, noteWaCard, takeWaCardChoice, WahaClient } from '../../src/connectors/whatsapp/client.js';

describe('whatsapp chat keys', () => {
  it('round-trips market / company / wa id', () => {
    const k = waChatKey(7, 12, '628123456789@c.us');
    expect(k).toBe('wa:7:12:628123456789@c.us');
    expect(waMarketIdOf(k)).toBe(7);
    expect(waCompanyIdOf(k)).toBe(12);
    expect(waIdOf(k)).toBe('628123456789@c.us');
    expect(waNumberIdOf(k)).toBeNull();
  });
  it('carries the company number when a company has several', () => {
    const k = waChatKey(7, 12, '628123456789@c.us', 5);
    expect(k).toBe('wa:7:12:n5:628123456789@c.us');
    expect(waMarketIdOf(k)).toBe(7);
    expect(waCompanyIdOf(k)).toBe(12);
    expect(waNumberIdOf(k)).toBe(5);
    expect(waIdOf(k)).toBe('628123456789@c.us');
    expect(waIdOf('wa:7:12:n5:6912@lid')).toBe('6912@lid');
  });
  it('serves 1:1 chats only', () => {
    expect(isPersonalChat('628123@c.us')).toBe(true);
    expect(isPersonalChat('12345@lid')).toBe(true);
    expect(isPersonalChat('1203630@g.us')).toBe(false);
    expect(isPersonalChat('status@broadcast')).toBe(false);
    expect(isPersonalChat('123@newsletter')).toBe(false);
  });
});

describe('normalizeWahaMessage', () => {
  const base = { id: 'false_628123@c.us_ABC', from: '628123@c.us', body: 'cara deposit', timestamp: 1764650000 };
  it('text message → inbound with a stable dedupe id', () => {
    const n = normalizeWahaMessage(base, 3, 9)!;
    expect(n.livechat_chat_id).toBe('wa:3:9:628123@c.us');
    expect(n.livechat_event_id).toBe('wa:9:false_628123@c.us_ABC');
    expect(n.channel).toBe('whatsapp');
    expect(n.text).toBe('cara deposit');
    const n2 = normalizeWahaMessage(base, 3, 9, 4)!;
    expect(n2.livechat_chat_id).toBe('wa:3:9:n4:628123@c.us');
    expect(n2.livechat_event_id).toBe('wa:n4:false_628123@c.us_ABC');
  });
  it('ignores own messages, groups and empty bodies', () => {
    expect(normalizeWahaMessage({ ...base, fromMe: true }, 3, 9)).toBeNull();
    expect(normalizeWahaMessage({ ...base, from: '1203@g.us' }, 3, 9)).toBeNull();
    expect(normalizeWahaMessage({ ...base, body: '  ' }, 3, 9)).toBeNull();
  });
  it('image → attachment placeholder for the route to download', () => {
    const n = normalizeWahaMessage({ ...base, body: '', hasMedia: true, media: { url: 'http://127.0.0.1:3109/api/files/default/x.jpeg', mimetype: 'image/jpeg' } }, 3, 9)!;
    expect(n.attachments?.[0]?.url).toBe(`${WA_MEDIA_PREFIX}http://127.0.0.1:3109/api/files/default/x.jpeg`);
  });
});

describe('verifyWahaHmac', () => {
  const body = Buffer.from('{"event":"message"}');
  it('accepts the right signature, rejects wrong / missing', () => {
    const sig = signWahaBody(body, 'k1');
    expect(verifyWahaHmac(body, sig, 'k1')).toBe(true);
    expect(verifyWahaHmac(body, sig, 'k2')).toBe(false);
    expect(verifyWahaHmac(Buffer.from('{"event":"x"}'), sig, 'k1')).toBe(false);
    expect(verifyWahaHmac(body, undefined, 'k1')).toBe(false);
    expect(verifyWahaHmac(body, sig, null)).toBe(false);
  });
});

describe('formatting', () => {
  it('markdown → WhatsApp', () => {
    expect(toWhatsAppText('## Cara Deposit\n1. **Login** dulu\nLihat [di sini](https://x.id/a)')).toBe('*Cara Deposit*\n1. *Login* dulu\nLihat di sini: https://x.id/a');
  });
  it('splits long text', () => {
    const parts = splitWaText('a'.repeat(3000) + '\n' + 'b'.repeat(3000), 4000);
    expect(parts.length).toBe(2);
  });
});

describe('numbered choices', () => {
  const msg = 'Password mana yang ingin Anda ganti? Silakan pilih salah satu:\n1. Cara ganti password Client Cabinet\n2. Cara ganti password MT5 Mobile';
  it('parses a numbered list and maps a digit reply', () => {
    const opts = numberedOptions(msg);
    expect(opts).toEqual(['Cara ganti password Client Cabinet', 'Cara ganti password MT5 Mobile']);
    expect(pickNumbered('2', opts)).toBe('Cara ganti password MT5 Mobile');
    expect(pickNumbered(' 1. ', opts)).toBe('Cara ganti password Client Cabinet');
    expect(pickNumbered('3', opts)).toBeNull();
    expect(pickNumbered('2 akun', opts)).toBeNull();
  });
  it('a card digit → its postback, once', () => {
    noteWaCard('wa:1:2:x@c.us', [{ text: 'Tidak, tutup chat', postback_id: 'close_chat:5' }, { text: 'Live agent', postback_id: 'talk_to_human:5' }]);
    expect(takeWaCardChoice('wa:1:2:x@c.us', '2')).toBe('talk_to_human:5');
    expect(takeWaCardChoice('wa:1:2:x@c.us', '2')).toBeNull();
  });
});

describe('WahaClient.sendEvent', () => {
  afterEach(() => vi.restoreAllMocks());
  it('sends customer text via /api/sendText and keeps agents-only notes off WhatsApp', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => { calls.push({ url, body: JSON.parse(init.body) }); return new Response('{"id":"m1"}', { status: 201 }); }));
    const c = new WahaClient('default', 'key', 'http://waha.test');
    await c.sendEvent({ chat_id: 'wa:1:2:628@c.us', event: { type: 'message', text: '**Halo**', visibility: 'all' } } as any);
    await c.sendEvent({ chat_id: 'wa:1:2:628@c.us', event: { type: 'message', text: 'internal summary', visibility: 'agents' } } as any);
    const sends = calls.filter((x) => x.url.endsWith('/api/sendText'));
    expect(sends).toHaveLength(1);
    expect(sends[0]!.body).toMatchObject({ session: 'default', chatId: '628@c.us', text: '*Halo*' });
    vi.unstubAllGlobals();
  });
});

import { orderCodesIn, formatOrderStatus, asksAboutMyOrder } from '../../src/commerce/order-status.js';
describe('order status by code (2026-12-02)', () => {
  it('finds order codes in a message', () => {
    expect(orderCodesIn('cek ord-261127-xg5px dan ORD-261127-S54D3 ya')).toEqual(['ORD-261127-XG5PX', 'ORD-261127-S54D3']);
    expect(orderCodesIn('username saya budi123')).toEqual([]);
  });
  it('detects "mau tau pesanan saya"', () => {
    expect(asksAboutMyOrder('saya mau tau pesanan saya')).toBe(true);
    expect(asksAboutMyOrder('cara deposit')).toBe(false);
  });
  it('shows status, items, total and resi — never phone / address', () => {
    const o: any = { code: 'ORD-261127-XG5PX', status: 'shipped', total: 89000, currency: 'IDR', items: [{ qty: 1, name: 'Kaos' }], staffNote: 'JNE123', phone: '0812999', address: 'Jl. Rahasia' };
    const t = formatOrderStatus([o], 'id', true);
    expect(t).toContain('sudah dikirim');
    expect(t).toContain('1× Kaos');
    expect(t).toContain('JNE123');
    expect(t).not.toContain('0812999');
    expect(t).not.toContain('Rahasia');
  });
});

it('resolves the phone for a private WhatsApp LID within its own session', async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ lid: '123456789@lid', pn: '628123456789@c.us' }))
    .mockResolvedValueOnce(Response.json({ lid: '123456789@lid', pn: null }));
  vi.stubGlobal('fetch', fetchMock);
  try {
    const client = new WahaClient('java test', 'test-key', 'https://waha.test.invalid');
    const chat = waChatKey(1, 2, '123456789@lid');
    expect(await client.phoneForLid(chat)).toBe('+628123456789');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://waha.test.invalid/api/java%20test/lids/123456789%40lid');
    expect(await client.phoneForLid(chat)).toBeNull();
    expect(await client.phoneForLid(waChatKey(1, 2, '628123456789@c.us'))).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
