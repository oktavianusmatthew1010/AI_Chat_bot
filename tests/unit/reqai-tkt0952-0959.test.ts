// ReqAI TKT-0952 (#139670), 0955 (#140762), 0956 (#140752), 0958 (#140643), 0959 (report time zone).
import { describe, it, expect } from 'vitest';
import { unknownEwalletsBound, appLinkDownloadIssue, deviceAnswerNone, asksWithdrawalReceipt } from '../../src/pipeline/stages/conversation.js';
import { setReportTz, reportTz, reportOffsetIso, REPORT_TZ_DEFAULT } from '../../src/lib/report-tz.js';
import { AsyncLocalStorage } from 'node:async_hooks';

describe('TKT-0952 e-wallets the member did not add', () => {
  it('money gone + many e-wallets bound → the username, then a live agent', () => {
    expect(unknownEwalletsBound('bakt nawala ung deposite ko tapos pgkabukas ko ng acount andami ng naka bind na e walet sa acount ko')).toBe(true);
    expect(unknownEwalletsBound('paano mag bind ng gcash')).toBe(false);
    expect(unknownEwalletsBound('naka link na po gcash ko')).toBe(false);
  });
});
describe('TKT-0955 no device named after "Android o iOS?"', () => {
  it('"Pasend" / "both" → both guides; a device is not this', () => {
    for (const t of ['Pasend', 'pa send po', 'both', 'sige po']) expect(deviceAnswerNone(t), t).toBe(true);
    for (const t of ['android', 'iphone po', 'Paano po mag download sa iphone']) expect(deviceAnswerNone(t), t).toBe(false);
  });
});
describe('TKT-0956 a misspelt withdrawal receipt request', () => {
  it('"resevo" is a receipt', () => {
    expect(asksWithdrawalReceipt('nag cash out po ako 800 pwede po ba makahingi ng resevo')).toBe(true);
    expect(asksWithdrawalReceipt('pahingi resibo ng withdraw ko')).toBe(true);
  });
});
describe('TKT-0958 the app link will not download', () => {
  it('reads it, not a how-to', () => {
    expect(appLinkDownloadIssue('nadadan load poba ang link')).toBe(true);
    expect(appLinkDownloadIssue('bkt hnd po nadadan load ang link yo sadya pobayon')).toBe(true);
    expect(appLinkDownloadIssue('paano mag download ng app')).toBe(false);
  });
});
describe('TKT-0959 report time zone', () => {
  it('GMT+7 only inside the request that asked; unknown values ignored', async () => {
    expect(reportTz()).toBe(REPORT_TZ_DEFAULT);
    const runIn = (label: string | null) => new AsyncLocalStorage().run(null, async () => { setReportTz(label); await new Promise((r) => setTimeout(r, 5)); return [reportTz(), reportOffsetIso()]; });
    const [a, b, c] = await Promise.all([runIn('GMT+7'), runIn(null), runIn("Asia/Manila'; DROP TABLE x;--")]);
    expect(a).toEqual(['Asia/Bangkok', '+07:00']);
    expect(b).toEqual(['Asia/Manila', '+08:00']);
    expect(c).toEqual(['Asia/Manila', '+08:00']);
  });
});
