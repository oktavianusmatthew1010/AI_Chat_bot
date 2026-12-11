import { describe, it, expect } from 'vitest';
import { extractWaContact, mergeVisitor, contactAskText } from '../../src/connectors/whatsapp/contact-ask.js';

describe('WhatsApp contact ask (JavaFX QA ADMWA-011)', () => {
  it('reads a bare comma reply after the ask', () => {
    expect(extractWaContact(['Halo mau tanya deposit', 'Budi Santoso, budi@mail.com, 81234567'], true))
      .toEqual({ name: 'Budi Santoso', email: 'budi@mail.com', accountNo: '81234567' });
  });
  it('reads one-per-line replies and labelled ones', () => {
    expect(extractWaContact(['Nama: Siti Aminah\nEmail: siti@x.co.id\nNo akun: 5551234'], true))
      .toEqual({ name: 'Siti Aminah', email: 'siti@x.co.id', accountNo: '5551234' });
  });
  it('before the ask, only labelled details count (no guessing names from questions)', () => {
    const r = extractWaContact(['Kapan market Gold buka, 23 Nov?'], false);
    expect(r).toEqual({ name: null, email: null, accountNo: null });
    expect(extractWaContact(['akun mt5 saya 7788990 tidak bisa login'], false).accountNo).toBe('7788990');
  });
  it('does not take greetings as a name', () => {
    expect(extractWaContact(['Halo kak, budi@mail.com'], true).name).toBeNull();
  });
  it('merge keeps what is already there', () => {
    const { next, changed } = mergeVisitor({ name: 'Form Name' }, { name: 'Other', email: 'a@b.cc', accountNo: null });
    expect(next).toEqual({ name: 'Form Name', email: 'a@b.cc' });
    expect(changed).toBe(true);
  });
  it('asks only for missing fields, in the market language', () => {
    expect(contactAskText(null, 'id')).toContain('Nama, Email dan No. akun');
    expect(contactAskText({ name: 'Budi', email: 'b@x.cc' }, 'id')).toContain('No. akun Anda');
    expect(contactAskText({ name: 'B', email: 'b@x.cc', accountNo: '123456' }, 'id')).toBeNull();
    expect(contactAskText(null, 'en')).toContain('Name, Email and Account no.');
  });
});
