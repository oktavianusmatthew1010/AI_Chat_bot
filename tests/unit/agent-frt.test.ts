// Agent FRT + silent gaps (owner request 2026-10-15), replaying sandbox chat #42093.
import { describe, expect, it } from 'vitest';
import { agentFrt, silentGaps, fmtDur } from '../../admin/lib/frt';

const T = (hms: string) => `2026-10-15T04:${hms}Z`; // 12:mm:ss PM Manila = 04:mm:ss UTC
const chat = [
  { role: 'customer', whenIso: T('37:00') },           // Yes, Live Agent
  { role: 'bot', whenIso: T('37:01') },                // Let me connect you…
  { role: 'agent', whenIso: T('37:09'), authorName: 'Julie' }, // Hi! I'll be assisting you…
  { role: 'agent', whenIso: T('38:20'), authorName: 'Julie' },
  { role: 'customer', whenIso: T('39:02') },
  { role: 'agent', whenIso: T('39:30'), authorName: 'Julie' },
  { role: 'agent', whenIso: T('41:30'), authorName: 'Julie' },
];
const handoff = [T('37:01')];

describe('agentFrt', () => {
  it('counts from the handoff to the agent\'s first message, in seconds', () => {
    expect(agentFrt(chat, handoff, 10)).toEqual([{ msgIndex: 2, sec: 8, over: false, handoffIso: '2026-10-15T04:37:01.000Z' }]);
  });
  it('over the target is a violation', () => {
    const late = chat.map((m, i) => (i === 2 ? { ...m, whenIso: T('37:13') } : m));
    expect(agentFrt(late, handoff, 10)[0]).toMatchObject({ sec: 12, over: true });
  });
  it('a second handoff after the agent replied starts a new FRT; earlier bot time never counts', () => {
    const more = [...chat, { role: 'bot', whenIso: T('45:00') }, { role: 'agent', whenIso: T('45:20') }];
    const marks = agentFrt(more, [...handoff, T('45:00')], 10);
    expect(marks.map((x) => [x.msgIndex, x.sec])).toEqual([[2, 8], [8, 20]]);
  });
  it('no handoff → no FRT', () => expect(agentFrt(chat, [], 10)).toEqual([]));
});

describe('silentGaps', () => {
  it('flags every stretch of 60 s or more after the handoff, including up to the chat end', () => {
    const gaps = silentGaps(chat, handoff, T('47:00'), 60);
    expect(gaps.map((g) => [g.beforeIndex, g.sec, g.afterRole])).toEqual([[3, 71, 'agent'], [6, 120, 'agent'], [7, 330, 'end']]);
  });
  it('the chatbot part before the handoff is not a silent gap', () => {
    const early = [{ role: 'customer', whenIso: T('30:00') }, ...chat];
    expect(silentGaps(early, handoff, null, 60)[0]!.beforeIndex).toBe(4);
  });
  it('formats durations', () => {
    expect([fmtDur(8), fmtDur(65), fmtDur(3725)]).toEqual(['8s', '1m 05s', '1h 02m']);
  });
});

describe('agentFrt — missed-chat handover restarts the clock (owner 2026-10-21)', () => {
  const T = (s: number) => new Date(Date.UTC(2026, 9, 21, 1, 0, s)).toISOString();
  const msgs = [
    { role: 'customer', whenIso: T(0) },
    { role: 'agent', whenIso: T(75), authorName: 'Joy' }, // Alice missed at 60 s → Joy replied 15 s after the handover
  ];
  it('FRT counts from the reassignment, not the handoff', () => {
    const [f] = agentFrt(msgs, [T(0)], 10, [T(60)]);
    expect(f!.sec).toBe(15);
    expect(f!.handoffIso).toBe(T(60));
  });
  it('without a reassignment it still counts from the handoff', () => {
    expect(agentFrt(msgs, [T(0)], 10)[0]!.sec).toBe(75);
  });
  it('two misses in a row → the latest one counts', () => {
    const m2 = [{ role: 'customer', whenIso: T(0) }, { role: 'agent', whenIso: T(130) }];
    expect(agentFrt(m2, [T(0)], 10, [T(60), T(120)])[0]!.sec).toBe(10);
  });
  it('a reassignment before an earlier agent reply does not touch a later FRT', () => {
    const m3 = [{ role: 'customer', whenIso: T(0) }, { role: 'agent', whenIso: T(70) }, { role: 'customer', whenIso: T(80) }, { role: 'agent', whenIso: T(100) }];
    const marks = agentFrt(m3, [T(0), T(90)], 10, [T(60)]);
    expect(marks.map((x) => x.sec)).toEqual([10, 10]);
  });
});

describe('TKT-0660 — FRT in whole clock seconds', () => {
  it('13:04:42.182 → 13:04:52.994 is 10 s (not 10.8 rounded to 11) and not over a 10 s target', () => {
    const m = agentFrt([{ role: 'agent', whenIso: '2026-11-01T06:04:52.994Z' }], ['2026-11-01T06:04:42.182Z'], 10);
    expect(m[0]).toMatchObject({ sec: 10, over: false });
  });
  it('13:04:42.900 → 13:04:53.100 is 11 s (over)', () => {
    const m = agentFrt([{ role: 'agent', whenIso: '2026-11-01T06:04:53.100Z' }], ['2026-11-01T06:04:42.900Z'], 10);
    expect(m[0]).toMatchObject({ sec: 11, over: true });
  });
});
