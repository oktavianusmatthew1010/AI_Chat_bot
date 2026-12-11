// Where a web-chat visitor is chatting from — desktop / mobile / tablet, the
// OS, the browser, and the in-app browser if they opened the link inside an
// app (Telegram, Messenger, …). Owner request 2026-10-03.
//
// GUARD: this is a DISPLAY hint for agents only, never used for any decision.
// A User-Agent is client-controlled and can be spoofed; nothing here is trusted.
// False triggers: desktop browsers in "request mobile site" mode (or phones in
// "request desktop site") report the other device; iPadOS Safari reports itself
// as macOS desktop by default; Telegram's in-app browser on iOS doesn't change
// the UA at all, so we also take the widget's `inApp` hint (it checks the
// window.TelegramWebview / TelegramWebviewProxy objects Telegram injects).

export type ClientDevice = 'desktop' | 'mobile' | 'tablet';
export interface ClientInfo { device: ClientDevice; os: string | null; browser: string | null; app: string | null }

// In-app browsers, matched on their UA token. Order matters: Messenger's UA
// also carries FBAN, so it is checked before Facebook.
const APPS: Array<[RegExp, string]> = [
  [/Telegram/i, 'Telegram'],
  [/\bFB_IAB\/MESSENGER|FBAN\/Messenger|\bMessenger(?:ForiOS|LiteForiOS)?\b/i, 'Messenger'],
  [/FBAN|FBAV|FB_IAB/i, 'Facebook'],
  [/Instagram/i, 'Instagram'],
  [/\bLine\//i, 'LINE'],
  [/Viber/i, 'Viber'],
  [/WhatsApp/i, 'WhatsApp'],
  [/TikTok|musical_ly|BytedanceWebview/i, 'TikTok'],
];
const IN_APP_HINTS: Record<string, string> = { telegram: 'Telegram' };

export function parseClient(ua: string | null | undefined, inAppHint?: string | null): ClientInfo | null {
  const s = (ua ?? '').slice(0, 512);
  const hint = typeof inAppHint === 'string' ? IN_APP_HINTS[inAppHint.toLowerCase()] ?? null : null;
  if (!s && !hint) return null;

  const tablet = /iPad|Tablet|PlayBook|Silk|Kindle/i.test(s) || (/Android/i.test(s) && !/Mobile/i.test(s));
  const mobile = !tablet && /Mobi|iPhone|iPod|Android|IEMobile|Opera Mini|BlackBerry/i.test(s);
  const device: ClientDevice = tablet ? 'tablet' : mobile ? 'mobile' : 'desktop';

  const os = /Windows/i.test(s) ? 'Windows'
    : /iPhone|iPad|iPod/i.test(s) ? 'iOS'
    : /Android/i.test(s) ? 'Android'
    : /CrOS/i.test(s) ? 'ChromeOS'
    : /Mac OS X|Macintosh/i.test(s) ? 'macOS'
    : /Linux/i.test(s) ? 'Linux'
    : null;

  // Browser: the brand tokens that also contain "Chrome"/"Safari" go first.
  const browser = /Edg(?:e|A|iOS)?\//.test(s) ? 'Edge'
    : /OPR\/|Opera/.test(s) ? 'Opera'
    : /SamsungBrowser/.test(s) ? 'Samsung Internet'
    : /UCBrowser/.test(s) ? 'UC Browser'
    : /Firefox|FxiOS/.test(s) ? 'Firefox'
    : /Chrome|CriOS/.test(s) ? 'Chrome'
    : /Safari/.test(s) ? 'Safari'
    : null;

  const app = hint ?? APPS.find(([re]) => re.test(s))?.[1] ?? null;
  return { device, os, browser, app };
}

/** "Mobile · Android · Chrome", "Mobile · iOS · in Telegram". */
export function clientLabel(info: ClientInfo | null | undefined): string | null {
  if (!info || !info.device) return null;
  const device = info.device[0]!.toUpperCase() + info.device.slice(1);
  return [device, info.os, info.app ? `in ${info.app}` : info.browser].filter(Boolean).join(' · ');
}
