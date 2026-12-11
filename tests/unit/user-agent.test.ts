import { describe, it, expect } from 'vitest';
import { parseClient, clientLabel } from '../../src/lib/user-agent.js';

const UA = {
  winChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  androidChrome: 'Mozilla/5.0 (Linux; Android 14; SM-A145F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36',
  iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  androidTelegram: 'Mozilla/5.0 (Linux; Android 13; RMX3630 Build/TP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/129.0.0.0 Mobile Safari/537.36 Telegram-Android/11.1.3 (Realme RMX3630; Android 13; SDK 33; AVERAGE)',
  messenger: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/MessengerForiOS;FBAV/470.0]',
  facebook: 'Mozilla/5.0 (Linux; Android 14; SM-A145F Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/129.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/480.0.0.0;]',
  androidTablet: 'Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 Edg/129.0.0.0',
};

describe('parseClient', () => {
  it('desktop browsers', () => {
    expect(parseClient(UA.winChrome)).toEqual({ device: 'desktop', os: 'Windows', browser: 'Chrome', app: null });
    expect(parseClient(UA.macSafari)).toEqual({ device: 'desktop', os: 'macOS', browser: 'Safari', app: null });
    expect(parseClient(UA.edge)?.browser).toBe('Edge');
  });
  it('mobile browsers', () => {
    expect(parseClient(UA.androidChrome)).toEqual({ device: 'mobile', os: 'Android', browser: 'Chrome', app: null });
    expect(parseClient(UA.iphoneSafari)).toEqual({ device: 'mobile', os: 'iOS', browser: 'Safari', app: null });
  });
  it('tablet', () => { expect(parseClient(UA.androidTablet)?.device).toBe('tablet'); });
  it('in-app browsers', () => {
    expect(parseClient(UA.androidTelegram)?.app).toBe('Telegram');
    expect(parseClient(UA.messenger)?.app).toBe('Messenger');
    expect(parseClient(UA.facebook)?.app).toBe('Facebook');
  });
  it('Telegram on iOS: plain Safari UA + the widget hint', () => {
    expect(parseClient(UA.iphoneSafari, 'telegram')).toEqual({ device: 'mobile', os: 'iOS', browser: 'Safari', app: 'Telegram' });
    expect(parseClient(UA.iphoneSafari, 'bogus')?.app).toBeNull();
  });
  it('no UA → null', () => { expect(parseClient('')).toBeNull(); expect(parseClient(undefined)).toBeNull(); });
  it('label', () => {
    expect(clientLabel(parseClient(UA.androidChrome))).toBe('Mobile · Android · Chrome');
    expect(clientLabel(parseClient(UA.androidTelegram))).toBe('Mobile · Android · in Telegram');
    expect(clientLabel(null)).toBeNull();
  });
});
