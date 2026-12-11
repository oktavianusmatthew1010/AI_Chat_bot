import { describe, it, expect } from 'vitest';
import { appDownloadDefaultPlatform } from '../../src/pipeline/index.js';

const REPLY = 'Thank you for your confirmation.\n\nYou may download our app by click "add" on the top right side of our website.\n\nPlease refer to the Screenshot above for your reference.';

describe('appDownloadDefaultPlatform', () => {
  it('defaults to Android when the customer names no device (owner 2026-09-29)', () => {
    expect(appDownloadDefaultPlatform(REPLY, 'benefit of app download')).toBe('ANDROID');
    expect(appDownloadDefaultPlatform(REPLY, 'how to download the app?')).toBe('ANDROID');
  });
  it('uses iOS when the customer names an Apple device', () => {
    expect(appDownloadDefaultPlatform(REPLY, 'how to download on iphone')).toBe('IOS');
    expect(appDownloadDefaultPlatform(REPLY, 'iOS app download')).toBe('IOS');
  });
  it('Tagalog reply phrasing still counts as an app-download answer', () => {
    expect(appDownloadDefaultPlatform('Maaari niyo pong i-download ang aming app sa pag-click ng "add".', 'paano mag download')).toBe('ANDROID');
  });
  it('never fires for non-app-download replies', () => {
    expect(appDownloadDefaultPlatform('Here are the steps to deposit via GCash.', 'how to deposit')).toBeNull();
    expect(appDownloadDefaultPlatform('Your withdrawal is being processed.', 'app download')).toBeNull();
  });
});
