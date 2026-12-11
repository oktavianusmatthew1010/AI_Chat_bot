import { describe, it, expect } from 'vitest';
import { houseNeverTerms, findNeverViolations, enforceHouseNever } from '../../src/pipeline/stages/house-never.js';

// The RRFX house rules as the operator wrote them (QA TC-SET-004).
const RRFX = `✅ ALWAYS:
- WAJIB pakai panggilan "aku/min" dan "kamu" (JANGAN PERNAH pakai "saya", "kami", atau "Anda").
- Gunakan bahasa Indonesia santai sehari-hari (pakai kata "kok", "aja", "nggak", "udah", "banget").

🚫 NEVER:
- DILARANG keras pakai kata formal seperti: "Anda", "kami", "saya", "Bapak/Ibu", "teregulasi", "silakan tanyakan lebih lanjut".
- Jangan ngarang promo, bonus, angka, atau janji cuan pasti di luar data Knowledge.`;

describe('houseNeverTerms', () => {
  it('takes quoted terms after a negation or in a NEVER section only', () => {
    const t = houseNeverTerms(RRFX);
    expect(t).toEqual(expect.arrayContaining(['saya', 'kami', 'Anda', 'Bapak/Ibu', 'Bapak', 'Ibu', 'teregulasi', 'silakan tanyakan lebih lanjut']));
    // required words are never banned
    for (const ok of ['aku/min', 'kamu', 'kok', 'aja', 'udah', 'banget']) expect(t).not.toContain(ok);
  });
  it('empty / no quotes → nothing', () => {
    expect(houseNeverTerms('')).toEqual([]);
    expect(houseNeverTerms('NEVER:\n- be rude')).toEqual([]);
  });
});

describe('findNeverViolations', () => {
  const t = houseNeverTerms(RRFX);
  it('whole-word, case-insensitive', () => {
    expect(findNeverViolations('Karena kami juga terdaftar di OJK', t)).toEqual(['kami']);
    expect(findNeverViolations('Kamu bisa daftar di website Kami ya', t)).toEqual(['kami']);
    expect(findNeverViolations('kamu udah bisa daftar kok', t)).toEqual([]);
    expect(findNeverViolations('makamiya', t)).toEqual([]);
  });
  it('ignores URLs', () => {
    expect(findNeverViolations('cek https://rrfx.co.id/kami/legal ya', t)).toEqual([]);
  });
});

describe('enforceHouseNever', () => {
  it('rewrites once and reports', async () => {
    const r = await enforceHouseNever('Website kami: https://rrfx.co.id — silakan daftar!', RRFX,
      async () => 'Website aku: https://rrfx.co.id — langsung daftar aja!');
    expect(r.rewritten).toBe(true);
    expect(r.remaining).toEqual([]);
    expect(r.text).toContain('https://rrfx.co.id');
  });
  it('keeps the original when the rewrite drops a link or content', async () => {
    const orig = 'Website kami ada di https://rrfx.co.id ya, cek di sana untuk detail lengkapnya.';
    expect((await enforceHouseNever(orig, RRFX, async () => 'Website aku ada di sana ya, cek untuk detail lengkapnya.')).text).toBe(orig);
    expect((await enforceHouseNever(orig, RRFX, async () => 'ok')).text).toBe(orig);
    expect((await enforceHouseNever(orig, RRFX, async () => { throw new Error('x'); })).text).toBe(orig);
  });
  it('no violation → no LLM call', async () => {
    let called = false;
    const r = await enforceHouseNever('Kamu bisa daftar aja kok', RRFX, async () => { called = true; return ''; });
    expect(called).toBe(false);
    expect(r.rewritten).toBe(false);
  });
});
