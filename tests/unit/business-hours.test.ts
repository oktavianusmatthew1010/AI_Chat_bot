import { describe, expect, it } from 'vitest';
import { closedMessage, isOpenAt, sanitizeBusinessHours, scheduleSummary, type BusinessHours } from '../../src/config/business-hours.js';

const WEEKDAYS: BusinessHours = {
  enabled: true, timezone: 'Asia/Jakarta',
  days: { mon: { open: '09:00', close: '18:00' }, tue: { open: '09:00', close: '18:00' }, wed: { open: '09:00', close: '18:00' }, thu: { open: '09:00', close: '18:00' }, fri: { open: '09:00', close: '18:00' }, sat: { open: '09:00', close: '13:00' }, sun: null },
};
// 2026-12-07 is a Monday. Jakarta = UTC+7.
const jkt = (iso: string) => new Date(`${iso}+07:00`);

describe('business hours', () => {
  it('open / closed by the schedule\'s own timezone', () => {
    expect(isOpenAt(WEEKDAYS, jkt('2026-12-07T09:00:00'))).toBe(true);   // Mon opening minute
    expect(isOpenAt(WEEKDAYS, jkt('2026-12-07T17:59:00'))).toBe(true);
    expect(isOpenAt(WEEKDAYS, jkt('2026-12-07T18:00:00'))).toBe(false);  // close is exclusive
    expect(isOpenAt(WEEKDAYS, jkt('2026-12-07T08:59:00'))).toBe(false);
    expect(isOpenAt(WEEKDAYS, jkt('2026-12-12T12:00:00'))).toBe(true);   // Sat half day
    expect(isOpenAt(WEEKDAYS, jkt('2026-12-12T13:30:00'))).toBe(false);
    expect(isOpenAt(WEEKDAYS, jkt('2026-12-13T10:00:00'))).toBe(false);  // Sunday closed
    // Mon 02:00 UTC = Mon 09:00 Jakarta = Mon 10:00 Makassar
    expect(isOpenAt({ ...WEEKDAYS, timezone: 'Asia/Makassar' }, new Date('2026-12-07T01:30:00Z'))).toBe(true);
    expect(isOpenAt(WEEKDAYS, new Date('2026-12-07T01:30:00Z'))).toBe(false);
  });
  it('disabled or missing schedule = always open (old behaviour)', () => {
    expect(isOpenAt({ ...WEEKDAYS, enabled: false }, jkt('2026-12-13T03:00:00'))).toBe(true);
    expect(isOpenAt(null)).toBe(true);
  });
  it('summary joins consecutive days with the same hours', () => {
    expect(scheduleSummary(WEEKDAYS, 'id')).toBe('Senin–Jumat 09:00–18:00, Sabtu 09:00–13:00 (WIB)');
    expect(scheduleSummary(WEEKDAYS, 'en')).toBe('Monday–Friday 09:00–18:00, Saturday 09:00–13:00 (WIB)');
  });
  it('closed message: built-in per language, custom text as-is', () => {
    expect(closedMessage(WEEKDAYS, 'id')).toContain('di luar jam operasional (Senin–Jumat 09:00–18:00, Sabtu 09:00–13:00 (WIB))');
    expect(closedMessage(WEEKDAYS, 'en')).toContain('outside working hours');
    expect(closedMessage({ ...WEEKDAYS, message: 'Kami buka besok pagi.' }, 'en')).toBe('Kami buka besok pagi.');
  });
  it('validation', () => {
    expect(sanitizeBusinessHours({ enabled: true, timezone: 'Nope/Nowhere', days: { mon: { open: '09:00', close: '18:00' } } })).toMatch(/Zona waktu/);
    expect(sanitizeBusinessHours({ enabled: true, timezone: 'Asia/Jakarta', days: { mon: { open: '9:00', close: '18:00' } } })).toMatch(/HH:MM/);
    expect(sanitizeBusinessHours({ enabled: true, timezone: 'Asia/Jakarta', days: { mon: { open: '18:00', close: '18:00' } } })).toMatch(/Senin tidak boleh sama/);
    expect(sanitizeBusinessHours({ enabled: true, timezone: 'Asia/Jakarta', days: {} })).toMatch(/minimal satu hari/);
    const ok = sanitizeBusinessHours({ enabled: false, timezone: 'Asia/Jakarta', days: { xyz: 1, mon: { open: '08:00', close: '17:00' } }, message: '  ' });
    expect(ok).toEqual({ enabled: false, timezone: 'Asia/Jakarta', days: { mon: { open: '08:00', close: '17:00' }, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null }, message: null });
  });
  it('overnight shift (18:00–09:00) is accepted and spans midnight', () => {
    const night = sanitizeBusinessHours({ enabled: true, timezone: 'Asia/Jakarta', days: { mon: { open: '18:00', close: '09:00' } } }) as BusinessHours;
    expect(typeof night).toBe('object');
    expect(isOpenAt(night, jkt('2026-12-07T17:59:00'))).toBe(false); // Mon before shift
    expect(isOpenAt(night, jkt('2026-12-07T23:30:00'))).toBe(true);  // Mon night
    expect(isOpenAt(night, jkt('2026-12-08T03:00:00'))).toBe(true);  // Tue early morning, Mon shift
    expect(isOpenAt(night, jkt('2026-12-08T09:00:00'))).toBe(false); // shift ended
    expect(isOpenAt(night, jkt('2026-12-08T20:00:00'))).toBe(false); // Tue has no shift
    expect(scheduleSummary(night, 'id')).toBe('Senin 18:00–09:00 (hari berikutnya) (WIB)');
  });
});

it('closes Jawa schedules for a holiday in local time, including yesterday’s overnight shift', () => {
  const schedule: BusinessHours = { ...WEEKDAYS, holidays: ['2026-12-08'], aiOutsideHours: true, days: { ...WEEKDAYS.days, mon: { open: '18:00', close: '09:00' } } };
  expect(isOpenAt(schedule, jkt('2026-12-07T23:59:59'))).toBe(true);
  expect(isOpenAt(schedule, jkt('2026-12-08T00:00:00'))).toBe(false);
  expect(isOpenAt(schedule, jkt('2026-12-08T10:00:00'))).toBe(false);
  expect(isOpenAt(schedule, jkt('2026-12-09T10:00:00'))).toBe(true);
  expect(sanitizeBusinessHours({ ...schedule, holidays: ['2026-02-30'] })).toMatch(/Tanggal libur/);
});
