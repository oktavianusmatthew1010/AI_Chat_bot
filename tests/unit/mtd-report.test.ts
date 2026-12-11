import { describe, it, expect } from 'vitest';
import { pickTopic, shiftOf, topicLabel } from '../../src/admin/mtd-report.js';

describe('MTD Chat Report rules (owner 2026-10-21)', () => {
  it('shift: Day 07:00–18:59, Night 19:00–06:59', () => {
    expect([6, 7, 18, 19, 0, 23].map(shiftOf)).toEqual(['night', 'day', 'day', 'night', 'night', 'night']);
  });
  it('topic: first specific issue, then how-to, then complaint, else Other', () => {
    expect(pickTopic(['greeting', 'faq_how_to', 'deposit_not_credited'])).toBe('Deposit not credited');
    expect(pickTopic(['complaint', 'faq_how_to'])).toBe('How-to question');
    expect(pickTopic(['greeting', 'complaint'])).toBe('Complaint');
    expect(pickTopic(['greeting', 'conversation_recall'])).toBe('Other');
    expect(pickTopic(null)).toBe('Other');
  });
  it('unknown intents are humanised', () => expect(topicLabel('vip_upgrade_request')).toBe('Vip upgrade request'));
});
