// THB (Thailand) knowledge (owner 2026-11-11, staging): Codary team THB is
// imported with its own classifier, and THB chats never get the PH topic menu.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { classifyThaiVariant, classifyVariant, LANG_TAG, isAgentFillIn } from '../../src/retrieval/codary-market.js';
import { chatbotPluginJs } from '../../src/server.js';
import { replyAsksQuestion } from '../../src/pipeline/stages/conversation.js';

const companies = ['789BK', 'JAI88'];

describe('Thai Codary variants', () => {
  it('blank / free-text labels: the language comes from the text', () => {
    expect(classifyThaiVariant(null, 'ขอบคุณสำหรับข้อมูลค่ะ แอดมินได้รับข้อมูลเรียบร้อยแล้ว', companies)).toEqual({ lang: 'th', company: null });
    expect(classifyThaiVariant('Thai 2', 'กรุณารอสักครู่นะคะ', companies)).toEqual({ lang: 'th', company: null });
    expect(classifyThaiVariant('กรณีสมาชิกยังไม่ได้แจ้งธนาคาร', 'รบกวนแจ้งธนาคารที่ใช้ฝากค่ะ', companies)!.lang).toBe('th');
    expect(classifyThaiVariant('( ENG )', 'Thank you for the information! We have received your details.', companies)).toEqual({ lang: 'en', company: null });
    expect(classifyThaiVariant('', 'Please wait a moment.', companies)!.lang).toBe('en');
    expect(LANG_TAG.th).toBe('TH');
  });
  it('another Thai brand\'s copy and agent notes are skipped; this market\'s brand is kept', () => {
    expect(classifyThaiVariant('YUM66', 'ยินดีต้อนรับสู่ YUM66 ค่ะ', companies)).toBeNull();
    expect(classifyThaiVariant('BK678', 'ยินดีต้อนรับค่ะ', companies)).toBeNull();
    expect(classifyThaiVariant('DO NOT SEND', 'ห้ามส่ง', companies)).toBeNull();
    expect(classifyThaiVariant('789BK', 'ยินดีต้อนรับสู่ 789BK ค่ะ', companies)).toEqual({ lang: 'th', company: '789BK' });
  });
  it('the old classifier dropped these (why THB needs its own)', () => {
    expect(classifyVariant(null, 'ขอบคุณสำหรับข้อมูลค่ะ', companies)).toBeNull();
    expect(classifyVariant('Thai 2', 'กรุณารอสักครู่นะคะ', companies)).toBeNull();
  });
  it('the import uses it for a Thai market and keeps the team\'s own THAI / ENG tabs', () => {
    const src = readFileSync(new URL('../../scripts/codary-import-market.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/thai \? classifyThaiVariant\(v\.language, body, companies\) : classifyVariant\(v\.language, body, companies\)/);
    expect(src).toMatch(/!ownTeamBrands\.has\(nrm\(b\)\)/);
  });
});

describe('THB chats get no PH topic menu', () => {
  it('the widget no longer embeds the PH tree; it loads its brand\'s menu (none for a market without one)', () => {
    const js = chatbotPluginJs();
    expect(js).not.toContain('How to Deposit-Gcash');
    expect(js).toContain("/chatbot/menu?market=");
    expect(js).toMatch(/if \(QUICK_REPLIES\.length\) showRow\(QUICK_REPLIES/);
  });
});

describe('a Thai reply that asks something gets no "anything else?" card', () => {
  it('question particles คะ / ไหม / หรือเปล่า; statements with ค่ะ / นะคะ are not questions', () => {
    expect(replyAsksQuestion('คุณต้องการสมัครผ่านเว็บไซต์หรือแอปคะ')).toBe(true);
    expect(replyAsksQuestion('สะดวกให้แอดมินช่วยตรวจสอบไหมคะ 😊')).toBe(true);
    expect(replyAsksQuestion('ได้รับเงินแล้วหรือเปล่าครับ')).toBe(true);
    expect(replyAsksQuestion('ถอนขั้นต่ำ 300 บาทค่ะ')).toBe(false);
    expect(replyAsksQuestion('กรุณารอสักครู่นะคะ')).toBe(false);
    expect(replyAsksQuestion('How can I help?')).toBe(true);
    expect(replyAsksQuestion('Done, thank you.')).toBe(false);
  });
});

describe('Thai template placeholders are agent fill-ins (never sent by the bot)', () => {
  it('blanks, insert-link and Thai bracket placeholders', () => {
    for (const t of ['คลิกลิงก์ 👉 (ใส่ลิงก์) แล้วกด “สมัครสมาชิก”', 'ยอด [จำนวนเงิน] บาท', 'เกม [ชื่อเกม] ปิดปรับปรุง', 'โปร (ชื่อโปรโมชั่น) สิ้นสุดแล้ว',
      'แอดมิน (ชื่อแอดมิน) ยินดีให้บริการค่ะ', 'เลขที่ (.........)', 'Click [Insert link]', 'Visit (Insert Link)', 'Ticket [Order ID]', 'Amount: [Amount]']) {
      expect(isAgentFillIn(t), t).toBe(true);
    }
  });
  it('wording in brackets that is not a blank stays sendable', () => {
    for (const t of ['ฝากขั้นต่ำ (ขั้นต่ำ 300 บาท) ผ่าน QR', 'ส่งสลิป (ชื่อ–เลขบัญชีชัดเจน) ค่ะ', 'Turnover (Turnover x1) only', 'Daily bonus (Daily) for VIP', 'Bank (SCB) / (KKP)']) {
      expect(isAgentFillIn(t), t).toBe(false);
    }
  });
});
