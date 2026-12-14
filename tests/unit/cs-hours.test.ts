import { expect, test } from 'vitest';
import { asksCsHours, csHoursReply, nextOpening } from '../../src/pipeline/stages/cs-hours.js';
import type { BusinessHours } from '../../src/config/business-hours.js';

// The RRFX (PH) schedule from Settings on 2026-12-13.
const RRFX: BusinessHours = {
  enabled: true, timezone: 'Asia/Jakarta', days: {
    mon: { open: '06:00', close: '23:59' }, tue: { open: '00:00', close: '23:59' }, wed: { open: '00:00', close: '23:59' },
    thu: { open: '00:00', close: '23:59' }, fri: { open: '00:00', close: '23:59' }, sat: { open: '00:00', close: '23:59' },
    sun: { open: '00:00', close: '04:59' },
  },
};

test('recognises support-team hours questions', () => {
  for (const q of ['halo, mau tanya jam operasional CS', 'jam operasional?', 'CS buka jam berapa?', 'kapan admin online?',
    'jam kerja customer service', 'what are your customer support hours?', 'live chat aktif jam berapa ya']) {
    expect(asksCsHours(q), q).toBe(true);
  }
});

test('leaves market, bank and other schedules to the KB', () => {
  for (const q of ['hari ini ada market yang buka?', 'jam buka market forex', 'jam operasional bank BCA untuk deposit',
    'jam trading gold kapan?', 'level stop out berapa persen?', 'apakah boleh pakai ea?', 'tim saya kalah terus',
    'cs, akun saya tidak aktif', 'admin, saya tidak bisa login online', 'admin kapan akun saya diverifikasi?', 'cs tolong bantu reset password']) {
    expect(asksCsHours(q), q).toBe(false);
  }
});

test('closed (Sunday 11:30 WIB) → schedule + back Monday 06:00', () => {
  const r = csHoursReply(RRFX, 'id', new Date('2026-12-13T04:30:00Z'))!;
  expect(r).toContain('Senin 06:00–23:59, Selasa–Sabtu 00:00–23:59, Minggu 00:00–04:59 (WIB)');
  expect(r).toContain('di luar jam operasional');
  expect(r).toContain('kembali online Senin 06:00 WIB');
  expect(nextOpening(RRFX, new Date('2026-12-13T04:30:00Z'))!.toISOString()).toBe('2026-12-13T23:00:00.000Z');
});

test('open (Tuesday 10:00 WIB) says the team is on duty', () => {
  expect(csHoursReply(RRFX, 'id', new Date('2026-12-15T03:00:00Z'))).toContain('sedang dalam jam operasional');
});

test('no schedule or a disabled one → falls through (null)', () => {
  expect(csHoursReply(null, 'id')).toBeNull();
  expect(csHoursReply({ ...RRFX, enabled: false }, 'id')).toBeNull();
});
