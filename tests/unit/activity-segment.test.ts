import { describe, expect, it } from 'vitest';
import { manilaClock, segmentDuration, segmentTooltip } from '../../admin/lib/activity-segment.js';

describe('agent activity hover card (TKT-0582)', () => {
  it('formats the time range in Manila time, 12-hour', () => {
    expect(manilaClock('2026-11-01T01:01:00Z')).toBe('09:01 am');
    expect(manilaClock('2026-11-01T06:18:00Z')).toBe('02:18 pm');
    expect(manilaClock('2026-10-31T16:00:00Z')).toBe('12:00 am');
    expect(manilaClock('2026-11-01T04:30:00Z')).toBe('12:30 pm');
  });

  it('shows the duration as hours and minutes', () => {
    expect(segmentDuration('2026-11-01T01:01:00Z', '2026-11-01T02:07:00Z')).toBe('01h 06m');
    expect(segmentDuration('2026-11-01T02:07:00Z', '2026-11-01T06:18:30Z')).toBe('04h 11m');
    expect(segmentDuration('2026-11-01T02:07:00Z', '2026-11-01T02:07:45Z')).toBe('45s');
  });

  it('matches the LiveChat reference card', () => {
    expect(segmentTooltip({ status: 'not_accepting', start: '2026-11-01T01:01:00Z', end: '2026-11-01T02:07:00Z' }))
      .toEqual({ range: '09:01 am - 10:07 am', label: 'Not accepting chats', duration: '01h 06m' });
    expect(segmentTooltip({ status: 'off_duty', start: '2026-11-01T10:00:00Z', end: '2026-11-01T16:00:00Z' }).label).toBe('Logged out');
  });
});

// TKT-0764 follow-up: the reason on Agent activity segments.
import { segmentLabel, segmentColor, reasonKey } from '../../admin/lib/activity-segment';
describe('not-accepting reasons on the timeline', () => {
  it('label carries the reason', () => {
    expect(segmentLabel({ status: 'not_accepting', reason: 'scheduled_break' })).toBe('Not accepting chats · Scheduled Break');
    expect(segmentLabel({ status: 'not_accepting', reason: 'missed_chat' })).toBe('Not accepting chats · Missed chat (auto)');
    expect(segmentLabel({ status: 'not_accepting', reason: null })).toBe('Not accepting chats');
    expect(segmentLabel({ status: 'accepting', reason: 'meeting' })).toBe('Accepting chats');
  });
  it('one colour per picked reason; others share the old red', () => {
    const c = ['personal_break', 'scheduled_break', 'meeting'].map((r) => segmentColor({ status: 'not_accepting', reason: r }));
    expect(new Set(c).size).toBe(3);
    expect(segmentColor({ status: 'not_accepting', reason: null })).toBe('#dc2626');
    expect(segmentColor({ status: 'not_accepting', reason: 'logged_in' })).toBe('#dc2626');
    expect(reasonKey('missed_chat')).toBe('other');
  });
});
