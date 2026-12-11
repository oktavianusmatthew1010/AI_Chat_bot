// Live health + capacity snapshot for the dashboard.
import { db } from '../db/pool.js';
import { queueStats } from '../queue/index.js';
import { getSlaTargets } from '../config/store.js';
import { aiConcurrencyProfile } from './reports.js';

export interface HealthData {
  queue: { depth: number; inFlight: number; concurrency: number; headroomPct: number };
  process: { uptimeSec: number; rssMb: number };
  throughput: { inboundLastHour: number; repliesLastHour: number };
  latency: { p50: number; p95: number };
  peak: { busiestHourCount: number; estPeakConcurrent: number };
  // AI scaling signal — answers "is the AI keeping up, and when do I scale it?"
  scaling: {
    concurrencyCap: number;        // the AI's parallel-chat limit (queue concurrency)
    peakConcurrent24h: number;     // true peak simultaneous chats handled (last 24h)
    utilizationPct: number;        // peak / cap
    artTargetSec: number;          // response-time SLA
    respP95DuringPeak: number;     // response time of chats in-flight at peak
    slaHeldAtPeak: boolean;        // did response time stay within SLA at peak?
    verdict: 'healthy' | 'watch' | 'scale';
    recommendation: string;
  };
}

export async function buildHealth(market: string): Promise<HealthData> {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id ?? -1;
  const q = queueStats();
  const num = async (sql: string): Promise<number> => (await conn.query<{ n: number }>(sql, [mid])).rows[0]?.n ?? 0;

  const inboundLastHour = await num(`SELECT count(*)::int n FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.role='customer' AND c.market_id=$1 AND m.created_at>=NOW()-INTERVAL '1 hour'`);
  const repliesLastHour = await num(`SELECT count(*)::int n FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.role='bot' AND c.market_id=$1 AND m.created_at>=NOW()-INTERVAL '1 hour'`);

  const lat = (await conn.query<{ p50: number; p95: number }>(
    `WITH per AS (
       SELECT EXTRACT(EPOCH FROM (MAX(g.created_at)-c.created_at)) secs
         FROM conversations c JOIN llm_calls g ON g.conversation_id=c.id AND g.stage='generate'
        WHERE c.market_id=$1 AND c.created_at>=NOW()-INTERVAL '1 hour' GROUP BY c.id,c.created_at)
     SELECT COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY secs),0)::float p50,
            COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY secs),0)::float p95 FROM per`, [mid])).rows[0];

  // Busiest hour over last 24h (message count).
  const busiestHourCount = await num(
    `SELECT COALESCE(MAX(c2),0)::int n FROM (
       SELECT count(*) c2 FROM messages m JOIN conversations c ON c.id=m.conversation_id
        WHERE m.role='customer' AND c.market_id=$1 AND m.created_at>=NOW()-INTERVAL '24 hours'
        GROUP BY date_trunc('hour', m.created_at)) s`);

  // Estimate peak concurrent = peak-hour message rate × avg handle time.
  // Conservative: assume each chat occupies ~2 min of attention.
  const handleMin = 2;
  const estPeakConcurrent = Math.ceil((busiestHourCount / 60) * handleMin);

  // ── AI scaling signal (true peak concurrency over last 24h, via sweep) ──
  const cap = q.concurrency;
  const cp = await aiConcurrencyProfile(conn, mid, `NOW()-INTERVAL '24 hours'`);
  const { artSec } = await getSlaTargets(market);
  const peakResp = [...cp.respSecsAtPeak].sort((a, b) => a - b);
  const respP95DuringPeak = round1(peakResp.length ? peakResp[Math.min(peakResp.length - 1, Math.floor(0.95 * (peakResp.length - 1)))]! : 0);
  const slaHeldAtPeak = cp.respSecsAtPeak.length === 0 ? true : respP95DuringPeak <= artSec;
  const utilizationPct = cap > 0 ? Math.round((cp.peakConcurrent / cap) * 100) : 0;

  // Verdict: scale now if at/over cap or SLA already breaking at peak;
  // watch if approaching the cap; otherwise healthy.
  let verdict: 'healthy' | 'watch' | 'scale';
  let recommendation: string;
  if (utilizationPct >= 100 || !slaHeldAtPeak) {
    verdict = 'scale';
    recommendation = !slaHeldAtPeak
      ? `Response time at peak (${respP95DuringPeak}s) exceeded the ${artSec}s target. Raise queue concurrency or add another droplet for this market.`
      : `Peak load hit the ${cap}-chat limit. Raise queue concurrency or add another droplet before the next traffic spike.`;
  } else if (utilizationPct >= 75) {
    verdict = 'watch';
    recommendation = `Peak reached ${cp.peakConcurrent}/${cap} chats (${utilizationPct}%). Headroom is tightening — plan capacity before ads scale up.`;
  } else {
    verdict = 'healthy';
    recommendation = `Peak ${cp.peakConcurrent}/${cap} chats with response time within SLA. The AI has comfortable headroom.`;
  }

  return {
    queue: {
      depth: q.depth, inFlight: q.inFlight, concurrency: q.concurrency,
      headroomPct: q.concurrency > 0 ? Math.round((1 - q.inFlight / q.concurrency) * 100) : 100,
    },
    process: { uptimeSec: Math.round(process.uptime()), rssMb: Math.round(process.memoryUsage().rss / 1048576) },
    throughput: { inboundLastHour, repliesLastHour },
    latency: { p50: round1(lat?.p50), p95: round1(lat?.p95) },
    peak: { busiestHourCount, estPeakConcurrent },
    scaling: {
      concurrencyCap: cap, peakConcurrent24h: cp.peakConcurrent, utilizationPct,
      artTargetSec: artSec, respP95DuringPeak, slaHeldAtPeak, verdict, recommendation,
    },
  };
}

function round1(n: number | undefined): number {
  return Math.round((n ?? 0) * 10) / 10;
}
