import { describe, it, expect } from 'vitest';
import { validateTheme, DEFAULT_THEME } from '../../src/admin/widget-theme.js';

describe('widget theme validation (owner 2026-11-23)', () => {
  it('empty input → defaults', () => {
    const v = validateTheme({});
    expect(v.ok && v.theme).toEqual(DEFAULT_THEME);
  });
  it('accepts a full valid theme', () => {
    const v = validateTheme({ primaryColor: '#E11D48', headerStyle: 'brand', position: 'left', radius: 18, launcherText: 'Tanya kami', title: 'Kaizen', subtitle: 'Online', font: 'poppins' });
    expect(v.ok).toBe(true);
    if (v.ok) { expect(v.theme.primaryColor).toBe('#e11d48'); expect(v.theme.position).toBe('left'); }
  });
  it.each([
    [{ primaryColor: 'red' }], [{ primaryColor: '#f00' }], [{ primaryColor: 'url(javascript:1)' }],
    [{ headerStyle: 'dark' }], [{ position: 'top' }], [{ radius: 99 }], [{ font: 'Comic Sans' }], [{ title: 42 }],
  ])('rejects %j', (bad) => { expect(validateTheme(bad).ok).toBe(false); });
  it('strips markup and control chars from texts', () => {
    const v = validateTheme({ title: '<img src=x onerror=alert(1)>Halo\u0000', launcherText: 'x'.repeat(80) });
    expect(v.ok).toBe(true);
    if (v.ok) { expect(v.theme.title).not.toMatch(/[<>]/); expect(v.theme.launcherText.length).toBe(30); }
  });
});
