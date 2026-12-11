'use client';
// Report time zone (ReqAI TKT-0959): every AI CS report can be read in GMT+8
// (Asia/Manila, default) or GMT+7 (same as Sentry AI). The choice is kept in
// this browser and sent with every /admin/api request as x-report-tz (the
// server applies it to that request only — src/lib/report-tz.ts). Times the
// console prints follow it too (reportTimeZone()).
export * from './report-tz-core';
import { getReportTz, reportTimeZone } from './report-tz-core';

// Every same-origin /admin/api request carries the choice (direct fetch() calls
// in report pages included). Installed once, in the browser only.
declare global { interface Window { __aicsTzFetch?: boolean } }
if (typeof window !== 'undefined' && !window.__aicsTzFetch) {
  window.__aicsTzFetch = true;
  const orig = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (/^(?:\/|https?:\/\/[^/]*\/)admin\/api\//.test(url) && !/^https?:\/\//.test(url.replace(window.location.origin, ''))) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      headers.set('x-report-tz', getReportTz());
      return orig(input, { ...init, headers });
    }
    return orig(input, init);
  };
}

// Every time the console prints follows the choice too (RRFX UAT TC-GLB-003,
// 2026-12-07): many lists format with toLocaleString() and no time zone, so
// Archive kept the browser's zone after switching to GMT+7. A call that names
// its own timeZone (e.g. 'UTC' for date-only labels) is left alone.
declare global { interface Window { __aicsTzDates?: boolean } }
if (typeof window !== 'undefined' && !window.__aicsTzDates) {
  window.__aicsTzDates = true;
  for (const m of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'] as const) {
    const orig = Date.prototype[m];
    Date.prototype[m] = function (this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      if (options?.timeZone) return orig.call(this, locales, options);
      return orig.call(this, locales, { ...(options ?? {}), timeZone: reportTimeZone() });
    } as typeof orig;
  }
}
