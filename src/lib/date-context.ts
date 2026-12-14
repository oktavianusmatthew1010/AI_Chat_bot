// Today's date for the reply generator (UAT QA-CLI-035, 2026-12-02: "Untuk
// Senin depan, jam berapa market open?" got both the Winter and the Summer
// schedule — the model had no idea what today is). Plus, when the knowledge
// talks about Summer / Winter Time, which one applies on each of the next days
// (US daylight-saving dates: 2nd Sunday of March → 1st Sunday of November,
// the convention forex / gold trading hours follow).

const DAYS_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const MONTHS_ID = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

/** Y-M-D + weekday of `d` in time zone `tz`. */
function parts(d: Date, tz: string): { y: number; m: number; day: number; wd: number } {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short' }).formatToParts(d);
  const g = (t: string) => f.find((p) => p.type === t)?.value ?? '';
  return { y: Number(g('year')), m: Number(g('month')), day: Number(g('day')), wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(g('weekday')) };
}
/** nth Sunday of month (1-based month) as a UTC date. */
function nthSunday(y: number, month: number, n: number): Date {
  const first = new Date(Date.UTC(y, month - 1, 1));
  const offset = (7 - first.getUTCDay()) % 7;
  return new Date(Date.UTC(y, month - 1, 1 + offset + 7 * (n - 1)));
}
export function usSummerTime(y: number): { start: Date; end: Date } {
  return { start: nthSunday(y, 3, 2), end: nthSunday(y, 11, 1) };
}
function isSummer(y: number, m: number, day: number): boolean {
  const t = Date.UTC(y, m - 1, day); const { start, end } = usSummerTime(y);
  return t >= start.getTime() && t < end.getTime();
}
const fmt = (y: number, m: number, d: number, wd?: number) => `${wd != null ? `${DAYS_ID[wd]}, ` : ''}${d} ${MONTHS_ID[m - 1]} ${y}`;

export function dateContext(opts: { tz: string; tzLabel: string; tradingHours: boolean; now?: Date }): string {
  const now = opts.now ?? new Date();
  const p = parts(now, opts.tz);
  const lines = [`TODAY: ${fmt(p.y, p.m, p.day, p.wd)} (${opts.tzLabel}). Use it for any "today / tomorrow / next Monday / this week" question.`];
  if (opts.tradingHours) {
    const days: string[] = [];
    for (let i = 1; i <= 8; i++) {
      const q = parts(new Date(now.getTime() + i * 86_400_000), opts.tz);
      days.push(`${fmt(q.y, q.m, q.day, q.wd)} = ${isSummer(q.y, q.m, q.day) ? 'Summer Time' : 'Winter Time'}`);
    }
    const st = usSummerTime(p.y), nx = usSummerTime(p.y + 1);
    lines.push(`TRADING PERIOD: today is ${isSummer(p.y, p.m, p.day) ? 'Summer Time' : 'Winter Time'}. Summer Time ${p.y}: ${fmt(p.y, 3, st.start.getUTCDate())} – ${fmt(p.y, 11, st.end.getUTCDate())}; next Summer Time starts ${fmt(p.y + 1, 3, nx.start.getUTCDate())}. Next days: ${days.join('; ')}.`);
    lines.push('When the customer asks about a specific day or date, name that exact date, decide whether it falls in Summer Time or Winter Time from the list above, and give ONLY the schedule for that period (never both). If the customer does not name a market, give the opening time on that day for EVERY market the CONTEXT lists (e.g. Forex AND Gold/Silver). Mention briefly that the schedule can change following operational rules.');
    // RRFX chat 4104 / retest 2026-12-13 (a Sunday): "hari ini ada market yang buka?" got
    // "Hari ini, pasar Forex buka pukul 05:00 WIB" — the Monday open time sold as today's.
    // Computed, not left to the model: on the retest the generic rule below alone
    // was ignored 2/2 times ("Hari ini, pasar Forex … buka" on a Sunday).
    if (p.wd === 0 || p.wd === 6) {
      const toMon = p.wd === 0 ? 1 : 2;
      const mon = parts(new Date(now.getTime() + toMon * 86_400_000), opts.tz);
      lines.push(`WEEKEND: today is ${DAYS_ID[p.wd]}. Every Monday – Friday schedule in CONTEXT is CLOSED today${p.wd === 6 ? ' (only Friday sessions that run past midnight end in the early hours of Saturday)' : ''}. If the customer asks whether a market is open today or now, answer that it is CLOSED today and give the next opening: ${fmt(mon.y, mon.m, mon.day, mon.wd)} at the ${isSummer(mon.y, mon.m, mon.day) ? 'Summer Time' : 'Winter Time'} Monday opening time from CONTEXT. Never write that a market opens or is open "hari ini" / "today".`);
    }
    lines.push('A day the CONTEXT schedule does not cover (e.g. Saturday or Sunday when the schedule runs Monday – Friday) is a CLOSED day: if the customer asks about such a day, say plainly that the market is closed that day and give the NEXT opening day, date and time from CONTEXT. Never present the next opening time as "today".');
  }
  return lines.join('\n');
}
