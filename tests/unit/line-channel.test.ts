// LINE channel + Thai for the Thailand (THB) market (owner 2026-11-11, staging).
import { describe, it, expect, beforeEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { verifyLineSignature } from '../../src/connectors/line/verify.js';
import { normalizeLineEvent, lineChatKey, lineUserId, lineMarketIdOf, lineCompanyIdOf } from '../../src/connectors/line/normalize.js';
import { splitLineText, lineQuickReply, isLinePostbackId, noteLineReplyToken, takeLineReplyToken, REPLY_TOKEN_MAX_AGE_MS, _resetLineState } from '../../src/connectors/line/client.js';
import { localLangFor, readsAsLocal, writtenInLocal, unspacedLocalScript, REPLY_STYLE } from '../../src/pipeline/stages/market-lang.js';
import { regexRiskCheck } from '../../src/pipeline/stages/risk-gate.js';
import { scriptFor, loadRiskTaxonomy } from '../../src/config/risk-taxonomy.js';
import { HUMAN_SHORTCUT_CARD, FILE_RECEIVED_CARD } from '../../src/pipeline/index.js';

const SECRET = '0123456789abcdef0123456789abcdef';
const sign = (body: string) => createHmac('sha256', SECRET).update(body).digest('base64');

describe('LINE webhook signature', () => {
  const body = '{"destination":"U1","events":[{"type":"message","message":{"type":"text","id":"1","text":"สวัสดีค่ะ"}}]}';
  it('accepts the signature of the raw body', () => {
    expect(verifyLineSignature(Buffer.from(body), sign(body), SECRET)).toBe(true);
  });
  it('rejects a wrong / missing signature, a missing secret, or a re-serialised body', () => {
    expect(verifyLineSignature(Buffer.from(body), sign(body + ' '), SECRET)).toBe(false);
    expect(verifyLineSignature(Buffer.from(body), undefined, SECRET)).toBe(false);
    expect(verifyLineSignature(Buffer.from(body), sign(body), null)).toBe(false);
    const reserialised = JSON.stringify(JSON.parse(body), null, 1);
    expect(verifyLineSignature(Buffer.from(reserialised), sign(body), SECRET)).toBe(false);
  });
});

describe('LINE event → inbound', () => {
  const base = { timestamp: 1_762_850_000_000, source: { type: 'user' as const, userId: 'Uabc' }, webhookEventId: '01HXYZ', replyToken: 'rt' };
  it('a text message, keyed line:<market>:<user>', () => {
    const n = normalizeLineEvent({ ...base, type: 'message', message: { id: '9', type: 'text', text: 'ถอนเงินยังไม่เข้าค่ะ' } }, 385)!;
    expect(n).toMatchObject({ livechat_chat_id: 'line:385:Uabc', livechat_event_id: 'line:385:01HXYZ', channel: 'line', text: 'ถอนเงินยังไม่เข้าค่ะ', author_id: 'Uabc' });
    expect(lineUserId(n.livechat_chat_id)).toBe('Uabc');
    expect(lineMarketIdOf(n.livechat_chat_id)).toBe(385);
    expect(lineChatKey(385, 'Uabc')).toBe('line:385:Uabc');
  });
  it('per company: line:<market>:<company>:<user> — the same LINE user is a different chat per brand', () => {
    const a = normalizeLineEvent({ ...base, type: 'message', message: { id: '9', type: 'text', text: 'hi' } }, 385, 12)!;
    const b = normalizeLineEvent({ ...base, type: 'message', message: { id: '9', type: 'text', text: 'hi' } }, 385, 13)!;
    expect(a.livechat_chat_id).toBe('line:385:12:Uabc');
    expect(b.livechat_chat_id).toBe('line:385:13:Uabc');
    expect(a.livechat_event_id).not.toBe(b.livechat_event_id);
    expect([lineMarketIdOf(a.livechat_chat_id), lineCompanyIdOf(a.livechat_chat_id), lineUserId(a.livechat_chat_id)]).toEqual([385, 12, 'Uabc']);
    expect(lineCompanyIdOf('line:385:Uabc')).toBeNull(); // the earlier market-level key
  });
  it('an image → a content placeholder; a sticker → "(sticker)"', () => {
    expect(normalizeLineEvent({ ...base, type: 'message', message: { id: '77', type: 'image' } }, 385)!.attachments).toEqual([{ type: 'image', url: 'line-content:77' }]);
    expect(normalizeLineEvent({ ...base, type: 'message', message: { id: '78', type: 'sticker' } }, 385)!.text).toBe('(sticker)');
  });
  it('group chats, standby mode and audio are not answered', () => {
    expect(normalizeLineEvent({ ...base, source: { type: 'group', groupId: 'G1', userId: 'Uabc' }, type: 'message', message: { id: '1', type: 'text', text: 'hi' } }, 385)).toBeNull();
    expect(normalizeLineEvent({ ...base, mode: 'standby', type: 'message', message: { id: '1', type: 'text', text: 'hi' } }, 385)).toBeNull();
    expect(normalizeLineEvent({ ...base, type: 'message', message: { id: '1', type: 'audio' } }, 385)).toBeNull();
  });
});

describe('LINE sending helpers', () => {
  beforeEach(() => _resetLineState());
  it('splits long text under 5000 chars at a break', () => {
    const parts = splitLineText(`${'ก'.repeat(4000)}\n${'ข'.repeat(3000)}`);
    expect(parts).toHaveLength(2);
    expect(parts.every((p) => p.length <= 5000)).toBe(true);
  });
  it('card buttons → ≤13 postback quick replies, labels ≤20 chars', () => {
    const q = lineQuickReply(Array.from({ length: 15 }, (_, i) => ({ text: `Yes, connect me to a live agent ${i}`, postback_id: `talk_to_human:${i}` })));
    expect(q.items).toHaveLength(13);
    expect(q.items.every((i) => [...i.action.label].length <= 20)).toBe(true);
    expect(q.items[0]!.action.data).toBe('talk_to_human:0');
    expect(isLinePostbackId('close_chat:12')).toBe(true);
    expect(isLinePostbackId('m:1.2')).toBe(false);
  });
  it('a reply token is used once, and only while fresh', () => {
    noteLineReplyToken('line:1:U', 'tok', 1_000);
    expect(takeLineReplyToken('line:1:U', 1_000 + REPLY_TOKEN_MAX_AGE_MS - 1)).toBe('tok');
    expect(takeLineReplyToken('line:1:U', 1_001)).toBeNull(); // single use
    noteLineReplyToken('line:1:U', 'old', 1_000);
    expect(takeLineReplyToken('line:1:U', 1_000 + REPLY_TOKEN_MAX_AGE_MS + 1)).toBeNull(); // expired → push
  });
  it('two quick messages: each turn gets its own token, oldest first (no paid push)', () => {
    noteLineReplyToken('line:1:Q', 'tok-bi', 1_000);
    noteLineReplyToken('line:1:Q', 'tok-wd', 2_000); // arrived while the first turn was running
    expect(takeLineReplyToken('line:1:Q', 3_000)).toBe('tok-bi');
    expect(takeLineReplyToken('line:1:Q', 4_000)).toBe('tok-wd');
    expect(takeLineReplyToken('line:1:Q', 5_000)).toBeNull();
    noteLineReplyToken('line:1:Q', 'stale', 1_000);
    noteLineReplyToken('line:1:Q', 'fresh', 1_000 + REPLY_TOKEN_MAX_AGE_MS);
    expect(takeLineReplyToken('line:1:Q', 1_000 + REPLY_TOKEN_MAX_AGE_MS + 10)).toBe('fresh'); // expired ones skipped
  });
});

describe('THB answers in Thai', () => {
  it('THB / TH / Thailand → th', () => {
    expect(localLangFor('THB', 'THB')).toEqual({ code: 'th', name: 'Thai' });
    expect(localLangFor('TH', null).code).toBe('th');
    expect(localLangFor('PH', 'PHP').code).toBe('tl');
  });
  it('Thai script reads as Thai, even unspaced; English does not', () => {
    expect(readsAsLocal('ถอนเงินยังไม่เข้า', 'th')).toBe(true);
    expect(writtenInLocal('ยอดถอนของคุณสำเร็จแล้วค่ะ', 'th')).toBe(true);
    expect(unspacedLocalScript('ฝากเงินแล้วยังไม่เข้า', 'th')).toBe(true);
    expect(unspacedLocalScript('my withdrawal', 'th')).toBe(false);
    expect(unspacedLocalScript('ฝากเงิน', 'bn')).toBe(false);
    expect(REPLY_STYLE.th).toMatch(/Thai script/);
  });
  it('the fixed cards are in Thai, button labels within LINE\'s 20 characters', () => {
    for (const card of [HUMAN_SHORTCUT_CARD.th!, FILE_RECEIVED_CARD.th!]) {
      expect(card.title).toMatch(/[\u0E00-\u0E7F]/);
      for (const label of [card.close, card.human]) {
        expect(label).toMatch(/[\u0E00-\u0E7F]/);
        expect([...label].length).toBeLessThanOrEqual(20);
      }
    }
  });
});

describe('RISK GATE in Thai', () => {
  it('Thai self-harm / police / scam words escalate; an ordinary Thai question does not', () => {
    expect(regexRiskCheck('PH', ['เสียเงินหมดแล้ว อยากฆ่าตัวตาย']).category?.id).toBe('self_harm');
    expect(regexRiskCheck('PH', ['จะไปแจ้งความตำรวจ']).category?.id).toBe('law_enforcement');
    expect(regexRiskCheck('PH', ['ผมโดนโกงเงิน']).category?.id).toBe('fraud_victim');
    expect(regexRiskCheck('PH', ['ถอนเงินยังไม่เข้าค่ะ ช่วยเช็คให้หน่อย']).hit).toBe(false);
    expect(regexRiskCheck('PH', ['อายุ 170 เซน']).hit).toBe(false);
  });
  it('a Thai chat gets the Thailand crisis line (1323), a PH chat keeps 1553', () => {
    const sh = loadRiskTaxonomy('PH').find((c) => c.id === 'self_harm')!;
    expect(scriptFor(sh, 'th', 'th')).toMatch(/1323/);
    expect(scriptFor(sh, 'th', 'th')).toMatch(/[฀-๿]/);
    expect(scriptFor(sh, 'en', 'th')).toMatch(/Thailand's Mental Health Hotline 1323/);
    expect(scriptFor(sh, 'en', 'tl')).toMatch(/1553/);
    expect(scriptFor(sh, 'tl', 'tl')).toMatch(/1553/);
  });
});
