import { expect, test } from 'vitest';
import { dateContext } from '../../src/lib/date-context.js';

const ctx = (iso: string) => dateContext({ tz: 'Asia/Jakarta', tzLabel: 'WIB', tradingHours: true, now: new Date(iso) });

// RRFX retest 2026-12-13 (Sunday): "hari ini ada market yang buka?" was answered "Hari ini, pasar Forex buka".
test('weekend days carry a computed CLOSED line with the next Monday', () => {
  expect(ctx('2026-12-13T04:00:00Z')).toMatch(/WEEKEND: today is Minggu.*CLOSED today.*Senin, 14 Desember 2026 at the Winter Time/);
  expect(ctx('2026-12-12T05:00:00Z')).toMatch(/WEEKEND: today is Sabtu.*Senin, 14 Desember 2026/);
});

test('weekdays and non-trading contexts get no weekend line', () => {
  expect(ctx('2026-12-14T05:00:00Z')).not.toMatch(/WEEKEND/);
  expect(dateContext({ tz: 'Asia/Jakarta', tzLabel: 'WIB', tradingHours: false, now: new Date('2026-12-13T04:00:00Z') })).not.toMatch(/WEEKEND/);
});
