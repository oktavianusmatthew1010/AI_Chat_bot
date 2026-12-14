import { describe, expect, test } from 'vitest';
import {
  contrastRatio, defaultPassportConfig, fillVars, isPlayCommand, isProgressCommand, readableOn, resolveColor, screenFor,
  stampCodeCandidate, stampDecision, validatePassportConfig, assetIdsOf, THEMES,
} from '../../src/campaigns/passport-rules.js';
import { sniffImage, unsafeSvgReason, validateImage } from '../../src/campaigns/asset-library.js';

// Owner 2026-12-13: Campaign → Gamification, Paspor Stempel (scripts/AICS_Gamification.md).
describe('stamp rules', () => {
  const base = { joinedDate: '2026-12-01', expiresAt: '2026-12-15T00:00:00Z', stampDates: [] as string[], completedAt: null, voucherUsedAt: null };
  const now = new Date('2026-12-02T03:00:00Z');
  test('first stamp counts, third completes', () => {
    expect(stampDecision(base, '2026-12-02', now, 3)).toEqual({ ok: true, count: 1, completed: false });
    expect(stampDecision({ ...base, stampDates: ['2026-12-01', '2026-12-02'] }, '2026-12-03', now, 3)).toEqual({ ok: true, count: 3, completed: true });
  });
  test('one stamp per local day', () => {
    expect(stampDecision({ ...base, stampDates: ['2026-12-02'] }, '2026-12-02', now, 3)).toEqual({ ok: false, reason: 'same-day' });
  });
  test('no stamp after the mission window or after completion', () => {
    expect(stampDecision(base, '2026-12-20', new Date('2026-12-20T00:00:00Z'), 3)).toEqual({ ok: false, reason: 'expired' });
    expect(stampDecision({ ...base, completedAt: '2026-12-03T00:00:00Z' }, '2026-12-04', now, 3)).toEqual({ ok: false, reason: 'completed' });
  });
  test('screen follows the state', () => {
    expect(screenFor(null, now, null)).toBe('welcome');
    expect(screenFor(base, now, null)).toBe('play');
    expect(screenFor(base, new Date('2026-12-16T00:00:00Z'), null)).toBe('ended');
    expect(screenFor({ ...base, completedAt: 'x' }, now, { usedAt: null })).toBe('voucher');
    expect(screenFor({ ...base, completedAt: 'x' }, now, { usedAt: 'y' })).toBe('redeemed');
  });
});

describe('chat words', () => {
  test('MAIN / PROGRES / explicit and bare stamp codes', () => {
    expect(isPlayCommand('MAIN')).toBe(true);
    expect(isPlayCommand('MAIN SLOT')).toBe(false);
    expect(isProgressCommand('PROGRES')).toBe(true);
    expect(stampCodeCandidate('STEMPEL K7Q2M')).toEqual({ code: 'K7Q2M', explicit: true });
    expect(stampCodeCandidate('K7Q2M')).toEqual({ code: 'K7Q2M', explicit: false });
    // Bare words without a digit, or with I/O/0/1 (not in the alphabet), are not codes.
    expect(stampCodeCandidate('HALLO')).toBeNull();
    expect(stampCodeCandidate('BOO12')).toBeNull();
  });
});

describe('config validation', () => {
  test('defaults are valid and the stamp list follows the target', () => {
    const v = validatePassportConfig({ rules: { target: 5 } });
    expect(v.ok).toBe(true);
    if (v.ok) { expect(v.config.stamps).toHaveLength(5); expect(v.config.rules.dailyLimit).toBe(1); }
  });
  test('bad colours fall back, logo width is clamped, script-y text stays text', () => {
    const v = validatePassportConfig({ theme: { background: 'red' }, logo: { widthPx: 999 }, screens: { welcome: { title: '<script>x</script>' } } });
    expect(v.ok && v.config.theme.background).toBe(THEMES.heritage!.background);
    expect(v.ok && v.config.logo.widthPx).toBe(160);
    expect(v.ok && v.config.screens.welcome.title).toBe('<script>x</script>'); // escaped by the renderer, not here
  });
  test('asset ids are collected for the ownership check', () => {
    const c = defaultPassportConfig();
    c.logo.assetId = 7; c.stamps[0]!.assetId = 9; c.screens.welcome.heroAssetId = 7;
    expect(assetIdsOf(c).sort()).toEqual([7, 9]);
  });
  test('variables fill, unknown ones stay visible', () => {
    expect(fillVars('{jumlah} dari {target} — {x}', { jumlah: 2, target: 3 })).toBe('2 dari 3 — {x}');
  });
});

describe('colour', () => {
  test('contrast ratio and readable fallback', () => {
    expect(contrastRatio('#FFFFFF', '#000000')).toBe(21);
    expect(contrastRatio(THEMES.heritage!.background, THEMES.heritage!.text)).toBeGreaterThanOrEqual(4.5);
    expect(readableOn('#FFFFFF', '#EEEEEE')).toBe('#111111');
  });
  test('screen > campaign > brand > template, with the source', () => {
    const tpl = { background: '#000000', text: '#FFFFFF', accent: '#888888' };
    expect(resolveColor('accent', { title: '', body: '', cta: '', colors: { accent: '#111111' } }, { accent: '#222222' }, { accent: '#333333' }, tpl)).toEqual({ value: '#111111', source: 'screen' });
    expect(resolveColor('accent', undefined, undefined, { accent: '#333333' }, tpl)).toEqual({ value: '#333333', source: 'brand' });
    expect(resolveColor('accent', undefined, undefined, null, tpl)).toEqual({ value: '#888888', source: 'template' });
  });
});

describe('upload validation', () => {
  test('type is read from the bytes, not the name', () => {
    expect(sniffImage(Buffer.from('GIF89a......'))).toBeNull();
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe('image/svg+xml');
  });
  test('unsafe SVG is refused, a clean one passes', () => {
    expect(unsafeSvgReason('<svg><script>alert(1)</script></svg>')).toMatch(/script/);
    expect(unsafeSvgReason('<svg onload="x()"></svg>')).toMatch(/event handler/);
    expect(unsafeSvgReason('<svg><image href="https://evil.example/x.png"/></svg>')).toMatch(/eksternal/);
    expect(unsafeSvgReason('<svg><use href="#a"/><path id="a" d="M0 0"/></svg>')).toBeNull();
  });
  test('size cap per kind and real decoding', async () => {
    const big = Buffer.alloc(2 * 1024 * 1024 + 1, 1);
    expect((await validateImage(big, 'logo')).ok).toBe(false);
    const { default: sharp } = await import('sharp');
    const png = await sharp({ create: { width: 200, height: 60, channels: 4, background: '#103B39' } }).png().toBuffer();
    const r = await validateImage(png, 'logo');
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.img.width).toBe(200); expect(r.img.mobileWebp?.subarray(8, 12).toString('latin1')).toBe('WEBP'); }
    const fake = Buffer.concat([png.subarray(0, 16), Buffer.alloc(200)]);
    expect((await validateImage(fake, 'logo')).ok).toBe(false);
  });
});
