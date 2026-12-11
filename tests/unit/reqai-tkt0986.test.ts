// ReqAI TKT-0986: GMT+7 didn't show on "Chats per hour" (Chat Response Times).
// The data already followed the switch; the labels ("Hour of day (PH time,
// GMT+8)", "· Manila time"), the browser's "today" and CSV times were fixed at +8.
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const store: Record<string, string> = {};
(globalThis as any).localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } };
const tz = await import('../../admin/lib/report-tz-core.js');

describe('TKT-0986 report time zone helpers', () => {
  beforeEach(() => { delete store['aics.reportTz']; });
  it('GMT+8 by default, GMT+7 when chosen', () => {
    expect(tz.reportTzText()).toBe('Manila time (GMT+8)');
    expect(tz.reportOffsetMs()).toBe(8 * 3_600_000);
    tz.setReportTzChoice('GMT+7');
    expect(tz.reportTzText()).toBe('GMT+7 time');
    expect(tz.reportOffsetMs()).toBe(7 * 3_600_000);
    expect(tz.reportToday()).toBe(new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10));
  });
});

describe('TKT-0986 no report page is pinned to Manila / GMT+8', () => {
  const files = ['agent-reports', 'contacts', 'ai-cs-review', 'ai-errors-report', 'views', 'rating-report', 'tickets', 'agent-log', 'mtd-report']
    .map((f) => [f, readFileSync(new URL(`../../admin/components/${f}.tsx`, import.meta.url), 'utf8')] as const);
  it('no fixed +8 hours, "Manila time", "(Manila)" or "GMT+8" label', () => {
    for (const [f, src] of files) {
      const code = src.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
      expect(code, f).not.toMatch(/8 \* 3600|Manila time|\(Manila\)|PH time|GMT\+8\)|UTC\+8/);
    }
  });
  it('the Chats per hour axis names the chosen zone', () => {
    const ar = files.find(([f]) => f === 'agent-reports')![1];
    expect(ar).toMatch(/\{`Hour of day \(\$\{reportTzText\(\)\}\)`\}/);
  });
});
