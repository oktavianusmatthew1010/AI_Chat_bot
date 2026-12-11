import { describe, expect, it } from 'vitest';
import { chatEndLine } from '../../src/admin/chat-end.js';

// The owner's three end statuses (2026-10-14): Member left chat / Agent
// closed chat / Chat archived.
const base = { close_reason: null, close_by: null, closed_at: null, archived_at: null, archived_by: null, closed: false };
const T = '2026-10-14T11:46:00Z';
const A = '2026-10-14T16:00:00Z';

describe('chatEndLine', () => {
  it('open chat → nothing', () => expect(chatEndLine(base)).toBeNull());
  it.each([
    ['customer_left', null, 'member_left', 'Member left chat'],
    ['customer_button', null, 'member_left', 'Member left chat'],
    ['agent_closed', 'bella@example.com', 'agent_closed', 'Agent closed chat (bella)'],
    ['console_closed', 'Maria', 'agent_closed', 'Agent closed chat (Maria)'],
    ['agent_closed', null, 'agent_closed', 'Agent closed chat'],
    ['auto_closed', null, 'archived', 'Chat archived'],
    ['chat_inactive', null, 'archived', 'Chat archived'],
  ])('%s → %s', (reason, by, status, label) => {
    const r = chatEndLine({ ...base, closed: true, close_reason: reason, close_by: by, closed_at: T });
    expect(r).toMatchObject({ status, label, atIso: T });
  });
  it('member left, later auto-archived → still "Member left chat" at the close time', () =>
    expect(chatEndLine({ ...base, closed: true, close_reason: 'customer_left', closed_at: T, archived_at: A, archived_by: 'auto' })).toMatchObject({ status: 'member_left', atIso: T }));
  it('closed before reasons were recorded → "Chat archived"', () =>
    expect(chatEndLine({ ...base, closed: true, closed_at: T })).toMatchObject({ status: 'archived', label: 'Chat archived', detail: null, atIso: T }));
  it.each([
    ['auto', 'ended before today'], ['ai-idle', 'no reply from the customer'], ['marian', 'archived by marian'],
  ])('archive only (%s) → "Chat archived", detail %s, at the archive time', (by, detail) =>
    expect(chatEndLine({ ...base, archived_at: A, archived_by: by })).toEqual({ status: 'archived', label: 'Chat archived', detail, atIso: A }));

  // Owner 2026-10-14: "Archived - no reply from the customer" → "Archived - 5 min inactivity".
  const idle = { close: 5, archive: 7, human: 5 };
  it('idle sweep close → "Archived - 5 min inactivity" (the market\'s idle_close_after_minutes)', () =>
    expect(chatEndLine({ ...base, closed: true, close_reason: 'idle_closed', closed_at: T }, idle)).toMatchObject({ status: 'archived', label: 'Archived - 5 min inactivity', atIso: T }));
  it('human chat idle close → the market\'s human_idle_close_minutes', () =>
    expect(chatEndLine({ ...base, closed: true, close_reason: 'human_idle_closed', closed_at: T }, { close: 30, archive: 30, human: 5 })).toMatchObject({ status: 'archived', label: 'Archived - 5 min inactivity', atIso: T }));
  it('AI-only idle archive → the market\'s ai_idle_archive_minutes', () =>
    expect(chatEndLine({ ...base, archived_at: A, archived_by: 'ai-idle' }, idle)).toMatchObject({ status: 'archived', label: 'Archived - 7 min inactivity', atIso: A }));
  it('a timeout or nightly archive is not "inactivity"', () => {
    expect(chatEndLine({ ...base, closed: true, close_reason: 'auto_closed', closed_at: T }, idle)?.label).toBe('Chat archived');
    expect(chatEndLine({ ...base, archived_at: A, archived_by: 'auto' }, idle)?.label).toBe('Chat archived');
  });
  // #68094: a Telegram member who blocked the bot.
  it('customer_blocked_bot → "Member blocked the bot"', () =>
    expect(chatEndLine({ ...base, closed: true, close_reason: 'customer_blocked_bot', closed_at: T }, idle)).toMatchObject({ status: 'member_left', label: 'Member blocked the bot' }));
});
