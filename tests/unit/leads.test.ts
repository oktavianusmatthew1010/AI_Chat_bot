// Leads (owner 2026-11-17).
import { describe, it, expect } from 'vitest';
import { validateLead, suggestFromTexts, leadsCsv, cleanPhone } from '../../src/admin/leads.js';

describe('lead validation', () => {
  it('needs a phone or an email; both must look valid', () => {
    expect(validateLead({ name: 'Budi' }, false)).toMatchObject({ ok: false });
    expect(validateLead({ phone: '0812-3456-7890' }, false)).toMatchObject({ ok: true, fields: { phone: '081234567890', status: 'new', interest: 'other' } });
    expect(validateLead({ phone: '0812' }, false)).toMatchObject({ ok: false });
    expect(validateLead({ email: 'budi@contoh' }, false)).toMatchObject({ ok: false });
    expect(validateLead({ email: 'budi@contoh.co.id', interest: 'live_account' }, false)).toMatchObject({ ok: true });
    expect(validateLead({ email: 'a@b.co', status: 'paid' }, false)).toMatchObject({ ok: false });
  });
  it('a partial update only touches the given fields', () => {
    const r = validateLead({ status: 'won' }, true);
    expect(r).toEqual({ ok: true, fields: { status: 'won' } });
  });
  it('phone cleaning accepts +62 / spaces / dashes', () => {
    expect(cleanPhone('+62 812-3456-7890')).toBe('+6281234567890');
    expect(cleanPhone('abc')).toBeNull();
  });
});

describe('pre-fill from chat', () => {
  it('finds name, phone and email the customer typed (latest wins)', () => {
    const s = suggestFromTexts(['halo', 'nama saya Budi Santoso', 'wa saya 0812 3456 7890 ya', 'email: budi.s@gmail.com', 'oh nomor baru 0813-1111-2222']);
    expect(s).toEqual({ name: 'Budi Santoso', phone: '081311112222', email: 'budi.s@gmail.com' });
  });
  it('nothing typed → nulls', () => {
    expect(suggestFromTexts(['Apa itu RRFX?'])).toEqual({ name: null, phone: null, email: null });
  });
});

describe('CSV export', () => {
  it('quotes commas/newlines and neutralises formula cells', () => {
    const csv = leadsCsv([{ id: 1, conversationId: 5, company: 'RRFX', name: '=HYPERLINK("x")', phone: '0812', email: null, interest: 'other', notes: 'a, b\nc', status: 'new', createdBy: 'admin', updatedBy: 'admin', createdAt: 't', updatedAt: 't' }]);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"a, b\nc"');
  });
});
