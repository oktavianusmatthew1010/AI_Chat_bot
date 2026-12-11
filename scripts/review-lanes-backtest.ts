// TKT-0623 phase 1 backtest: replay every past review in time order — each
// chat is matched only against reviews made BEFORE its own — and measure what
// each lane would have caught. Read-only. Prints a threshold grid.
//   env -u OPENAI_API_KEY npx tsx scripts/review-lanes-backtest.ts [market=PH]
import { db } from '../src/db/pool.js';
import { neighbours, decideLane, PARAMS, type Neighbour, type LaneParams } from '../src/admin/review-lanes.js';

const market = (process.argv[2] ?? 'PH').toUpperCase();
const conn = await db();
const rows = (await conn.query<{ id: number; verdict: string; category: string | null; at: string; guard: string | null }>(
  `SELECT r.conversation_id id, r.verdict, r.category, r.created_at::text at, v.guard
     FROM ai_reviews r JOIN ai_review_vectors v ON v.conversation_id = r.conversation_id
    WHERE r.market_id = (SELECT id FROM markets WHERE code = $1) ORDER BY r.created_at`, [market])).rows;
const k = 30;
const data: Array<{ verdict: string; category: string | null; guard: string | null; nb: Neighbour[] }> = [];
for (const r of rows) data.push({ verdict: r.verdict, category: r.category, guard: r.guard, nb: await neighbours(conn, r.id, { ...PARAMS, k }, r.at) });
// Skip the first 500 (cold start: almost nothing judged yet).
const test = data.slice(500);
const errTotal = test.filter((d) => d.verdict === 'error').length;
console.log(`reviews ${data.length}, evaluated ${test.length} (errors ${errTotal})`);
console.log('fineSim fineMin errSim | fine n  fine% fineErr fineErr% | guarded | knownErr n  hit%  errRecall%  catMatch% | new n  new err%');
const grid: LaneParams[] = [];
for (const fineSim of [0.85, 0.88, 0.9, 0.92]) for (const fineMin of [3, 5, 8]) for (const errSim of [0.9, 0.93, 0.95]) grid.push({ k, fineSim, fineMin, errSim, newSim: PARAMS.newSim });
for (const p of grid) {
  const c: Record<string, { n: number; err: number; cat: number }> = {};
  for (const d of test) {
    const l = decideLane(d.nb, d.guard, p);
    const x = (c[l.lane] ??= { n: 0, err: 0, cat: 0 });
    x.n++; if (d.verdict === 'error') { x.err++; if (l.category && l.category === d.category) x.cat++; }
  }
  const f = c.likely_fine ?? { n: 0, err: 0, cat: 0 }, ke = c.known_error ?? { n: 0, err: 0, cat: 0 }, nw = c.new ?? { n: 0, err: 0, cat: 0 };
  const pc = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) : '-');
  console.log(`${p.fineSim}  ${p.fineMin}  ${p.errSim} | ${String(f.n).padStart(5)} ${pc(f.n, test.length).padStart(5)} ${String(f.err).padStart(4)} ${pc(f.err, f.n).padStart(6)} | ${String(c.guarded?.n ?? 0).padStart(5)} | ${String(ke.n).padStart(5)} ${pc(ke.err, ke.n).padStart(5)} ${pc(ke.err, errTotal).padStart(6)} ${pc(ke.cat, ke.err).padStart(6)} | ${String(nw.n).padStart(4)} ${pc(nw.err, nw.n)}`);
}
process.exit(0);
