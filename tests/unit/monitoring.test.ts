import { describe, it, expect } from 'vitest';
import { cpuBusyPct, parseMeminfo, processLabel, signMonitorToken, verifyMonitorToken } from '../../src/admin/monitoring.js';

describe('server monitoring readings', () => {
  it('CPU busy % from two /proc/stat samples (idle + iowait count as idle)', () => {
    expect(cpuBusyPct([100, 0, 100, 700, 100, 0, 0, 0], [150, 0, 150, 850, 150, 0, 0, 0])).toBe(33.3);
    expect(cpuBusyPct([1, 1, 1, 1], [1, 1, 1, 1])).toBe(0);
  });
  it('memory and swap from /proc/meminfo', () => {
    const m = parseMeminfo('MemTotal:        4000 kB\nMemFree:  100 kB\nMemAvailable:    1000 kB\nSwapTotal:  2048 kB\nSwapFree:  1024 kB\n');
    expect(m).toEqual({ totalB: 4000 * 1024, availableB: 1000 * 1024, swapTotalB: 2048 * 1024, swapFreeB: 1024 * 1024 });
  });
});

describe('monitoring session cookie', () => {
  const secret = 'x'.repeat(40);
  it('accepts its own unexpired token only', () => {
    const t = signMonitorToken(secret, Date.now() + 60_000);
    expect(verifyMonitorToken(secret, t)).toBe(true);
    expect(verifyMonitorToken('y'.repeat(40), t)).toBe(false);
    expect(verifyMonitorToken(secret, signMonitorToken(secret, Date.now() - 1))).toBe(false);
    expect(verifyMonitorToken(secret, t.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')))).toBe(false);
    expect(verifyMonitorToken(secret, undefined)).toBe(false);
    expect(verifyMonitorToken(secret, `${Date.now() + 99_999_999}.forged`)).toBe(false);
  });
});

describe('process labels never show full command lines', () => {
  it.each([
    ['node --require /opt/x/preload.js /opt/aics/src/index.ts', 'node index.ts'],
    ['/usr/bin/node --dns-result-order=ipv4first /opt/aics/node_modules/.bin/tsx src/index.ts', 'node tsx'],
    ['python3 -c import x; secret=abc', 'python3 import'],
    ['postgres: main: aics aics 127.0.0.1(5432) idle', 'postgres: main:'],
  ])('%s → %s', (a, want) => expect(processLabel(a)).toBe(want));
});
it('a program path is cut to its name', () => {
  expect(processLabel('/root/.cache/ms-playwright/chromium_headless_shell-1243/chrome-linux/chrome-headless-shell --type=renderer')).toBe('chrome-headless-shell');
});
