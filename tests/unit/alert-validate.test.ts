import { describe, it, expect } from 'vitest';
import { validateAlertValue } from '../../src/lib/alerts.js';

describe('validateAlertValue (RRFX QA TC-SET-007)', () => {
  it('rejects junk Lark URLs with a clear reason', () => {
    expect(validateAlertValue('alert_lark_webhook', 'abc')).toMatch(/tidak valid/);
    expect(validateAlertValue('alert_lark_webhook', 'http://open.larksuite.com/open-apis/bot/v2/hook/x')).toMatch(/https/);
    expect(validateAlertValue('alert_lark_webhook', 'https://open.larksuite.com/')).toMatch(/tidak lengkap/);
    expect(validateAlertValue('alert_lark_webhook', 'https://example.com/foo')).toMatch(/larksuite/);
  });
  it('accepts real Lark / Feishu webhooks and clearing', () => {
    expect(validateAlertValue('alert_lark_webhook', 'https://open.larksuite.com/open-apis/bot/v2/hook/abc-123')).toBeNull();
    expect(validateAlertValue('alert_lark_webhook', 'https://open.feishu.cn/open-apis/bot/v2/hook/abc')).toBeNull();
    expect(validateAlertValue('alert_lark_webhook', '')).toBeNull();
    expect(validateAlertValue('alert_lark_webhook', null)).toBeNull();
  });
  it('telegram token + chat id formats', () => {
    expect(validateAlertValue('alert_telegram_token', 'abc')).toMatch(/BotFather/);
    expect(validateAlertValue('alert_telegram_token', '123456789:AAHL3eMrtCl2t3B6aXXXXXXXXXXXXXXXXXX')).toBeNull();
    expect(validateAlertValue('alert_telegram_chat_id', 'grup')).toMatch(/chat ID/);
    expect(validateAlertValue('alert_telegram_chat_id', '-1001234567890')).toBeNull();
    expect(validateAlertValue('alert_telegram_chat_id', '@my_alerts')).toBeNull();
  });
  it('other keys untouched', () => {
    expect(validateAlertValue('alerts_enabled', true)).toBeNull();
    expect(validateAlertValue('ai_name', 'abc')).toBeNull();
  });
});
